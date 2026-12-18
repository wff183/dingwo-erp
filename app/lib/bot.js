'use strict';

/* ============================================================
   钉我进销存 · 统一机器人接入（企业微信 / 飞书）
   - 云端与单机共用 /api/bot/* 接口，Token 绑定账套
   - 两步开单：发指令出预览，回复「确认」才生成待审核草稿
   - 平台回调：飞书企业自建应用事件、企微自建应用消息
   ============================================================ */

const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');
const registry = require('./registry');
const wecom = require('./wecom');

const DEFAULT_CONFIG = {
  enabled: false,
  token: '',
  confirmTimeout: 30 * 60 * 1000,
  feishu: { appId: '', appSecret: '', verificationToken: '', encryptKey: '' },
  wecom: { corpId: '', secret: '', agentId: '', callbackToken: '', encodingAesKey: '' },
};

const PENDING_TTL = 30 * 60 * 1000;
const botPending = new Map();
const chatPending = new Map();
const tokenCache = new Map();

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function pick(raw, key, prev, max = 300) {
  if (raw[key] == null) return prev[key] || '';
  return String(raw[key]).trim().slice(0, max);
}

function normalize(raw = {}, prev = DEFAULT_CONFIG) {
  const rf = raw.feishu && typeof raw.feishu === 'object' ? raw.feishu : {};
  const rw = raw.wecom && typeof raw.wecom === 'object' ? raw.wecom : {};
  const pf = (prev && prev.feishu) || DEFAULT_CONFIG.feishu;
  const pw = (prev && prev.wecom) || DEFAULT_CONFIG.wecom;
  const keep = (v, old) => (v && v.includes('*') ? old || '' : v);
  return {
    enabled: raw.enabled == null ? !!prev.enabled : !!raw.enabled,
    token: keep(pick(raw, 'token', prev, 80), prev.token || ''),
    confirmTimeout: PENDING_TTL,
    feishu: {
      appId: keep(pick(rf, 'appId', pf, 80), pf.appId || ''),
      appSecret: keep(pick(rf, 'appSecret', pf, 200), pf.appSecret || ''),
      verificationToken: keep(pick(rf, 'verificationToken', pf, 120), pf.verificationToken || ''),
      encryptKey: keep(pick(rf, 'encryptKey', pf, 120), pf.encryptKey || ''),
    },
    wecom: {
      corpId: keep(pick(rw, 'corpId', pw, 80), pw.corpId || ''),
      secret: keep(pick(rw, 'secret', pw, 200), pw.secret || ''),
      agentId: keep(pick(rw, 'agentId', pw, 40), pw.agentId || ''),
      callbackToken: keep(pick(rw, 'callbackToken', pw, 120), pw.callbackToken || ''),
      encodingAesKey: keep(pick(rw, 'encodingAesKey', pw, 120), pw.encodingAesKey || ''),
    },
  };
}

function mask(v) {
  const s = String(v || '');
  if (!s) return '';
  if (s.length <= 6) return '******';
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
}

function getConfig() {
  const state = store.get();
  const raw = (state.settings && state.settings.bot) || {};
  const cfg = normalize(raw, DEFAULT_CONFIG);
  if (!cfg.token) {
    const legacy = (state.settings && state.settings.wecom && state.settings.wecom.botToken) || '';
    cfg.token = String(legacy).trim().slice(0, 80);
  }
  return cfg;
}

function validateToken(token) {
  const s = String(token == null ? '' : token).trim();
  if (!s) return '';
  if (s.length < 16 || s.length > 80) {
    throw fail('机器人 Token 长度需为 16 到 80 位', 400);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(s)) {
    throw fail('机器人 Token 只能包含字母、数字、短横线 - 和下划线 _', 400);
  }
  return s;
}

function saveConfig(raw = {}) {
  const state = store.get();
  if (raw.token != null) raw = { ...raw, token: validateToken(raw.token) };
  const cfg = normalize(raw, getConfig());
  state.settings.bot = cfg;
  store.save();
  return cfg;
}

function publicConfig(cfg = getConfig()) {
  return {
    enabled: !!cfg.enabled,
    hasToken: !!cfg.token,
    tokenMask: mask(cfg.token),
    callbackPaths: {
      feishu: '/api/bot/feishu/event',
      wecom: '/api/bot/wecom/event',
      message: '/api/bot/message',
      confirm: '/api/bot/confirm',
    },
    feishu: {
      appId: cfg.feishu.appId,
      hasAppSecret: !!cfg.feishu.appSecret,
      appSecretMask: mask(cfg.feishu.appSecret),
      hasVerificationToken: !!cfg.feishu.verificationToken,
      hasEncryptKey: !!cfg.feishu.encryptKey,
    },
    wecom: {
      corpId: cfg.wecom.corpId,
      agentId: cfg.wecom.agentId,
      hasSecret: !!cfg.wecom.secret,
      secretMask: mask(cfg.wecom.secret),
      hasCallbackToken: !!cfg.wecom.callbackToken,
      hasEncodingAesKey: !!cfg.wecom.encodingAesKey,
    },
  };
}

/** 按机器人 Token 找到账套；兼容旧版 settings.wecom.botToken */
function resolveTenant(token) {
  const own = String(token || '').trim();
  if (!own) return null;
  if (!store.isCloud()) {
    const cfg = getConfig();
    if (cfg.token === own || wecom.getConfig().botToken === own) {
      return { tenantId: '', local: true, companyName: '本机账套' };
    }
    return null;
  }
  const reg = registry.ensure();
  for (const tenant of reg.tenants || []) {
    const file = registry.tenantDataFile(tenant.id);
    if (!fs.existsSync(file)) continue;
    let db = null;
    try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
    const settings = db.settings || {};
    const botToken = (settings.bot && settings.bot.token) || '';
    const legacyToken = (settings.wecom && settings.wecom.botToken) || '';
    if ((botToken && botToken === own) || (!botToken && legacyToken && legacyToken === own)) {
      return { tenantId: tenant.id, local: false, companyName: tenant.companyName || tenant.name || '' };
    }
  }
  return null;
}

function rememberPending(pendingId, tenantId) {
  if (!pendingId) return;
  botPending.set(String(pendingId), { tenantId, createdAt: Date.now() });
  for (const [key, value] of botPending) {
    if (Date.now() - value.createdAt > PENDING_TTL) botPending.delete(key);
  }
}

function verifyPending(pendingId, tenantId) {
  const rec = botPending.get(String(pendingId || ''));
  if (!rec) throw fail('这个预览已失效，请重新发起开单指令', 400);
  if (rec.tenantId !== tenantId) throw fail('这个预览属于其他账套，请重新发起', 403);
  if (Date.now() - rec.createdAt > PENDING_TTL) {
    botPending.delete(String(pendingId));
    throw fail('这个预览已超时，请重新发起开单指令', 400);
  }
  return rec;
}

function forgetPending(pendingId) {
  botPending.delete(String(pendingId || ''));
}

function rememberChat(key, tenantId, pendingId) {
  if (!pendingId) return;
  chatPending.set(`${tenantId || ''}|${key || 'api'}`, { pendingId, createdAt: Date.now() });
}

function lastPending(key, tenantId) {
  const k = `${tenantId || ''}|${key || 'api'}`;
  const rec = chatPending.get(k);
  if (!rec) return '';
  if (Date.now() - rec.createdAt > PENDING_TTL) {
    chatPending.delete(k);
    return '';
  }
  return rec.pendingId;
}

function forgetChat(key, tenantId) {
  chatPending.delete(`${tenantId || ''}|${key || 'api'}`);
}

/** 遍历账套配置，找到第一个命中的平台回调配置 */
function eachTenantConfig(cb) {
  if (!store.isCloud()) {
    const hit = cb({ tenantId: '', local: true, companyName: '本机账套' }, getConfig());
    return hit || null;
  }
  const reg = registry.ensure();
  for (const tenant of reg.tenants || []) {
    const file = registry.tenantDataFile(tenant.id);
    if (!fs.existsSync(file)) continue;
    let db = null;
    try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
    const raw = (db.settings && db.settings.bot) || {};
    const cfg = normalize(raw, DEFAULT_CONFIG);
    if (!cfg.token && db.settings && db.settings.wecom && db.settings.wecom.botToken) {
      cfg.token = String(db.settings.wecom.botToken).trim().slice(0, 80);
    }
    const hit = cb({ tenantId: tenant.id, local: false, companyName: tenant.companyName || tenant.name || '' }, cfg);
    if (hit) return hit;
  }
  return null;
}

function parseCommand(text) {
  const s = String(text || '').trim();
  if (/^(确认|确定|确认执行|执行|好的|ok|yes|go)$/i.test(s)) return 'confirm';
  if (/^(取消|撤销|放弃|不做了|no|cancel)$/i.test(s)) return 'cancel';
  return 'message';
}

function money(n) {
  const v = Number(n || 0);
  return `¥${v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** 把/preview 卡片转成机器人可读文本，末尾附确认提示 */
function formatReply(reply = {}) {
  const plain = String(reply.text || '').replace(/<[^>]+>/g, '');
  const source = reply.engine === 'ai' ? `［AI · ${reply.model || '大模型'}］` : '［本地规则］';
  let out = `${source}${plain}`;
  const cards = Array.isArray(reply.cards) ? reply.cards : [];
  if (reply.pendingId && cards.length) {
    out += '\n\n—— 单据预览 ——';
    for (const card of cards) {
      if (card.title) out += `\n${card.title}`;
      for (const [label, value] of card.fields || []) out += `\n${label}：${value}`;
      for (const l of card.lines || []) {
        out += `\n· ${l.name || ''}${l.spec ? ` ${l.spec}` : ''} ${l.qty || 0}${l.unit || ''} × ${money(l.price)} = ${money(l.amount)}`;
      }
      if (card.total != null && card.total !== '') out += `\n${card.totalLabel || '合计'}：${money(card.total)}`;
    }
    out += '\n\n回复「确认」生成待审核草稿；回复「取消」放弃。';
  }
  if (Array.isArray(reply.entries) && reply.entries.length) {
    out += `\n\n也可以到系统里直接录入：${reply.entries.map((e) => e.label || '录入表单').join('、')}`;
  }
  return out;
}

function formatConfirm(reply = {}) {
  const plain = String(reply.text || '').replace(/<[^>]+>/g, '');
  return plain || (reply.error ? '操作失败' : '已处理');
}

/* ---------------- 飞书企业自建应用 ---------------- */

function safeEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(Buffer.from(x), Buffer.from(y));
}

function verifyFeishu({ timestamp, nonce, body, signature, eventToken, cfg }) {
  if (!cfg || (!cfg.encryptKey && !cfg.verificationToken)) return false;
  if (signature && cfg.encryptKey) {
    const expect = crypto.createHmac('sha256', cfg.encryptKey)
      .update(`${timestamp || ''}${nonce || ''}${body || ''}`)
      .digest('hex');
    return safeEqual(expect, signature);
  }
  return !!(eventToken && cfg.verificationToken && eventToken === cfg.verificationToken);
}

function decryptFeishu(payload, encryptKey) {
  const encrypted = typeof payload === 'string' ? (JSON.parse(payload).encrypt || '') : (payload.encrypt || '');
  if (!encrypted) throw fail('飞书事件缺少 encrypt 字段');
  const key = crypto.createHash('sha256').update(String(encryptKey)).digest();
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, key);
  const text = Buffer.concat([
    decipher.update(encrypted, 'base64'),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(text);
}

function parseFeishuEvent(raw, cfg) {
  let body = raw;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { throw fail('飞书事件不是合法 JSON'); }
  }
  if (cfg.encryptKey && body.encrypt) body = decryptFeishu(body, cfg.encryptKey);
  if (body.type === 'url_verification' || body.challenge) {
    return { challenge: String(body.challenge || '') };
  }
  const header = body.header || {};
  if (header.event_type !== 'im.message.receive_v1') return null;
  const ev = body.event || {};
  if ((ev.sender || {}).sender_type === 'bot') return null;
  const msg = ev.message || {};
  if (msg.message_type !== 'text') return null;
  let content = {};
  try { content = JSON.parse(msg.content || '{}'); } catch (_) { /* 忽略非 JSON 内容 */ }
  const text = String(content.text || '')
    .replace(/@_user_\d+/g, '')
    .trim();
  if (!text) return null;
  return {
    text,
    chatId: msg.chat_id || '',
    userId: ((ev.sender || {}).sender_id || {}).user_id || '',
    messageId: msg.message_id || '',
  };
}

async function feishuToken(cfg) {
  const cacheKey = `${cfg.appId}|${cfg.appSecret}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.token;
  const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret }),
  });
  const data = await res.json();
  if (data.code !== 0 || !data.tenant_access_token) {
    throw fail(`飞书获取 token 失败：${data.msg || data.code || res.status}`, 502);
  }
  tokenCache.set(cacheKey, {
    token: data.tenant_access_token,
    expires: Date.now() + Math.max(60, Number(data.expire || 7200) - 60) * 1000,
  });
  return data.tenant_access_token;
}

async function replyFeishu(cfg, chatId, text) {
  const token = await feishuToken(cfg);
  const res = await fetch('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      receive_id: chatId,
      msg_type: 'text',
      content: JSON.stringify({ text: String(text || '').slice(0, 8000) }),
    }),
  });
  const data = await res.json();
  if (data.code !== 0) throw fail(`飞书回复失败：${data.msg || data.code || res.status}`, 502);
  return data;
}

/* ---------------- 企业微信自建应用 ---------------- */

function wecomSignature(token, timestamp, nonce, encrypt) {
  const arr = [String(token || ''), String(timestamp || ''), String(nonce || ''), String(encrypt || '')];
  arr.sort();
  return crypto.createHash('sha1').update(arr.join('')).digest('hex');
}

function decryptWecom(encrypted, encodingAesKey) {
  const key = Buffer.from(`${String(encodingAesKey || '')}=`, 'base64');
  if (key.length !== 32) throw fail('企微 EncodingAESKey 不正确');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, key.slice(0, 16));
  const plain = Buffer.concat([
    decipher.update(String(encrypted || ''), 'base64'),
    decipher.final(),
  ]);
  const len = plain.readUInt32BE(16);
  return plain.slice(20, 20 + len).toString('utf8');
}

function pickXml(xml, tag) {
  const m = String(xml || '').match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`));
  return m ? m[1].trim() : '';
}

function parseWecomEvent(raw, query, cfg) {
  let body = raw;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = { encrypt: pickXml(body, 'Encrypt') }; }
  }
  const encrypted = body.encrypt || pickXml(body, 'Encrypt');
  if (query.msg_signature) {
    const expect = wecomSignature(cfg.callbackToken, query.timestamp, query.nonce, encrypted);
    if (!safeEqual(expect, query.msg_signature)) throw fail('企微消息签名不正确', 403);
  }
  if (!cfg.encodingAesKey) throw fail('请先配置企微 EncodingAESKey');
  const xml = decryptWecom(encrypted, cfg.encodingAesKey);
  if (query.echostr) return { echostr: xml };

  // 智能机器人 API 模式：解密后是 JSON（自建应用是 XML）
  if (xml.trim().startsWith('{')) {
    let ev = null;
    try { ev = JSON.parse(xml); } catch (_) { return null; }
    if (ev.msgtype === 'stream') return null;
    let text = '';
    if (ev.msgtype === 'text') text = (ev.text || {}).content || '';
    else if (ev.msgtype === 'voice') text = (ev.voice || {}).content || '';
    else if (ev.msgtype === 'mixed') {
      text = ((ev.mixed || {}).msg_item || [])
        .map((item) => (item.text || {}).content || '')
        .filter(Boolean)
        .join(' ');
    }
    text = String(text).replace(/@[^\s\u3000]+/g, '').trim();
    if (!text) return null;
    return {
      protocol: 'aibot',
      text,
      msgid: ev.msgid || '',
      aibotid: ev.aibotid || '',
      chatId: ev.chatid || `${ev.aibotid || ''}_${((ev.from || {}).userid || '')}`,
      userId: ((ev.from || {}).userid || ''),
      responseUrl: ev.response_url || '',
    };
  }

  // 自建应用：解密后是 XML
  if (pickXml(xml, 'MsgType') !== 'text') return null;
  const text = pickXml(xml, 'Content').trim();
  if (!text) return null;
  return {
    protocol: 'app',
    text,
    chatId: pickXml(xml, 'FromUserName'),
    userId: pickXml(xml, 'FromUserName'),
    agentId: pickXml(xml, 'AgentID'),
  };
}

async function wecomToken(cfg) {
  const cacheKey = `wecom|${cfg.corpId}|${cfg.secret}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.token;
  const url = `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(cfg.corpId)}&corpsecret=${encodeURIComponent(cfg.secret)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (data.errcode !== 0 || !data.access_token) {
    throw fail(`企微获取 token 失败：${data.errmsg || data.errcode || res.status}`, 502);
  }
  tokenCache.set(cacheKey, {
    token: data.access_token,
    expires: Date.now() + Math.max(60, Number(data.expires_in || 7200) - 60) * 1000,
  });
  return data.access_token;
}

async function replyWecom(cfg, userId, text) {
  const token = await wecomToken(cfg);
  const res = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      touser: userId,
      msgtype: 'text',
      agentid: Number(cfg.agentId) || 0,
      text: { content: String(text || '').slice(0, 2048) },
    }),
  });
  const data = await res.json();
  if (data.errcode !== 0) throw fail(`企微回复失败：${data.errmsg || data.errcode || res.status}`, 502);
  return data;
}

function resolveTenantByFeishu({ rawBody, signature, timestamp, nonce, body }) {
  return eachTenantConfig((session, cfg) => {
    const f = cfg.feishu;
    if (!f.appId && !f.verificationToken && !f.encryptKey) return null;
    const ok = verifyFeishu({
      timestamp, nonce, body: rawBody, signature,
      eventToken: body && body.token, cfg: f,
    });
    return ok ? session : null;
  });
}

function resolveTenantByWecom({ encrypted, signature, timestamp, nonce }) {
  return eachTenantConfig((session, cfg) => {
    const w = cfg.wecom;
    if (!w.callbackToken || !w.encodingAesKey || !signature) return null;
    const expect = wecomSignature(w.callbackToken, timestamp, nonce, encrypted);
    return safeEqual(expect, signature) ? session : null;
  });
}

async function replyWecomResponse(responseUrl, text) {
  const url = String(responseUrl || '').trim();
  if (!/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/aibot\/response\?/i.test(url)) {
    throw fail('企微 response_url 不合法', 502);
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      msgtype: 'markdown',
      markdown: { content: String(text || '').slice(0, 16000) },
    }),
  });
  const data = await res.json();
  if (data.errcode && data.errcode !== 0) {
    throw fail(`企微主动回复失败：${data.errmsg || data.errcode || res.status}`, 502);
  }
  return data;
}

const seenMsgs = new Map();

function isDuplicateMsgid(msgid) {
  const k = String(msgid || '');
  if (!k) return false;
  if (seenMsgs.has(k)) return true;
  seenMsgs.set(k, Date.now());
  for (const [key, at] of seenMsgs) {
    if (Date.now() - at > 2 * 60 * 60 * 1000) seenMsgs.delete(key);
  }
  return false;
}

module.exports = {
  DEFAULT_CONFIG,
  getConfig, saveConfig, publicConfig, validateToken, resolveTenant,
  rememberPending, verifyPending, forgetPending,
  rememberChat, lastPending, forgetChat,
  parseCommand, formatReply, formatConfirm,
  verifyFeishu, parseFeishuEvent, replyFeishu, resolveTenantByFeishu,
  wecomSignature, parseWecomEvent, replyWecom, replyWecomResponse, isDuplicateMsgid, resolveTenantByWecom,
  wecom,
};
