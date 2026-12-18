'use strict';

/**
 * 邮箱验证码：注册 / 绑定邮箱 / 找回密码
 * - 6 位数字，10 分钟有效，最多试 5 次
 * - 同一邮箱同一用途 60 秒内只能发一次，每小时最多 10 封
 * - 只存内存，进程重启后失效（可接受：验证码本身就是短时凭证）
 */
const crypto = require('crypto');
const mailer = require('./mailer');

const TTL = 10 * 60 * 1000;
const RESEND_GAP = 60 * 1000;
const HOURLY_LIMIT = 10;
const MAX_ATTEMPTS = 5;

const store = new Map(); // key -> { code, exp, tries, sentAt, history: [ts] }

const PURPOSES = {
  register: { label: '注册验证', subject: '注册验证码', tip: '用于创建新公司或加入公司' },
  bind: { label: '邮箱绑定', subject: '邮箱绑定验证码', tip: '用于给你的账号绑定邮箱' },
  reset: { label: '找回密码', subject: '找回密码验证码', tip: '用于重置登录密码' },
};

function normalize(email) {
  return String(email || '').trim().toLowerCase();
}

function isValid(email) {
  const e = normalize(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
}

function mask(email) {
  const e = normalize(email);
  const at = e.indexOf('@');
  if (at < 1) return '';
  const name = e.slice(0, at);
  const domain = e.slice(at);
  if (name.length <= 2) return `${name[0] || ''}***${domain}`;
  return `${name.slice(0, 2)}***${name.slice(-1)}${domain}`;
}

function keyOf(email, purpose) {
  return `${purpose}:${normalize(email)}`;
}

function sweep() {
  const now = Date.now();
  for (const [key, rec] of store) {
    if (now - rec.sentAt > 60 * 60 * 1000 && now > rec.exp) store.delete(key);
  }
}

/** 检查是否允许发送，返回空字符串表示可以 */
function checkSendable(email, purpose) {
  if (!isValid(email)) return '邮箱格式不正确';
  if (!PURPOSES[purpose]) return '验证码用途不正确';
  const rec = store.get(keyOf(email, purpose));
  if (rec) {
    const gap = Date.now() - rec.sentAt;
    if (gap < RESEND_GAP) {
      return `发送太频繁，请 ${Math.ceil((RESEND_GAP - gap) / 1000)} 秒后再试`;
    }
    const recent = (rec.history || []).filter((t) => Date.now() - t < 60 * 60 * 1000);
    if (recent.length >= HOURLY_LIMIT) return '该邮箱一小时内验证码次数过多，请稍后再试';
  }
  return '';
}

function buildMail(purpose, code, extra) {
  const meta = PURPOSES[purpose] || PURPOSES.bind;
  const minutes = Math.round(TTL / 60000);
  const action = meta.label;
  const text = [
    '钉我进销存',
    '',
    `你的${meta.label}验证码是：${code}`,
    `${minutes} 分钟内有效，请勿转发给他人。`,
    extra ? `账号：${extra}` : '',
    '',
    '如果这不是你本人的操作，请忽略本邮件。',
  ]
    .filter(Boolean)
    .join('\n');
  const html = `<div style="font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e8ecf5;border-radius:12px">
  <div style="font-size:13px;color:#6b7a99;letter-spacing:.5px">钉我进销存</div>
  <h2 style="margin:10px 0 4px;font-size:19px;color:#1b2540">${action}验证码</h2>
  <p style="margin:0 0 18px;font-size:13px;color:#6b7a99">${meta.tip}</p>
  <div style="font-size:32px;font-weight:700;letter-spacing:8px;color:#3f5fd8;background:#f4f7ff;border-radius:10px;padding:16px 0;text-align:center">${code}</div>
  <p style="margin:16px 0 0;font-size:12.5px;color:#6b7a99">${minutes} 分钟内有效，请勿转发给他人。${
    extra ? `账号：${extra}` : ''
  }</p>
  <p style="margin:18px 0 0;font-size:11.5px;color:#9aa8c4">如果这不是你本人的操作，请忽略本邮件。</p>
</div>`;
  return { subject: `【钉我进销存】${meta.subject}`, text, html };
}

/**
 * 生成并发送验证码
 * @returns {Promise<{ok:true, masked:string, expiresIn:number, mailConfigured:boolean}>}
 */
async function send(email, purpose, extra) {
  const block = checkSendable(email, purpose);
  if (block) throw Object.assign(new Error(block), { status: 400 });
  const code = String(crypto.randomInt(100000, 1000000));
  const mail = buildMail(purpose, code, extra);
  if (!mailer.status().configured) {
    const err = new Error('系统还没配置发件邮箱，请联系管理员配置后再试');
    err.status = 503;
    throw err;
  }
  await mailer.sendMail({ to: normalize(email), subject: mail.subject, text: mail.text, html: mail.html });
  sweep();
  const key = keyOf(email, purpose);
  const prev = store.get(key);
  const history = ((prev && prev.history) || []).filter((t) => Date.now() - t < 60 * 60 * 1000);
  history.push(Date.now());
  store.set(key, { code, exp: Date.now() + TTL, tries: 0, sentAt: Date.now(), history });
  return { ok: true, masked: mask(email), expiresIn: Math.round(TTL / 60000), mailConfigured: true };
}

/** 校验验证码（成功后立即作废） */
function verify(email, purpose, code) {
  const rec = store.get(keyOf(email, purpose));
  if (!rec) return { ok: false, reason: '请先获取验证码' };
  if (Date.now() > rec.exp) {
    store.delete(keyOf(email, purpose));
    return { ok: false, reason: '验证码已过期，请重新获取' };
  }
  if (rec.tries >= MAX_ATTEMPTS) {
    store.delete(keyOf(email, purpose));
    return { ok: false, reason: '验证码错误次数过多，请重新获取' };
  }
  const input = String(code || '').trim();
  if (!input || input !== rec.code) {
    rec.tries += 1;
    return { ok: false, reason: `验证码不正确，还可尝试 ${Math.max(0, MAX_ATTEMPTS - rec.tries)} 次` };
  }
  store.delete(keyOf(email, purpose));
  return { ok: true };
}

function peek(email, purpose) {
  const rec = store.get(keyOf(email, purpose));
  if (!rec) return null;
  const out = { exp: rec.exp, tries: rec.tries, sentAt: rec.sentAt };
  // 仅在 dry 模式（本地测试/演示，不发真实邮件）下回显验证码，方便自动化测试
  if (process.env.MAIL_DRY === '1') out.code = rec.code;
  return out;
}

function reset() {
  store.clear();
}

module.exports = { TTL, PURPOSES, normalize, isValid, mask, send, verify, peek, reset, checkSendable };
