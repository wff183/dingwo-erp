'use strict';

/**
 * 批量录入：文本识别 + Excel/CSV 表头映射。
 * 预览与导入分两步，导入只新增/补充角色，不覆盖已有商品或单位资料。
 */

const store = require('./store');
const service = require('./service');
const backup = require('./backup');
const { readTable } = require('./xlsx');
const { detectCity } = require('./cities');

const PARTNER_ALIASES = {
  name: ['名称', '单位名称', '客户名称', '供应商名称', '公司名称', '往来单位', '单位', '全称'],
  type: ['类型', '单位类型', '角色', '客户供应商', '客户/供应商'],
  contact: ['联系人', '联络人', '对接人'],
  phone: ['电话', '联系电话', '手机', '手机号', '联系方式', '电话号码'],
  address: ['地址', '单位地址', '详细地址', '联系地址'],
  city: ['城市', '所在城市', '地区'],
  taxNo: ['税号', '纳税人识别号', '统一社会信用代码', '纳税识别号'],
  creditLimit: ['信用额度', '授信额度', '信用限额'],
  note: ['备注', '说明', '描述'],
};

const ITEM_ALIASES = {
  name: ['商品名称', '名称', '商品', '产品名称', '品名'],
  code: ['商品编码', '编码', '商品编号', '货号', '编号'],
  spec: ['规格', '型号', '规格型号', '商品规格'],
  category: ['分类', '商品分类', '类别', '品类'],
  unit: ['单位', '计量单位', '基本单位'],
  purchasePrice: ['进价', '采购价', '进货价', '成本价', '采购单价', '含税进价'],
  salePrice: ['售价', '销售价', '销售单价', '零售价', '含税售价'],
  safetyStock: ['安全库存', '库存下限', '最低库存', '预警库存'],
  openingStock: ['期初库存', '期初数量', '初始库存', '库存'],
  taxRate: ['税率', '税点', '商品税率'],
  manageStock: ['库存管理', '启用库存', '是否管理库存', '管理库存'],
  note: ['备注', '说明', '描述'],
};

function normKey(v) {
  return String(v == null ? '' : v)
    .trim()
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[\s：:*＊]/g, '')
    .toLowerCase();
}

function buildAliasMap(defs) {
  const map = new Map();
  for (const [key, list] of Object.entries(defs)) {
    map.set(normKey(key), key);
    for (const alias of list) map.set(normKey(alias), key);
  }
  return map;
}

const PARTNER_KEYS = buildAliasMap(PARTNER_ALIASES);
const ITEM_KEYS = buildAliasMap(ITEM_ALIASES);

function keysFor(kind) {
  return kind === 'items' ? ITEM_KEYS : PARTNER_KEYS;
}

function aliasesFor(kind) {
  return kind === 'items' ? ITEM_ALIASES : PARTNER_ALIASES;
}

function text(v) {
  return String(v == null ? '' : v).replace(/\u00a0/g, ' ').trim();
}

function number(v) {
  const s = text(v).replace(/[¥￥,\s]/g, '');
  if (!s) return 0;
  const n = Number(s.replace(/%$/, ''));
  return Number.isFinite(n) ? n : NaN;
}

function parseManageStock(v) {
  const s = text(v).toLowerCase();
  if (!s) return true;
  if (['否', '不', '不管理', '不管理库存', 'false', '0', 'off', 'no'].includes(s)) return false;
  if (['是', '管理', '管理库存', 'true', '1', 'on', 'yes'].includes(s)) return true;
  return true;
}

function parseType(v, fallback = 'customer') {
  const s = text(v);
  if (/客户.*供应|供应.*客户|both|两者/i.test(s)) return 'both';
  if (/供应/.test(s)) return 'supplier';
  if (/客户/.test(s)) return 'customer';
  return fallback === 'supplier' || fallback === 'both' ? fallback : 'customer';
}

function rolesOfType(type) {
  if (type === 'both') return ['customer', 'supplier'];
  return [type === 'supplier' ? 'supplier' : 'customer'];
}

function splitNameSpec(row) {
  let name = text(row.name);
  let spec = text(row.spec);
  if (!spec) {
    const m = name.match(/^([\u4e00-\u9fa5][\u4e00-\u9fa5（）()·]*)\s+([A-Za-z0-9][^\s]*)$/);
    if (m) {
      name = m[1].trim();
      spec = m[2].trim();
    }
  }
  return { name, spec };
}

function normalizePartner(row, defaultType) {
  const name = text(row.name);
  const type = parseType(row.type, defaultType);
  const address = text(row.address);
  return {
    name,
    type,
    roles: rolesOfType(type),
    contact: text(row.contact),
    phone: text(row.phone),
    address,
    city: text(row.city) || (address ? detectCity(address) : ''),
    taxNo: text(row.taxNo),
    creditLimit: number(row.creditLimit),
    note: text(row.note).slice(0, 200),
  };
}

function normalizeItem(row) {
  const { name, spec } = splitNameSpec(row);
  const taxRaw = text(row.taxRate);
  const taxNum = taxRaw ? number(row.taxRate) : 13;
  return {
    name,
    code: text(row.code),
    spec,
    category: text(row.category) || '未分类',
    unit: text(row.unit) || '个',
    purchasePrice: number(row.purchasePrice),
    salePrice: number(row.salePrice),
    safetyStock: number(row.safetyStock),
    openingStock: number(row.openingStock),
    taxRate: [0, 6, 9, 13].includes(taxNum) ? taxNum : 13,
    manageStock: parseManageStock(row.manageStock),
    note: text(row.note).slice(0, 200),
  };
}

function validatePartner(row) {
  const errors = [];
  if (!row.name) errors.push('名称为空');
  if (row.name.length > 80) errors.push('名称过长');
  if (!Number.isFinite(row.creditLimit) || row.creditLimit < 0) errors.push('信用额度必须是非负数字');
  return errors;
}

function validateItem(row) {
  const errors = [];
  if (!row.name) errors.push('商品名称为空');
  if (row.name.length > 80) errors.push('商品名称过长');
  for (const [key, label] of [
    ['purchasePrice', '进价'],
    ['salePrice', '售价'],
    ['safetyStock', '安全库存'],
    ['openingStock', '期初库存'],
  ]) {
    if (!Number.isFinite(row[key]) || row[key] < 0) errors.push(`${label}必须是非负数字`);
  }
  return errors;
}

function tableToRecords(matrix, kind) {
  if (!Array.isArray(matrix) || !matrix.length) throw new Error('表格中没有可读取的数据');
  const keyMap = keysFor(kind);
  const maxScan = Math.min(10, matrix.length);
  let headerIndex = -1;
  let best = 0;
  for (let i = 0; i < maxScan; i += 1) {
    const hit = matrix[i].filter((c) => keyMap.has(normKey(c))).length;
    if (hit > best) {
      best = hit;
      headerIndex = i;
    }
  }
  if (headerIndex < 0 || best < 1) {
    throw new Error('未识别到表头，请确认第一行包含“名称/商品名称”等字段，或下载模板填写');
  }
  const header = matrix[headerIndex].map((c) => keyMap.get(normKey(c)) || '');
  const records = [];
  for (let r = headerIndex + 1; r < matrix.length; r += 1) {
    const line = matrix[r];
    if (!line || !line.some((c) => text(c))) continue;
    const record = {};
    header.forEach((key, i) => {
      if (key) record[key] = line[i] == null ? '' : line[i];
    });
    records.push(record);
  }
  return {
    records,
    headers: matrix[headerIndex].map((c) => text(c)),
    format: 'table',
  };
}

function matchLabel(segment, keyMap) {
  const s = text(segment);
  if (!s) return null;
  let m = s.match(/^([^:：]{1,16})[:：]\s*([\s\S]+)$/);
  if (m) {
    const key = keyMap.get(normKey(m[1]));
    if (key) return { key, value: text(m[2]) };
  }
  const rawKeys = [];
  for (const [k, key] of keyMap) {
    if (k.length >= 2) rawKeys.push([k, key]);
  }
  rawKeys.sort((a, b) => b[0].length - a[0].length);
  for (const [k, key] of rawKeys) {
    if (s.toLowerCase().startsWith(k.toLowerCase())) {
      const value = text(s.slice(k.length).replace(/^[:：\s]+/, ''));
      if (value) return { key, value };
    }
  }
  return null;
}

function segmentLine(line, keyMap) {
  const parts = text(line)
    .split(/[，,；;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const row = {};
  let firstName = '';
  for (const part of parts) {
    const hit = matchLabel(part, keyMap);
    if (hit) row[hit.key] = hit.value;
    else if (!firstName && !row.name) firstName = part;
    else row.note = [row.note, part].filter(Boolean).join('；');
  }
  if (!row.name && firstName) row.name = firstName;
  return row;
}

function parseText(textValue, kind, defaultType) {
  const raw = String(textValue || '').replace(/\r/g, '').trim();
  if (!raw) throw new Error('请先粘贴要录入的文字');
  const keyMap = keysFor(kind);
  const paragraphs = raw.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const records = [];
  for (const block of paragraphs) {
    const lines = block.split('\n').map((s) => s.trim()).filter(Boolean);
    const hasLabelledLine = lines.some((l) => !!matchLabel(l, keyMap));
    if (lines.length > 1 && hasLabelledLine) {
      const row = {};
      let name = '';
      for (const line of lines) {
        const hit = matchLabel(line, keyMap);
        if (hit) row[hit.key] = hit.value;
        else if (!name && !row.name) name = line;
        else row.note = [row.note, line].filter(Boolean).join('；');
      }
      if (!row.name && name) row.name = name;
      records.push(row);
    } else {
      for (const line of lines) records.push(segmentLine(line, keyMap));
    }
  }
  return { records: records.filter((r) => Object.keys(r).length), headers: [], format: 'text' };
}

function existingPartner(name) {
  const target = text(name);
  return store.get().partners.find((p) => text(p.name) === target);
}

function existingItem(row) {
  const state = store.get();
  const name = text(row.name);
  const spec = text(row.spec);
  if (row.code) {
    const byCode = state.items.find((i) => text(i.code).toLowerCase() === text(row.code).toLowerCase());
    if (byCode) return byCode;
  }
  return state.items.find((i) => text(i.name) === name && text(i.spec) === spec);
}

function decorate(kind, records, defaultType) {
  const rows = [];
  for (const raw of records) {
    const row = kind === 'items' ? normalizeItem(raw) : normalizePartner(raw, defaultType);
    const errors = kind === 'items' ? validateItem(row) : validatePartner(row);
    let status = errors.length ? 'invalid' : 'new';
    let message = errors.join('；');
    let mergeRoles = [];
    if (!errors.length) {
      if (kind === 'items') {
        const hit = existingItem(row);
        if (hit) {
          status = 'duplicate';
          message = `已存在：${hit.code} ${hit.name}${hit.spec ? ' / ' + hit.spec : ''}`;
        }
      } else {
        const hit = existingPartner(row.name);
        if (hit) {
          const current = Array.isArray(hit.roles) ? hit.roles : [hit.type === 'supplier' ? 'supplier' : 'customer'];
          mergeRoles = row.roles.filter((r) => !current.includes(r));
          if (mergeRoles.length) {
            status = 'merge';
            message = `已存在，将补充角色：${mergeRoles.map((r) => (r === 'supplier' ? '供应商' : '客户')).join('、')}`;
          } else {
            status = 'duplicate';
            message = '已存在，将跳过';
          }
        }
      }
    }
    rows.push({
      ...row,
      status,
      message,
      errors,
      valid: !errors.length,
      duplicate: status === 'duplicate',
      importable: !errors.length && status !== 'duplicate',
      mergeRoles,
    });
  }
  return rows;
}

function preview(payload = {}) {
  const kind = payload.kind === 'items' ? 'items' : 'partners';
  const defaultType = ['customer', 'supplier', 'both'].includes(payload.defaultType)
    ? payload.defaultType
    : 'customer';
  let parsed;
  if (payload.mode === 'excel') {
    const b64 = String(payload.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) throw new Error('请选择要上传的 Excel 或 CSV 文件');
    let buffer;
    try {
      buffer = Buffer.from(b64, 'base64');
    } catch (_) {
      throw new Error('文件内容读取失败');
    }
    if (buffer.length > 8 * 1024 * 1024) throw new Error('文件不能超过 8MB');
    parsed = tableToRecords(readTable(buffer, payload.filename || '').rows, kind);
  } else {
    parsed = parseText(payload.text, kind, defaultType);
  }
  const rows = decorate(kind, parsed.records, defaultType);
  return {
    kind,
    format: parsed.format,
    sheetName: parsed.sheetName || '',
    headers: parsed.headers || [],
    total: rows.length,
    importable: rows.filter((r) => r.importable).length,
    invalid: rows.filter((r) => r.status === 'invalid').length,
    duplicates: rows.filter((r) => r.status === 'duplicate').length,
    merges: rows.filter((r) => r.status === 'merge').length,
    rows,
  };
}

function commit(payload = {}) {
  const kind = payload.kind === 'items' ? 'items' : 'partners';
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  if (!rows.length) throw new Error('没有可导入的数据');
  const defaultType = ['customer', 'supplier', 'both'].includes(payload.defaultType)
    ? payload.defaultType
    : 'customer';
  const prepared = rows.map((r) => {
    const row = kind === 'items' ? normalizeItem(r) : normalizePartner(r, defaultType);
    const errors = kind === 'items' ? validateItem(row) : validatePartner(row);
    return { row, errors };
  });
  const valid = prepared.filter((p) => !p.errors.length);
  if (!valid.length) throw new Error('没有通过校验的数据，请修正后重新预览');
  // 先落一个恢复点，再逐条导入；任何一条失败都不影响已成功的数据。
  backup.create('pre-import');
  let created = 0;
  let merged = 0;
  let skipped = 0;
  const failed = [];
  for (const { row } of valid) {
    try {
      if (kind === 'items') {
        if (existingItem(row)) { skipped += 1; continue; }
        service.createItem(row);
        created += 1;
      } else {
        const hit = existingPartner(row.name);
        const before = hit ? (hit.roles || [hit.type]).slice().sort().join(',') : '';
        const result = service.createPartner(row);
        const after = (result.roles || [result.type]).slice().sort().join(',');
        if (hit) {
          if (before === after) skipped += 1;
          else merged += 1;
        } else created += 1;
      }
    } catch (err) {
      failed.push({ name: row.name, message: err.message || '导入失败' });
    }
  }
  return { kind, created, merged, skipped, failed: failed.length, errors: failed.slice(0, 20) };
}

function templateCsv(kind) {
  const header =
    kind === 'items'
      ? ['商品名称', '商品编码', '规格', '分类', '单位', '进价', '售价', '税率', '库存管理', '安全库存', '期初库存', '备注']
      : ['单位名称', '类型', '联系人', '电话', '地址', '城市', '税号', '信用额度', '备注'];
  const samples =
    kind === 'items'
      ? [
          ['智能网关', '', 'XG-200', '智能硬件', '台', '680', '980', '13', '是', '10', '5', '示例，可删除'],
          ['技术服务费', '', '', '技术服务', '次', '0', '1000', '6', '否', '0', '0', '不管理库存'],
        ]
      : [
          ['宁波启明智能科技有限公司', '客户与供应商', '王工', '13800001111', '浙江省宁波市高新区扬帆路 999 号', '', '', '100000', '示例，可删除'],
          ['杭州云帆科技有限公司', '客户', '李经理', '13900002222', '浙江省杭州市滨江区江陵路 188 号', '', '', '50000', ''],
        ];
  const quote = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  return '\uFEFF' + [header, ...samples].map((r) => r.map(quote).join(',')).join('\r\n');
}

module.exports = { preview, commit, templateCsv, parseText, tableToRecords };
