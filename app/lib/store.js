'use strict';

const fs = require('fs');
const path = require('path');
const backup = require('./backup');
const context = require('./context');
const registry = require('./registry');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DEFAULT_FILE = path.join(DATA_DIR, 'db.json');
const CLOUD = process.env.APP_MODE === 'cloud';

let state = null; // local 模式的单例
const tenantStates = new Map(); // cloud 模式：tenantId -> { file, state }

function isCloud() {
  return CLOUD;
}

/** 当前请求应使用的数据文件路径 */
function activeFile() {
  if (CLOUD) {
    const tid = context.tenantId();
    if (!tid) return DEFAULT_FILE; // 未鉴权路由（如注册）不读写业务账套
    return registry.tenantDataFile(tid);
  }
  return DEFAULT_FILE;
}

/** 取得当前请求对应的账套 state */
function activeState() {
  if (CLOUD) {
    const tid = context.tenantId();
    if (!tid) return null;
    if (!tenantStates.has(tid)) {
      const file = registry.tenantDataFile(tid);
      let s;
      if (fs.existsSync(file)) s = JSON.parse(fs.readFileSync(file, 'utf8'));
      else s = require('./seed').buildBlank();
      tenantStates.set(tid, { file, state: s });
    }
    return tenantStates.get(tid).state;
  }
  return state;
}

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function init(factory) {
  ensureDir();
  if (CLOUD) {
    // cloud 模式不加载单一账套，账套在首次访问时按租户懒加载
    registry.ensure();
    return null;
  }
  if (fs.existsSync(DEFAULT_FILE)) {
    try {
      state = JSON.parse(fs.readFileSync(DEFAULT_FILE, 'utf8'));
      return state;
    } catch (err) {
      const bak = `${DEFAULT_FILE}.broken-${Date.now()}`;
      fs.copyFileSync(DEFAULT_FILE, bak);
      console.warn(`[store] 数据文件损坏，已备份到 ${bak}，将重新初始化。`);
    }
  }
  state = factory();
  save();
  return state;
}

function get() {
  const s = CLOUD ? activeState() : state;
  if (!s) throw new Error('数据存储尚未初始化（或当前请求无租户上下文）');
  return s;
}

function save() {
  const file = activeFile();
  const s = CLOUD ? activeState() : state;
  if (!s) return;
  ensureDir();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { backup.maybeAuto(file, s); } catch (_) { /* 备份失败不阻断业务保存 */ }
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s), 'utf8');
  fs.renameSync(tmp, file);
}

function reload() {
  const file = activeFile();
  if (!fs.existsSync(file)) throw new Error('数据文件不存在');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (CLOUD) {
    const tid = context.tenantId();
    tenantStates.set(tid, { file, state: parsed });
    return parsed;
  }
  state = parsed;
  return state;
}

/** 供启动日志显示 */
function displayFile() {
  return CLOUD ? registry.REGISTRY_FILE : DEFAULT_FILE;
}

function nextId(prefix) {
  const s = CLOUD ? activeState() : state;
  s.meta.seq = (s.meta.seq || 1000) + 1;
  return `${prefix}_${s.meta.seq}`;
}

/**
 * 生成单据编号，例如 CG202611001 / XS202611003。
 * 扫描已有单据取当前年月最大流水号，避免计数器漂移。
 */
function nextNo(docType, prefix, date) {
  const s = CLOUD ? activeState() : state;
  const ym = String(date).slice(0, 7).replace('-', '');
  const list = s[docType] || [];
  const re = new RegExp(`^${prefix}${ym}(\\d+)$`);
  let max = 0;
  for (const doc of list) {
    const m = re.exec(doc.no || '');
    if (m) max = Math.max(max, Number(m[1]) || 0);
  }
  return `${prefix}${ym}${String(max + 1).padStart(3, '0')}`;
}

function reset(factory, prepare) {
  const file = activeFile();
  try { backup.create('pre-reset', file); } catch (_) { /* ignore */ }
  const fresh = factory();
  if (typeof prepare === 'function') prepare(fresh);
  if (CLOUD) tenantStates.set(context.tenantId(), { file, state: fresh });
  else state = fresh;
  save();
  return fresh;
}

module.exports = {
  init, get, save, reload, nextId, nextNo, reset,
  DATA_FILE: DEFAULT_FILE, DATA_DIR, isCloud, displayFile, activeFile,
};
