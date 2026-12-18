'use strict';

/**
 * 本地数据备份：
 * - 每次保存前最多每 10 分钟自动快照一次
 * - 重置、导入、恢复前强制生成恢复点
 * - 备份文件平铺在 data/backups，默认保留最近 30 份
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { beijingISO } = require('./util');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MAX_BACKUPS = 30;
const AUTO_INTERVAL = 10 * 60 * 1000;
const NAME_RE = /^db-(\d{8})-(\d{9})-([a-z-]+?)(?:-(\d+))?\.json$/;

/**
 * 账套交换格式（跨版本稳定契约）
 * 外层信封记录版本与校验信息，真实账套固定放在 data 字段。
 * - formatVersion：信封结构版本，新增/更名外层字段时才 +1
 * - schemaVersion：账套结构版本，集合增删改时才 +1
 * 读取端对更高版本采用「兼容读取 + 提示」，不因版本号变大而拒绝，
 * 未知字段一律原样保留，保证以后版本导出的文件仍可在旧版本恢复。
 */
const ENVELOPE_FORMAT = 'dingwo-erp-backup';
const ENVELOPE_VERSION = 1;
const SCHEMA_VERSION = 2;
const APP_VERSION = (() => {
  try { return String(require('../package.json').version || '0'); } catch (_) { return '0'; }
})();

const REASON_LABEL = {
  auto: '自动快照',
  manual: '手动备份',
  startup: '启动备份',
  'pre-reset': '重置前备份',
  'pre-restore': '恢复前备份',
  'pre-import': '导入前备份',
  upload: '上传导入',
};

function ensureDir() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}${pad(d.getMilliseconds(), 3)}`;
}

function parseName(name) {
  const m = NAME_RE.exec(name);
  if (!m) return null;
  const [, date, time, reason] = m;
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)} ${time.slice(0, 2)}:${time.slice(
    2,
    4
  )}:${time.slice(4, 6)}`;
  return { name, date, time, reason, at: iso };
}

function looksLikeLedger(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && (value.settings || Array.isArray(value.items) || Array.isArray(value.partners));
}

/**
 * 拆分信封：既接受新版导出的 { format, ..., data: 账套 }，
 * 也接受旧版/手动复制的裸账套 { settings, items, ... }。
 * 未来版本只要仍把账套放在 data 里，就能被当前版本识别。
 */
function inspectPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('备份内容不是有效的进销存账套');
  }
  const inner = payload.data;
  const hasEnvelopeMark = payload.format != null || payload.formatVersion != null
    || payload.schemaVersion != null || payload.exportedAt != null || payload.checksum != null;
  if (looksLikeLedger(inner) && (hasEnvelopeMark || !looksLikeLedger(payload))) {
    if (payload.format != null && payload.format !== ENVELOPE_FORMAT) {
      throw new Error(`不支持的备份格式：${String(payload.format).slice(0, 40)}`);
    }
    return { data: inner, envelope: payload };
  }
  return { data: payload, envelope: null };
}

function unwrapData(payload) {
  try { return inspectPayload(payload).data; } catch (_) { return payload; }
}

function checksumOf(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function statsOf(payload) {
  const data = unwrapData(payload);
  const count = (key) => (Array.isArray(data && data[key]) ? data[key].length : 0);
  const items = count('items');
  const partners = count('partners');
  const orders =
    count('purchases') + count('sales') + count('receipts') + count('payments') + count('invoices');
  return { items, partners, orders, total: items + partners + orders };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function hasData(data) {
  const s = statsOf(data);
  return s.total > 0;
}

/**
 * 备份信息缓存：备份文件创建后不再变化，
 * 按「文件名 + 大小 + mtime」记忆化，避免每次列表都解析全部 JSON 大文件。
 */
const infoCache = new Map();
const INFO_CACHE_LIMIT = 500;

function infoOf(name, stat) {
  const parsed = parseName(name);
  if (!parsed) return null;
  const file = path.join(BACKUP_DIR, name);
  if (!stat) {
    try {
      stat = fs.statSync(file);
    } catch (_) {
      return null;
    }
  }
  const cacheKey = `${name}|${stat.size}|${stat.mtimeMs}`;
  const cached = infoCache.get(cacheKey);
  if (cached) return cached;
  let counts = { items: 0, partners: 0, orders: 0, total: 0 };
  try {
    counts = statsOf(readJson(file));
  } catch (_) {
    counts = { items: 0, partners: 0, orders: 0, total: 0, broken: true };
  }
  const info = {
    ...parsed,
    label: REASON_LABEL[parsed.reason] || parsed.reason,
    size: stat.size,
    counts,
  };
  if (infoCache.size >= INFO_CACHE_LIMIT) infoCache.clear();
  infoCache.set(cacheKey, info);
  return info;
}

function list() {
  ensureDir();
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((name) => NAME_RE.test(name))
    .map((name) => infoOf(name))
    .filter(Boolean)
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

function prune() {
  const all = list();
  for (const item of all.slice(MAX_BACKUPS)) {
    try {
      fs.unlinkSync(path.join(BACKUP_DIR, item.name));
    } catch (_) { /* ignore */ }
  }
}

function create(reason = 'manual', source = DATA_FILE) {
  ensureDir();
  try {
    if (!fs.existsSync(source)) return null;
  } catch (_) {
    return null;
  }
  let name = `db-${stamp()}-${reason}.json`;
  let i = 2;
  while (fs.existsSync(path.join(BACKUP_DIR, name))) {
    name = `db-${stamp()}-${reason}-${i}.json`;
    i += 1;
  }
  fs.copyFileSync(source, path.join(BACKUP_DIR, name));
  prune();
  return infoOf(name);
}

/**
 * 自动快照。先按时间节流（只读缓存列表，不解析文件），
 * 确认需要生成时才读取数据做「是否有业务数据」判断。
 * @param {string} source 数据文件路径
 * @param {object} [dataHint] 内存中的账套数据；传入后不再读取磁盘文件
 */
function maybeAuto(source = DATA_FILE, dataHint = null) {
  try {
    const last = list().find((b) => b.reason === 'auto');
    if (last) {
      const mtime = fs.statSync(path.join(BACKUP_DIR, last.name)).mtimeMs;
      if (Date.now() - mtime < AUTO_INTERVAL) return null;
    }
    const data = dataHint || (fs.existsSync(source) ? readJson(source) : null);
    if (!data || !hasData(data)) return null;
    return create('auto', source);
  } catch (_) {
    return null;
  }
}

function createStartup() {
  try {
    if (!fs.existsSync(DATA_FILE)) return null;
    const data = readJson(DATA_FILE);
    if (!hasData(data)) return null;
    return create('startup');
  } catch (_) {
    return null;
  }
}

const MAX_UPLOAD_SIZE = 25 * 1024 * 1024;
const STATE_ARRAYS = [
  'warehouses', 'items', 'partners', 'purchases', 'sales', 'orders',
  'receipts', 'payments', 'invoices', 'stockMoves',
];

/**
 * 预留的账套结构迁移点：以后 schemaVersion 升级时按版本在此补齐/转换字段。
 * 当前不做任何破坏性改写，未知集合与字段一律原样保留，
 * 这样更新版本导出的账套在旧版本里也不会丢数据。
 */
function migrateData(data, envelope, warnings) {
  void envelope;
  void warnings;
  return data;
}

/**
 * 校验账套结构并补齐缺省字段。
 * 兼容三种来源：本系统导出的信封文件、旧版裸账套、手工复制的 db.json。
 * 返回 { data, envelope, warnings }；warnings 只提示不阻断恢复。
 */
function normalizePayload(payload) {
  const { data, envelope } = inspectPayload(payload);
  const warnings = [];

  // 校验值必须按「补齐缺省字段之前」的原始账套计算，与导出端算法一致
  if (envelope && typeof envelope.checksum === 'string' && envelope.checksum !== checksumOf(data)) {
    warnings.push('文件校验值与内容不一致，可能已被修改，已按内容恢复');
  }
  if (envelope) {
    const formatVersion = Number(envelope.formatVersion) || 0;
    const schemaVersion = Number(envelope.schemaVersion) || 0;
    if (formatVersion > ENVELOPE_VERSION) {
      warnings.push(`备份来自更新的容器格式 v${formatVersion}，已按兼容模式读取`);
    }
    if (schemaVersion > SCHEMA_VERSION) {
      warnings.push(`账套结构 v${schemaVersion} 高于当前 v${SCHEMA_VERSION}，未知字段已保留`);
    }
  }

  if (!data.settings || typeof data.settings !== 'object') {
    throw new Error('备份内容不是有效的进销存账套（缺少公司设置）');
  }
  if (!Array.isArray(data.items) || !Array.isArray(data.partners)) {
    throw new Error('备份内容不是有效的进销存账套（缺少商品或往来单位）');
  }
  migrateData(data, envelope, warnings);
  for (const key of STATE_ARRAYS) {
    if (!Array.isArray(data[key])) data[key] = [];
  }
  // 旧版账套没有资金账户字段；仓库列表至少保留一个，否则开单会因取不到默认仓库而报错
  if (!Array.isArray(data.settings.fundAccounts)) data.settings.fundAccounts = [];
  if (!data.warehouses.length) {
    data.warehouses = [{ id: 'wh_main', name: '主仓', location: '', manager: '' }];
  }
  if (!data.meta || typeof data.meta !== 'object') {
    const maxId = data.items.reduce((m, item) => {
      const num = Number(String(item && item.id || '').replace(/\D/g, ''));
      return Number.isFinite(num) ? Math.max(m, num) : m;
    }, 1000);
    data.meta = { seq: maxId + 1000 };
  }
  if (typeof data.meta.seq !== 'number') data.meta.seq = 1000;
  return { data, envelope, warnings };
}

function normalizeData(payload) {
  return normalizePayload(payload).data;
}

/** 生成对外交换用的信封；登录密码哈希属于本机凭据，不随账套导出。 */
function buildEnvelope(data, source = '账套导出') {
  const payload = { ...data };
  delete payload.auth;
  return {
    format: ENVELOPE_FORMAT,
    formatVersion: ENVELOPE_VERSION,
    appVersion: APP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: beijingISO(),
    source,
    stats: statsOf(payload),
    checksum: checksumOf(payload),
    data: payload,
  };
}

function buildExport(data, source = '账套导出') {
  return JSON.stringify(buildEnvelope(data, source), null, 2);
}

function exportFilename(reason = 'export') {
  return `dingwo-backup-${stamp()}-${reason}.json`;
}

/**
 * 接收用户上传的账套文件：校验 → 落成本地恢复点 → 返回可恢复的文件名。
 * 内容不直接覆盖 db.json，仍由 restore() 统一走「先备份当前数据」流程。
 */
function importUpload(originalName, buffer) {
  const filename = String(originalName || '');
  if (!/\.json$/i.test(filename)) throw new Error('请选择 .json 格式的账套备份文件');
  if (!buffer || !buffer.length) throw new Error('备份文件内容为空');
  if (buffer.length > MAX_UPLOAD_SIZE) throw new Error('备份文件超过 25MB，请检查文件是否正确');
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch (_) {
    throw new Error('备份文件不是有效的 JSON，可能已损坏');
  }
  // 信封 / 裸账套统一解析；落地的恢复点始终为标准裸账套
  const { data, envelope, warnings } = normalizePayload(parsed);

  ensureDir();
  let name = `db-${stamp()}-upload.json`;
  let i = 2;
  while (fs.existsSync(path.join(BACKUP_DIR, name))) {
    name = `db-${stamp()}-upload-${i}.json`;
    i += 1;
  }
  const tmp = `${path.join(BACKUP_DIR, name)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, path.join(BACKUP_DIR, name));
  prune();
  return {
    name,
    filename,
    size: buffer.length,
    companyName: String(data.settings.companyName || ''),
    counts: statsOf(data),
    info: infoOf(name),
    warnings,
    source: envelope
      ? {
          format: String(envelope.format || ''),
          formatVersion: envelope.formatVersion ?? null,
          schemaVersion: envelope.schemaVersion ?? null,
          appVersion: String(envelope.appVersion || ''),
          exportedAt: String(envelope.exportedAt || ''),
          label: String(envelope.source || ''),
        }
      : { format: 'raw', appVersion: '', label: '裸账套 / 旧版备份' },
  };
}

function restore(name, target = DATA_FILE) {
  if (!NAME_RE.test(String(name || ''))) throw new Error('备份文件名称不合法');
  const source = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(source)) throw new Error('备份不存在或已被清理');
  let parsed;
  try {
    parsed = readJson(source);
  } catch (_) {
    throw new Error('备份文件损坏，无法恢复');
  }
  // 恢复点可能是用户手动放进来的导出文件（信封格式），同样拆封后写入
  const { data } = normalizePayload(parsed);
  if (fs.existsSync(target)) create('pre-restore', target);
  const tmp = `${target}.restore.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  return infoOf(name);
}

module.exports = {
  BACKUP_DIR,
  DATA_FILE,
  MAX_BACKUPS,
  list,
  create,
  maybeAuto,
  createStartup,
  restore,
  importUpload,
  normalizeData,
  normalizePayload,
  inspectPayload,
  checksumOf,
  buildEnvelope,
  buildExport,
  exportFilename,
  statsOf,
  hasData,
};
