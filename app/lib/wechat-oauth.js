'use strict';

/**
 * 微信公众号网页授权（H5 免登）
 * - 仅云端多租户模式启用
 * - 配置来源（优先级从高到低）：
 *   1) 环境变量 WECHAT_APP_ID / WECHAT_APP_SECRET / WECHAT_OAUTH_REDIRECT
 *   2) data/wechat.json：{ "appId": "...", "appSecret": "...", "name": "钉我智能", "scope": "snsapi_base", "enabled": true }
 * - 默认使用 snsapi_base 静默授权，只拿 openid，不弹用户信息授权页
 * - state 与一次性 ticket 都只存在内存，带过期时间，避免回调被重放
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CLOUD = process.env.APP_MODE === 'cloud';
const CONFIG_FILE = path.join(__dirname, '..', 'data', 'wechat.json');
const STATE_TTL = 10 * 60 * 1000;
const TICKET_TTL = 5 * 60 * 1000;

let configCache = null;
const states = new Map();
const tickets = new Map();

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
  if (configCache) return configCache;
  const file = readFileConfig();
  const appId = String(process.env.WECHAT_APP_ID || file.appId || '').trim();
  const appSecret = String(process.env.WECHAT_APP_SECRET || file.appSecret || '').trim();
  const name = String(process.env.WECHAT_NAME || file.name || '微信').trim() || '微信';
  const scope = String(process.env.WECHAT_OAUTH_SCOPE || file.scope || 'snsapi_base').trim() || 'snsapi_base';
  const redirectUri = String(process.env.WECHAT_OAUTH_REDIRECT || file.redirectUri || '').trim();
  configCache = {
    appId,
    appSecret,
    name,
    scope: scope === 'snsapi_userinfo' ? 'snsapi_userinfo' : 'snsapi_base',
    redirectUri,
    enabled: CLOUD && file.enabled !== false && !!appId && !!appSecret,
  };
  return configCache;
}

function isEnabled() {
  return config().enabled;
}

/** 回调地址：优先环境变量/配置，否则按当前请求的协议与域名推导 */
function callbackUrl(req) {
  const fixed = config().redirectUri;
  if (fixed) return fixed;
  const headers = (req && req.headers) || {};
  const proto = String(headers['x-forwarded-proto'] || (req && req.socket && req.socket.encrypted ? 'https' : 'http'))
    .split(',')[0]
    .trim() || 'https';
  const host = String(headers['x-forwarded-host'] || headers.host || '').split(',')[0].trim();
  return `${proto}://${host}/api/auth/wechat/callback`;
}

function authorizeUrl(state, redirectUri) {
  const params = new URLSearchParams({
    appid: config().appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: config().scope,
    state,
  });
  return `https://open.weixin.qq.com/connect/oauth2/authorize?${params.toString()}#wechat_redirect`;
}

function describeError(code, fallback) {
  const map = {
    '-1': '微信系统繁忙，请稍后重试',
    40001: 'AppSecret 不正确，请检查公众号配置',
    40013: 'AppID 无效，请检查公众号配置',
    40029: '授权码无效或已使用，请重新发起微信登录',
    40125: 'AppSecret 无效，请检查公众号配置',
    40163: '授权码已被使用，请重新发起微信登录',
    40164: '服务器 IP 不在公众号 IP 白名单，请在公众号后台添加',
    41008: '缺少授权码，请重新发起微信登录',
    42001: '微信 access_token 已过期，请重试',
    45009: '微信接口调用频率超限，请稍后重试',
    48001: '公众号没有网页授权权限（需认证服务号）',
  };
  return map[String(code)] || fallback || `微信接口返回错误（${code}）`;
}

async function getJson(url) {
  if (typeof fetch !== 'function') throw new Error('当前运行环境不支持网络请求');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
    if (!res.ok) throw new Error(`微信接口 HTTP ${res.status}`);
    if (!data) throw new Error('微信接口返回格式异常');
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('连接微信接口超时，请稍后重试');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** code 换 openid（网页授权专用 access_token，不用于其他微信接口） */
async function exchangeCode(code) {
  const cfg = config();
  if (!cfg.appId || !cfg.appSecret) throw new Error('微信免登未配置 AppID / AppSecret');
  const url = `https://api.weixin.qq.com/sns/oauth2/access_token?${new URLSearchParams({
    appid: cfg.appId,
    secret: cfg.appSecret,
    code: String(code || ''),
    grant_type: 'authorization_code',
  }).toString()}`;
  const data = await getJson(url);
  if (data && data.errcode) throw new Error(describeError(data.errcode, data.errmsg));
  if (!data || !data.openid) throw new Error('微信没有返回 openid，请重新授权');
  return {
    openid: String(data.openid),
    unionid: String(data.unionid || ''),
    scope: String(data.scope || ''),
  };
}

function prune(map, ttl) {
  const now = Date.now();
  for (const [key, rec] of map.entries()) {
    if (!rec || now - rec.createdAt > ttl) map.delete(key);
  }
}

function createState(payload = {}) {
  prune(states, STATE_TTL);
  const state = crypto.randomBytes(18).toString('hex');
  states.set(state, { ...payload, createdAt: Date.now() });
  return state;
}

function takeState(state) {
  const key = String(state || '');
  const rec = states.get(key);
  if (!rec) return null;
  states.delete(key);
  if (Date.now() - rec.createdAt > STATE_TTL) return null;
  return rec;
}

function createTicket(payload = {}) {
  prune(tickets, TICKET_TTL);
  const ticket = crypto.randomBytes(24).toString('hex');
  tickets.set(ticket, { ...payload, createdAt: Date.now() });
  return ticket;
}

function takeTicket(ticket) {
  const key = String(ticket || '');
  const rec = tickets.get(key);
  if (!rec) return null;
  tickets.delete(key);
  if (Date.now() - rec.createdAt > TICKET_TTL) return null;
  return rec;
}

/** 绑定场景允许输错密码重试，但最多 5 次；成功后再 consume */
function peekTicket(ticket) {
  const key = String(ticket || '');
  const rec = tickets.get(key);
  if (!rec) return null;
  if (Date.now() - rec.createdAt > TICKET_TTL) {
    tickets.delete(key);
    return null;
  }
  return rec;
}

function consumeTicket(ticket) {
  tickets.delete(String(ticket || ''));
}

function failTicket(ticket) {
  const key = String(ticket || '');
  const rec = tickets.get(key);
  if (!rec) return;
  rec.attempts = (Number(rec.attempts) || 0) + 1;
  if (rec.attempts >= 5) tickets.delete(key);
}

module.exports = {
  CONFIG_FILE,
  STATE_TTL,
  TICKET_TTL,
  config,
  isEnabled,
  callbackUrl,
  authorizeUrl,
  describeError,
  exchangeCode,
  createState,
  takeState,
  createTicket,
  takeTicket,
  peekTicket,
  consumeTicket,
  failTicket,
};
