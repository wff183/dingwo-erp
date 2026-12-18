'use strict';

/**
 * 电子发票识别：从 PDF 文本行中提取票面要素，并在往来单位库里做相似匹配。
 * 只做解析与匹配，不碰存储（由 service.js 调用）。
 */

const { extractLines } = require('./pdftext');

/* ------------------------------------------------------------------ *
 * 文本工具
 * ------------------------------------------------------------------ */

function money(str) {
  return Number(String(str || '').replace(/[,，\s¥￥]/g, '')) || 0;
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 去括号、去修饰词的名称归一化，用于相似比较 */
function normalizeName(name) {
  return String(name || '')
    .replace(/[\s（）()〔〕【】·.,，。\-—_、:：;；"]/g, '')
    .replace(/有限(责任)?公司|股份(有限)?公司|集团|公司|厂|店|中心|经营部/g, '')
    .toLowerCase();
}

/** 二元组 Dice 相似度 0~1 */
function similarity(a, b) {
  const s1 = normalizeName(a);
  const s2 = normalizeName(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return s1 === s2 ? 1 : 0;
  const grams = (s) => {
    const m = new Map();
    for (let i = 0; i + 1 < s.length; i += 1) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  const m1 = grams(s1);
  const m2 = grams(s2);
  let hit = 0;
  let total = 0;
  for (const [g, c] of m1) {
    total += c;
    const other = m2.get(g) || 0;
    hit += Math.min(c, other);
  }
  for (const [, c] of m2) total += c;
  if (!total) return 0;
  return (2 * hit) / total;
}

/* ------------------------------------------------------------------ *
 * 票面解析
 * ------------------------------------------------------------------ */

/**
 * @param {string[]} lines 已按版面排序的文本行
 * @returns {object} 票面要素
 */
function parseInvoiceFields(lines) {
  const text = lines.join('\n');
  const flat = text.replace(/[ \t]/g, '');
  const out = {
    invoiceNo: '',
    date: '',
    buyerName: '',
    buyerTaxNo: '',
    sellerName: '',
    sellerTaxNo: '',
    amount: 0,
    taxAmount: 0,
    total: 0,
    taxRate: 0,
    kind: '',
    itemName: '',
    lines,
  };

  /* 发票号码 */
  let m = flat.match(/发\s*票\s*号\s*码[:：]?\s*([0-9]{8,24})/);
  if (m) out.invoiceNo = m[1];
  if (!out.invoiceNo) {
    m = flat.match(/(?:^|[^0-9])(\d{20})(?!\d)/);
    if (m) out.invoiceNo = m[1];
  }

  /* 开票日期 */
  m = flat.match(/开\s*票\s*日\s*期[:：]?\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (m) out.date = `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  if (!out.date) {
    m = flat.match(/开\s*票\s*日\s*期[:：]?\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) out.date = `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  }
  if (!out.date) {
    m = flat.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (m) out.date = `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  }

  /* 购销方名称（按出现顺序：购买方在前、销售方在后） */
  const names = [];
  const nameRe = /名\s*称[:：]\s*([^\n:：]{2,60}?)(?=\n|$|销\s*名称|购\s*名称|名\s*称[:：]|统一社会信用代码|纳税人识别号|税\s*号)/g;
  let nm;
  while ((nm = nameRe.exec(text))) {
    const v = nm[1].replace(/\s+/g, '').trim();
    if (v && !names.includes(v)) names.push(v);
  }
  if (names.length >= 2) {
    out.buyerName = names[0];
    out.sellerName = names[1];
  } else if (names.length === 1) {
    // 只有一个名称时，按“销售方/购买方”标注判断归属
    const idxSeller = text.search(/销\s*售\s*方/);
    const idxName = text.indexOf(names[0]);
    out.sellerName = idxSeller >= 0 && idxSeller < idxName ? names[0] : '';
    out.buyerName = out.sellerName ? '' : names[0];
  }

  /* 税号（按出现顺序：购方、销方） */
  const taxes = [];
  const taxRe = /(?:纳税人识别号|统一社会信用代码)[^0-9A-Z]{0,12}([0-9A-Z]{15,20})/g;
  let tm;
  while ((tm = taxRe.exec(flat))) {
    if (!taxes.includes(tm[1])) taxes.push(tm[1]);
  }
  if (taxes.length >= 2) {
    out.buyerTaxNo = taxes[0];
    out.sellerTaxNo = taxes[1];
  } else if (taxes.length === 1) {
    out.buyerTaxNo = taxes[0];
  }

  /* 合计金额 / 税额 */
  m = flat.match(/合\s*计[¥￥]?\s*([\d,]+\.\d{2})\s*[¥￥]?\s*([\d,]+\.\d{2})/);
  if (m) {
    out.amount = money(m[1]);
    out.taxAmount = money(m[2]);
  }

  /* 价税合计（小写） */
  m = flat.match(/[（(]\s*小\s*写\s*[）)]\s*[¥￥]?\s*([\d,]+\.\d{2})/);
  if (m) out.total = money(m[1]);
  if (!out.total) {
    m = flat.match(/价\s*税\s*合\s*计[^0-9]{0,40}?([\d,]+\.\d{2})/);
    if (m) out.total = money(m[1]);
  }
  if (!out.amount && out.total) {
    out.amount = round2(out.total - out.taxAmount);
  }
  if (!out.total && out.amount) {
    out.total = round2(out.amount + out.taxAmount);
  }

  /* 税率：优先按 税额/金额 反算，避免与单价数字粘连 */
  if (out.amount > 0) {
    out.taxRate = round2((out.taxAmount / out.amount) * 100);
  }
  m = flat.match(/(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*%/);
  if (!out.taxRate && m) out.taxRate = Number(m[1]);
  if (out.taxRate && Math.abs(out.taxRate - Math.round(out.taxRate)) < 0.02) {
    out.taxRate = Math.round(out.taxRate);
  }

  /* 发票类型 */
  if (/专用发票/.test(flat)) out.kind = '增值税专用发票';
  else if (/普通发票/.test(flat)) out.kind = '增值税普通发票';
  else if (/电子发票/.test(flat)) out.kind = '电子发票';

  /* 项目名称（*类别*名称） */
  const itemLine = lines.find((l) => /\*[^*\n]{1,24}\*/.test(l));
  if (itemLine) {
    const im = itemLine.match(/\*([^*\n]{1,24})\*\s*([^\d\s]{0,16})/);
    if (im) out.itemName = `*${im[1]}*${im[2] || ''}`;
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * 往来单位匹配
 * ------------------------------------------------------------------ */

function rolesOf(partner) {
  return Array.isArray(partner.roles) && partner.roles.length ? partner.roles : [partner.type];
}

/**
 * @returns {{partner: object|null, score: number, method: string, candidates: Array}}
 */
function matchPartner(partners, { name, taxNo, role }) {
  const pool = (partners || []).filter((p) => rolesOf(p).includes(role));
  const tax = String(taxNo || '').trim().toUpperCase();
  const target = String(name || '').trim();

  // 1) 税号完全一致，最可靠
  if (tax) {
    const hit = pool.find((p) => String(p.taxNo || '').trim().toUpperCase() === tax);
    if (hit) return { partner: hit, score: 100, method: '税号一致', candidates: [] };
  }

  const scored = pool
    .map((p) => {
      const n = normalizeName(p.name);
      const t = normalizeName(target);
      let score = 0;
      if (t && n === t) score = 95;
      else if (t && n && (n.indexOf(t) >= 0 || t.indexOf(n) >= 0)) score = 88;
      else score = Math.round(similarity(p.name, target) * 100);
      // 别名也参与比较
      for (const alias of p.aliases || []) {
        const s2 = normalizeName(alias) === t ? 95 : Math.round(similarity(alias, target) * 100);
        if (s2 > score) score = s2;
      }
      return { partner: p, score };
    })
    .filter((x) => x.score >= 40)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return { partner: null, score: 0, method: '', candidates: [] };

  const best = scored[0];
  const strong = best.score >= 62;
  return {
    partner: strong ? best.partner : null,
    score: best.score,
    method: strong ? (best.score >= 88 ? '名称高度相似' : '名称相似') : '',
    candidates: scored.slice(0, 5).map((x) => ({
      id: x.partner.id,
      name: x.partner.name,
      taxNo: x.partner.taxNo || '',
      score: x.score,
    })),
  };
}

/** 判断某个名称是否就是本账套主体（用于区分销项/进项） */
function isSelf(name, companyName) {
  const a = normalizeName(name);
  const b = normalizeName(companyName);
  if (!a || !b) return false;
  if (a === b || a.indexOf(b) >= 0 || b.indexOf(a) >= 0) return true;
  return similarity(name, companyName) >= 0.8;
}

/** 判断发票是销项还是进项 */
function guessType(fields, companyName) {
  const sellerIsSelf = isSelf(fields.sellerName, companyName);
  const buyerIsSelf = isSelf(fields.buyerName, companyName);
  if (sellerIsSelf && !buyerIsSelf) return 'sales';
  if (buyerIsSelf && !sellerIsSelf) return 'purchase';
  if (sellerIsSelf && buyerIsSelf) return 'sales';
  return 'purchase';
}

module.exports = {
  parseInvoiceFields,
  matchPartner,
  guessType,
  isSelf,
  normalizeName,
  similarity,
  extractLines,
};
