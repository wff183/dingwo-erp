'use strict';

const pad = (n, len = 2) => String(n).padStart(len, '0');

// 北京时间基准：不依赖服务器/浏览器所在时区，一律按 UTC+8 计算
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
function beijingDate(d = new Date()) {
  const t = d instanceof Date ? d.getTime() : new Date(d).getTime();
  return new Date(t + BEIJING_OFFSET_MS);
}
/** 北京时间 ISO 字符串：YYYY-MM-DDTHH:mm:ss（无时区尾缀，按北京时间解读） */
function beijingISO(d = new Date()) {
  const b = beijingDate(d);
  return `${b.getUTCFullYear()}-${pad(b.getUTCMonth() + 1)}-${pad(b.getUTCDate())}T${pad(b.getUTCHours())}:${pad(b.getUTCMinutes())}:${pad(b.getUTCSeconds())}`;
}

function fmtDate(d = new Date()) {
  const b = beijingDate(d);
  return `${b.getUTCFullYear()}-${pad(b.getUTCMonth() + 1)}-${pad(b.getUTCDate())}`;
}

function nowIso() {
  return beijingISO();
}

function today() {
  return fmtDate(new Date());
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return fmtDate(d);
}

function monthKey(dateStr) {
  return String(dateStr).slice(0, 7).replace('-', '');
}

function monthStart(date = new Date()) {
  const b = beijingDate(date);
  return `${b.getUTCFullYear()}-${pad(b.getUTCMonth() + 1)}-01`;
}

function shiftMonth(date, delta) {
  const b = beijingDate(date);
  const d = new Date(b.getUTCFullYear(), b.getUTCMonth() + delta, 1);
  return d;
}

function monthLabel(date) {
  return `${date.getFullYear()}年${date.getMonth() + 1}月`;
}

function shortMonthLabel(date) {
  return `${date.getMonth() + 1}月`;
}

function daysBetween(from, to = today()) {
  const a = new Date(`${from}T00:00:00`);
  const b = new Date(`${to}T00:00:00`);
  return Math.round((b - a) / 86400000);
}

function round(n, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round((Number(n) + Number.EPSILON) * f) / f;
}

function money(n) {
  return '¥' + Number(n || 0).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function num(n) {
  return Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function maskPhone(p) {
  return p ? p.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2') : '';
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

module.exports = {
  pad,
  beijingDate,
  beijingISO,
  fmtDate,
  nowIso,
  today,
  addDays,
  monthKey,
  monthStart,
  shiftMonth,
  monthLabel,
  shortMonthLabel,
  daysBetween,
  round,
  money,
  num,
  maskPhone,
  escapeHtml,
  uid,
};
