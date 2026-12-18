'use strict';

/**
 * 本地访问密码与登录态：
 * - 密码使用 scrypt + 随机盐哈希后保存在账套 auth 字段，明文不落盘
 * - 密码规则：至少 8 位，同时包含大写字母、小写字母和数字
 * - 登录后签发内存 token（默认 12 小时），用于接口鉴权
 * - 恢复备份等敏感操作需再次校验密码
 */

const crypto = require('crypto');
const store = require('./store');
const registry = require('./registry');
const { beijingISO } = require('./util');

const TOKEN_TTL = 12 * 60 * 60 * 1000;
const tokens = new Map();
const CLOUD = process.env.APP_MODE === 'cloud';

function isCloud() { return CLOUD; }

function validatePassword(password) {
  const s = String(password || '');
  if (s.length < 8) return '密码至少 8 位';
  if (!/[a-z]/.test(s)) return '密码需包含小写字母';
  if (!/[A-Z]/.test(s)) return '密码需包含大写字母';
  if (!/\d/.test(s)) return '密码需包含数字';
  return '';
}

function hashWith(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function isInitialized() {
  const auth = store.get().auth;
  return !!(auth && auth.hash && auth.salt);
}

function setPassword(password) {
  const error = validatePassword(password);
  if (error) throw Object.assign(new Error(error), { status: 400 });
  const salt = crypto.randomBytes(16).toString('hex');
  store.get().auth = {
    salt,
    hash: hashWith(password, salt),
    updatedAt: beijingISO(),
  };
  // 改密后让所有旧登录态失效
  tokens.clear();
}

function verifyPassword(password) {
  const auth = store.get().auth;
  if (!auth || !auth.hash || !auth.salt) return false;
  const expected = Buffer.from(auth.hash, 'hex');
  const actual = Buffer.from(hashWith(password, auth.salt), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function issueToken(session = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  tokens.set(token, { expireAt: Date.now() + TOKEN_TTL, session });
  return token;
}

function checkToken(token) {
  if (!token) return false;
  const rec = tokens.get(token);
  if (!rec) return false;
  const expireAt = rec.expireAt || rec; // 兼容旧结构
  if (expireAt < Date.now()) {
    tokens.delete(token);
    return false;
  }
  return true;
}

/** 取出 token 绑定的会话（用户/租户），供鉴权后设置上下文 */
function sessionOf(token) {
  const rec = tokens.get(token);
  if (!rec || typeof rec === 'number') return {};
  return rec.session || {};
}

function revokeUserTokens(userId) {
  for (const [token, rec] of tokens.entries()) {
    if (rec && rec.session && rec.session.userId === userId) tokens.delete(token);
  }
}

function revokeToken(token) {
  if (token) tokens.delete(token);
}

module.exports = {
  TOKEN_TTL,
  isCloud,
  validatePassword,
  isInitialized,
  setPassword,
  verifyPassword,
  issueToken,
  checkToken,
  sessionOf,
  revokeToken,
  revokeUserTokens,
};
