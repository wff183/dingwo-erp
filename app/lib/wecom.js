'use strict';

/* ============================================================
   钉我进销存 · 企业微信机器人接入
   - 群机器人 Webhook 推送（新单据 / 库存预警 / 月度结账）
   - 消息接入口：外部机器人（企微自建应用、第三方 Bot）可用 Token 调 /api/bot/message
     把一句话交给对话助手解析，返回文本结果（生成单据仍为待审核草稿）
   - 配置仅存本机账套，Token 前端只看到掩码
   ============================================================ */

const store = require('./store');
const { nowIso } = require('./util');

const DEFAULT_CONFIG = {
  enabled: false,
  webhook: '',
  events: { docCreated: true, lowStock: true, monthSettled: true },
  botToken: '',
  replyEnabled: false,
};

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function maskToken(token) {
  const s = String(token || '');
  if (!s) return '';
  if (s.length <= 6) return '******';
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
}

function normalize(raw = {}, prev = DEFAULT_CONFIG) {
  const rawEvents = raw.events && typeof raw.events === 'object' ? raw.events : {};
  const prevEvents = prev.events || DEFAULT_CONFIG.events;
  let botToken = raw.botToken == null ? prev.botToken || '' : String(raw.botToken).trim();
  if (botToken && botToken.includes('*')) botToken = prev.botToken || '';
  return {
    enabled: raw.enabled == null ? !!prev.enabled : !!raw.enabled,
    webhook: String(raw.webhook == null ? prev.webhook || '' : raw.webhook).trim().slice(0, 600),
    events: {
      docCreated: rawEvents.docCreated == null ? prevEvents.docCreated !== false : !!rawEvents.docCreated,
      lowStock: rawEvents.lowStock == null ? prevEvents.lowStock !== false : !!rawEvents.lowStock,
      monthSettled: rawEvents.monthSettled == null ? prevEvents.monthSettled !== false : !!rawEvents.monthSettled,
    },
    botToken: botToken.slice(0, 80),
    replyEnabled: raw.replyEnabled == null ? !!prev.replyEnabled : !!raw.replyEnabled,
  };
}

function getConfig() {
  const state = store.get();
  const raw = (state.settings && state.settings.wecom) || {};
  return normalize(raw, DEFAULT_CONFIG);
}

function saveConfig(raw = {}) {
  const state = store.get();
  state.settings.wecom = normalize(raw, getConfig());
  store.save();
  return state.settings.wecom;
}

function publicConfig(cfg) {
  const c = cfg || getConfig();
  return {
    enabled: !!c.enabled,
    webhook: c.webhook,
    hasWebhook: !!c.webhook,
    events: { ...c.events },
    hasBotToken: !!c.botToken,
    botTokenMask: maskToken(c.botToken),
    replyEnabled: !!c.replyEnabled,
  };
}

async function postWebhook(cfg, payload, timeout = 12) {
  if (typeof fetch !== 'function') throw fail('当前运行环境不支持网络请求', 500);
  const url = String(cfg.webhook || '').trim();
  if (!/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=/i.test(url)) {
    throw fail('请填写企业微信群机器人 Webhook（形如 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…）');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(5, timeout) * 1000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
    if (!res.ok) throw fail(`企业微信接口 HTTP ${res.status}`, 502);
    if (data && data.errcode && data.errcode !== 0) {
      throw fail(`企业微信返回错误：${data.errmsg || data.errcode}`, 502);
    }
    return { ok: true, errcode: (data && data.errcode) || 0 };
  } catch (err) {
    if (err && err.name === 'AbortError') throw fail('推送企业微信超时，请检查网络', 504);
    if (err && err.status) throw err;
    throw fail(`推送企业微信失败：${err && err.message ? err.message : err}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

function markdown(content) {
  return { msgtype: 'markdown', markdown: { content: String(content).slice(0, 3800) } };
}

async function sendTest(cfg) {
  const started = Date.now();
  await postWebhook(
    cfg,
    markdown(
      [
        '**钉我进销存 · 机器人接入测试**',
        `> 时间：${nowIso().replace('T', ' ').slice(0, 19)}`,
        '> 如果你看到这条消息，说明企业微信机器人已配置成功。',
        '> 后续新单据、库存预警、月度结账可按开关推送到本群。',
      ].join('\n')
    )
  );
  return { ok: true, latency: Date.now() - started };
}

/** 事件推送（失败静默，不影响主流程） */
async function notify(event, content) {
  const cfg = getConfig();
  if (!cfg.enabled || !cfg.webhook) return { skipped: true };
  if (!cfg.events[event]) return { skipped: true };
  try {
    await postWebhook(cfg, markdown(content));
    return { ok: true };
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
}

function notifyText(event, title, lines) {
  const body = [`**${title}**`, ...(lines || []).map((l) => `> ${l}`)];
  return notify(event, body.join('\n'));
}

function verifyBotToken(token) {
  const cfg = getConfig();
  if (!cfg.botToken) return false;
  return String(token || '') === cfg.botToken;
}

module.exports = {
  DEFAULT_CONFIG,
  normalize,
  getConfig,
  saveConfig,
  publicConfig,
  postWebhook,
  sendTest,
  notify,
  notifyText,
  verifyBotToken,
  maskToken,
};
