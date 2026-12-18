'use strict';

/**
 * 极简 SMTP 客户端（零依赖，走 465 隐式 TLS）
 * - 配置优先级：环境变量 > data/mail.json
 * - data/mail.json: { host, port, secure, user, pass, fromName, fromEmail }
 * - 126/163 邮箱必须使用「客户端授权码」作为 pass，不能用登录密码
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const CONFIG_FILE = path.join(__dirname, '..', 'data', 'mail.json');
const DEFAULT_HOST = 'smtp.126.com';
const DEFAULT_PORT = 465;

let cache = null;

function readFileConfig() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return {};
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (_) {
    return {};
  }
}

function config() {
  if (cache) return cache;
  const file = readFileConfig();
  const user = String(process.env.MAIL_USER || file.user || '').trim();
  const pass = String(process.env.MAIL_PASS || file.pass || '').trim();
  const host = String(process.env.MAIL_HOST || file.host || DEFAULT_HOST).trim();
  const port = Number(process.env.MAIL_PORT || file.port || DEFAULT_PORT) || DEFAULT_PORT;
  const fromEmail = String(process.env.MAIL_FROM || file.fromEmail || user || '').trim();
  cache = {
    host,
    port,
    secure: String(process.env.MAIL_SECURE || (file.secure === false ? '0' : '1')) !== '0',
    user,
    pass,
    fromEmail: fromEmail || user,
    fromName: String(process.env.MAIL_FROM_NAME || file.fromName || '钉我进销存').trim(),
    enabled: !!user && !!pass && !!fromEmail,
  };
  return cache;
}

function status() {
  const cfg = config();
  return {
    configured: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    fromEmail: cfg.fromEmail,
    fromName: cfg.fromName,
    hint: cfg.enabled
      ? ''
      : '尚未配置发件邮箱：请在服务器写入 data/mail.json（user/pass/fromEmail），126 邮箱的 pass 需填客户端授权码',
  };
}

function reload() {
  cache = null;
  return config();
}

/* ------------------------------- SMTP 会话 ------------------------------- */

class SmtpSession {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.waiters = [];
    this.error = null;
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      this.buffer += chunk;
      this.flush();
    });
    socket.on('error', (err) => {
      this.error = err;
      this.flush();
    });
    socket.on('close', () => {
      this.error = this.error || new Error('邮件服务器关闭了连接');
      this.flush();
    });
  }

  /** 从缓冲区里取出一个完整 SMTP 应答（多行应答以「NNN 」结尾行结束） */
  take() {
    const lines = this.buffer.split('\r\n');
    for (let i = 0; i < lines.length - 1; i += 1) {
      if (/^\d{3} /.test(lines[i])) {
        const consumed = lines.slice(0, i + 1).join('\r\n').length + 2;
        this.buffer = this.buffer.slice(consumed);
        return { code: Number(lines[i].slice(0, 3)), text: lines.slice(0, i + 1).join(' ') };
      }
    }
    return null;
  }

  flush() {
    while (this.waiters.length) {
      const parsed = this.take();
      if (!parsed) {
        if (this.error) {
          const waiter = this.waiters.shift();
          waiter.reject(this.error);
          continue;
        }
        return;
      }
      this.waiters.shift().resolve(parsed);
    }
  }

  expect() {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.flush();
    });
  }

  async cmd(line, okCodes) {
    if (line != null) this.socket.write(`${line}\r\n`);
    const res = await this.expect();
    if (okCodes && !okCodes.includes(res.code)) {
      const err = new Error(describe(res));
      err.smtpCode = res.code;
      err.smtpText = res.text;
      throw err;
    }
    return res;
  }

  close() {
    try {
      this.socket.end();
    } catch (_) {
      /* 已断开 */
    }
  }
}

function describe(res) {
  const code = res && res.code;
  const text = String((res && res.text) || '');
  if (code === 535 || code === 534) {
    return '发件邮箱认证失败：请确认 user 是完整邮箱地址，pass 是客户端授权码（126 邮箱不是登录密码）';
  }
  if (code === 550 || code === 551 || code === 553) return `收件地址被服务器拒绝：${text}`;
  if (code === 554) return `邮件被判定为垃圾邮件而拒绝：${text}`;
  if (code === 421) return '邮件服务器繁忙或连接过于频繁，请稍后再试';
  return `邮件服务器返回 ${code}：${text}`;
}

function connect(cfg) {
  return new Promise((resolve, reject) => {
    const socket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, () => resolve(socket))
      : net.connect({ host: cfg.host, port: cfg.port }, () => resolve(socket));
    socket.setTimeout(20000, () => {
      const err = new Error('连接邮件服务器超时，请检查网络或端口是否被封');
      socket.destroy(err);
      reject(err);
    });
    socket.once('error', reject);
  });
}

function base64Lines(text, width = 76) {
  const raw = Buffer.from(String(text), 'utf8').toString('base64');
  const out = [];
  for (let i = 0; i < raw.length; i += width) out.push(raw.slice(i, i + width));
  return out.join('\r\n');
}

function encodeHeader(text) {
  return `=?UTF-8?B?${Buffer.from(String(text), 'utf8').toString('base64')}?=`;
}

function dotStuff(body) {
  return body
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

function buildMessage(cfg, { to, subject, text, html }) {
  const domain = String(cfg.fromEmail || 'dingwo.local').split('@')[1] || 'dingwo.local';
  const messageId = `<${Date.now().toString(36)}.${crypto.randomBytes(6).toString('hex')}@${domain}>`;
  const from = cfg.fromName
    ? `${encodeHeader(cfg.fromName)} <${cfg.fromEmail}>`
    : `<${cfg.fromEmail}>`;
  const head = [
    `From: ${from}`,
    `To: <${to}>`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];
  let body;
  if (html) {
    const boundary = `----dingwo${crypto.randomBytes(8).toString('hex')}`;
    head.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    body = [
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(text || ''),
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(html),
      `--${boundary}--`,
    ].join('\r\n');
  } else {
    head.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64');
    body = base64Lines(text || '');
  }
  return { raw: `${head.join('\r\n')}\r\n\r\n${body}`, messageId };
}

/**
 * 发送一封邮件
 * @returns {Promise<{ok:true, messageId:string, host:string}>}
 */
async function sendMail({ to, subject, text, html }) {
  const cfg = config();
  if (!cfg.enabled) {
    const err = new Error(status().hint);
    err.code = 'MAIL_NOT_CONFIGURED';
    throw err;
  }
  const rcpt = String(to || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rcpt)) {
    throw Object.assign(new Error('收件邮箱格式不正确'), { status: 400 });
  }
  // 测试/演示模式：不真正连 SMTP，只校验配置与地址
  if (process.env.MAIL_DRY === '1') {
    return { ok: true, messageId: `dry-${Date.now()}`, host: 'dry-run' };
  }
  const socket = await connect(cfg);
  const session = new SmtpSession(socket);
  try {
    await session.cmd(null, [220]);
    await session.cmd('EHLO localhost', [250]);
    await session.cmd('AUTH LOGIN', [334]);
    await session.cmd(Buffer.from(cfg.user, 'utf8').toString('base64'), [334]);
    await session.cmd(Buffer.from(cfg.pass, 'utf8').toString('base64'), [235]);
    await session.cmd(`MAIL FROM:<${cfg.fromEmail}>`, [250]);
    await session.cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
    await session.cmd('DATA', [354]);
    const { raw, messageId } = buildMessage(cfg, { to: rcpt, subject, text, html });
    await session.cmd(`${dotStuff(raw)}\r\n.`, [250]);
    try {
      await session.cmd('QUIT', [221]);
    } catch (_) {
      /* 有些服务器直接断连，不影响投递 */
    }
    return { ok: true, messageId, host: cfg.host };
  } finally {
    session.close();
  }
}

module.exports = { config, status, reload, sendMail, CONFIG_FILE };
