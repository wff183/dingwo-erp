'use strict';

/**
 * 电脑端「微信扫码登录」的场景管理（仅云端）。
 *
 * 流程：
 *   1. 电脑 POST /api/auth/qr/create → 得到 scene + 二维码（二维码内容是一个 https 链接）
 *   2. 手机用微信「扫一扫」打开该链接 → 走公众号网页授权 → 拿到 openid
 *   3. 服务端把 scene 标记为已确认，并生成一次性登录票据
 *   4. 电脑轮询 /api/auth/qr/status 拿到票据 → 换 token
 *
 * scene 与票据都只存在内存，带过期时间；confirmed 后票据只发一次。
 */
const crypto = require('crypto');

const SCENE_TTL = 3 * 60 * 1000; // 二维码有效期 3 分钟
const TICKET_TTL = 60 * 1000; // 电脑取票后 60 秒内必须兑换
const MAX_SCENES = 500;

const scenes = new Map();

function sweep() {
  const now = Date.now();
  for (const [key, rec] of scenes) {
    if (now - rec.createdAt > SCENE_TTL + 60 * 1000) scenes.delete(key);
  }
  if (scenes.size > MAX_SCENES) {
    const sorted = [...scenes.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    for (let i = 0; i < sorted.length - MAX_SCENES / 2; i += 1) scenes.delete(sorted[i][0]);
  }
}

function create() {
  sweep();
  const scene = crypto.randomBytes(16).toString('hex');
  const rec = {
    scene,
    createdAt: Date.now(),
    status: 'pending', // pending | confirmed | consumed
    userId: '',
    ticket: '',
    ticketAt: 0,
    scannedAt: 0,
  };
  scenes.set(scene, rec);
  return { scene, expiresIn: Math.round(SCENE_TTL / 1000) };
}

function get(scene) {
  const key = String(scene || '').trim();
  if (!key) return null;
  const rec = scenes.get(key);
  if (!rec) return null;
  if (Date.now() - rec.createdAt > SCENE_TTL) return { ...rec, status: 'expired' };
  return rec;
}

/** 手机侧标记「已扫码确认」；同一 scene 重复确认只认第一次的用户 */
function confirm(scene, userId) {
  const rec = get(scene);
  if (!rec || rec.status === 'expired') return { ok: false, reason: 'expired' };
  if (rec.status === 'confirmed' || rec.status === 'consumed') {
    return { ok: true, duplicate: true };
  }
  rec.status = 'confirmed';
  rec.userId = String(userId || '');
  rec.scannedAt = Date.now();
  return { ok: true, duplicate: false };
}

/** 电脑轮询：确认后只发一次票据 */
function takeTicket(scene) {
  const rec = get(scene);
  if (!rec) return { status: 'expired' };
  if (rec.status === 'expired') return { status: 'expired' };
  if (rec.status === 'pending') return { status: 'pending' };
  if (rec.status === 'confirmed') {
    if (!rec.ticket || Date.now() - rec.ticketAt > TICKET_TTL) return { status: 'pending' };
    rec.status = 'consumed';
    return { status: 'confirmed', ticket: rec.ticket, userId: rec.userId };
  }
  return { status: 'consumed' };
}

function attachTicket(scene, ticket) {
  const rec = get(scene);
  if (!rec) return false;
  rec.ticket = String(ticket || '');
  rec.ticketAt = Date.now();
  return true;
}

function reset() {
  scenes.clear();
}

module.exports = { SCENE_TTL, create, get, confirm, takeTicket, attachTicket, reset };
