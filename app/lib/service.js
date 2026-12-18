'use strict';

const store = require('./store');
const invoiceOCR = require('./invoiceOCR');
const { CITIES, PROVINCES, detectCity } = require('./cities');
const {
  today,
  fmtDate,
  round,
  monthStart,
  shiftMonth,
  daysBetween,
  nowIso,
} = require('./util');

class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'AppError';
    this.status = status;
  }
}

const STATUS_TEXT = {
  draft: '待审核',
  approved: '已审核',
  void: '已作废',
  issued: '已开票',
};

const PAY_METHODS = ['银行转账', '现金', '微信收款', '支付宝', '承兑汇票', '其他'];

const S = () => store.get();

/**
 * SN 序列号台账。旧账套（无 serials 字段）按需初始化，保证原地升级后数据不变。
 */
function serialState() {
  const state = S();
  if (!Array.isArray(state.serials)) state.serials = [];
  return state.serials;
}

/** 支持逗号（中英文）、空格、分号、换行分隔，连续录入多个 SN。 */
function normalizeSnList(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw !== 'string') return [];
  return raw.split(/[,，;；\s]+/).map((x) => x.trim()).filter(Boolean);
}

function findItem(id) {
  return S().items.find((i) => i.id === id);
}

function findPartner(id) {
  return S().partners.find((p) => p.id === id);
}

function rolesOf(partner) {
  if (!partner) return [];
  if (Array.isArray(partner.roles) && partner.roles.length) {
    return partner.roles.filter((r) => r === 'customer' || r === 'supplier');
  }
  if (partner.type === 'both') return ['customer', 'supplier'];
  return [partner.type === 'supplier' ? 'supplier' : 'customer'];
}

function hasRole(partner, role) {
  return rolesOf(partner).includes(role);
}

function typeOfRoles(roles) {
  if (roles.includes('customer') && roles.includes('supplier')) return 'both';
  return roles.includes('supplier') ? 'supplier' : 'customer';
}

function typeTextOfRoles(roles) {
  if (roles.includes('customer') && roles.includes('supplier')) return '客户与供应商';
  return roles.includes('supplier') ? '供应商' : '客户';
}

function normalizeRoles(payload = {}) {
  const raw = Array.isArray(payload.roles) ? payload.roles : [payload.type];
  if (payload.type === 'both') raw.push('customer', 'supplier');
  const roles = [...new Set(raw.filter((r) => r === 'customer' || r === 'supplier'))];
  return roles.length ? roles : ['customer'];
}

function partnerHasData(partner) {
  const state = S();
  return (
    state.purchases.some((p) => p.supplierId === partner.id) ||
    state.sales.some((s) => s.customerId === partner.id) ||
    state.receipts.some((r) => r.partnerId === partner.id) ||
    state.payments.some((p) => p.partnerId === partner.id) ||
    state.invoices.some((i) => i.partnerId === partner.id) ||
    state.stockMoves.some((m) => m.partnerId === partner.id)
  );
}

function roleHasData(partner, role) {
  const state = S();
  if (role === 'customer') {
    return (
      state.sales.some((s) => s.customerId === partner.id) ||
      state.receipts.some((r) => r.partnerId === partner.id) ||
      state.invoices.some((i) => i.partnerId === partner.id && i.type === 'sales')
    );
  }
  return (
    state.purchases.some((p) => p.supplierId === partner.id) ||
    state.payments.some((p) => p.partnerId === partner.id) ||
    state.invoices.some((i) => i.partnerId === partner.id && i.type === 'purchase')
  );
}

function invoiceableDoc(doc) {
  const rate = doc.taxRate == null ? 13 : Number(doc.taxRate);
  return rate > 0;
}

function invoiceStateOf(doc) {
  const total = round(doc.total || 0);
  const invoiced = round(Math.min(total, doc.invoicedAmount || 0));
  const rate = doc.taxRate == null ? 13 : Number(doc.taxRate);
  const untaxed = !(rate > 0);
  if (untaxed) {
    return { status: 'untaxed', text: '未税不开票', tone: 'neutral', invoiceable: false, open: 0, invoiced };
  }
  if (doc.status !== 'approved') {
    return { status: 'draft', text: '待审核', tone: 'warning', invoiceable: false, open: 0, invoiced };
  }
  if (invoiced >= total - 0.009) {
    return { status: 'full', text: '已开票', tone: 'success', invoiceable: false, open: 0, invoiced };
  }
  if (invoiced > 0.009) {
    return { status: 'partial', text: '部分开票', tone: 'info', invoiceable: true, open: round(total - invoiced), invoiced };
  }
  return { status: 'none', text: '未开票', tone: 'warning', invoiceable: true, open: total, invoiced };
}

function ensureDate(value) {
  if (!value) return today();
  const str = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) throw new AppError('日期格式不正确，应为 YYYY-MM-DD');
  return str;
}

function normalizeLines(lines, kind, taxRate = 13, priceMode = 'taxInclusive', options = {}) {
  if (!Array.isArray(lines) || !lines.length) throw new AppError('请至少添加一行商品明细');
  const state = S();
  const normalized = [];
  const rate = Number(taxRate) || 0;
  for (const raw of lines) {
    const item = state.items.find((i) => i.id === raw.itemId);
    if (!item) throw new AppError('明细中的商品不存在，请重新选择');
    const qty = Number(raw.qty);
    const price = Number(raw.price);
    if (!Number.isFinite(qty) || qty <= 0) throw new AppError(`「${item.name}」的数量必须大于 0`);
    if (!Number.isFinite(price) || price < 0) throw new AppError(`「${item.name}」的单价不正确`);
    const lineRate = normalizeTaxRate(raw.taxRate != null ? raw.taxRate : item.taxRate, rate);
    const entered = round(qty * price);
    let netAmount;
    let taxAmount;
    let amount;
    if (priceMode === 'taxExclusive') {
      netAmount = entered;
      taxAmount = round(netAmount * (lineRate / 100));
      amount = round(netAmount + taxAmount);
    } else {
      amount = entered;
      netAmount = round(amount / (1 + lineRate / 100));
      taxAmount = round(amount - netAmount);
    }
    const useSn = raw.useSn === true || raw.useSn === '1';
    const snList = useSn ? normalizeSnList(raw.snList != null ? raw.snList : raw.sn) : [];
    if (useSn) {
      if (new Set(snList).size !== snList.length) {
        throw new AppError(`「${item.name}」本次录入的 SN 有重复，请检查`);
      }
      // v1.8.1：SN 个数可少于商品数量，只对已登记 SN 的部分做序列号追踪，其余按普通数量库存管理。
      // 允许留空：入库留空表示本批不登记 SN；出库留空表示按先进先出自动核销在库 SN。
      if (snList.length > qty) {
        throw new AppError(`「${item.name}」录入的 SN 个数（${snList.length}）不能多于商品数量（${qty}）`);
      }
    }
    normalized.push({
      itemId: item.id,
      name: item.name,
      spec: typeof raw.spec === 'string' && raw.spec.trim() ? raw.spec.trim().slice(0, 120) : item.spec,
      unit: item.unit,
      qty: round(qty, 3),
      price: round(price),
      taxRate: lineRate,
      netAmount,
      taxAmount,
      amount,
      useSn,
      snList,
      remark: String(raw.remark || '').trim().slice(0, 120),
    });
  }
  if (kind === 'sale' && !options.skipStockCheck) {
    const need = new Map();
    for (const line of normalized) need.set(line.itemId, (need.get(line.itemId) || 0) + line.qty);
    for (const [itemId, qty] of need) {
      const item = findItem(itemId);
      if (item.manageStock === false) continue;
      if (item.stock + 1e-9 < qty) {
        throw new AppError(
          `库存不足：「${item.name} ${item.spec}」当前库存 ${item.stock} ${item.unit}，本次需要 ${qty} ${item.unit}`
        );
      }
    }
  }
  return normalized;
}

/* ===== v1.8.7 成本口径：技术服务识别 / 近期入库价 / 订货单关联进货单价 ===== */
// 技术服务类：自身不占成本、毛利单独归集（月底结算后归集）
// v1.8.16：类别不可用（多数账套商品类别为「未分类」），改为「类别 或 名称」双重识别；
// 名称匹配需规避「服务器」「安装支架」等实体商品——只认以服务/调试/维保等结尾，或明确含「技术服务」。
const SERVICE_CATEGORY_RE = /服务|技术|咨询|维保|运维|实施|培训|安装|调试|研发|设计/;
const SERVICE_NAME_TAIL_RE = /(服务|调试|维保|运维|咨询|培训|实施|研发|设计)费?$/;
const SERVICE_NAME_KW_RE = /技术服务|安装调试|调试安装|服务费/;
const COST_SOURCE_TEXT = {
  order: '订货单进货价', linked: '关联进货单(成本已确认)', recent: '近期入库价', reference: '参考进价',
  service: '技术服务(待结算)', mixed: '多种来源', none: '未设成本',
};
function isServiceItem(item) {
  if (!item) return false;
  if (SERVICE_CATEGORY_RE.test(String(item.category || ''))) return true;
  // 去掉括号里的备注（如「(作废)」「(升级款)」）再按名称判断
  const name = String(item.name || '').replace(/[（(][^）)]*[）)]/g, '');
  if (SERVICE_NAME_KW_RE.test(name)) return true;
  if (SERVICE_NAME_TAIL_RE.test(name) && !/服务器/.test(name)) return true;
  return false;
}

// 从指定进货单取某商品单价
function purchaseLinePrice(purchaseId, itemId) {
  if (!purchaseId) return null;
  const p = S().purchases.find((x) => x.id === purchaseId);
  if (!p) return null;
  const line = (p.lines || []).find((l) => l.itemId === itemId && Number(l.price) > 0);
  return line ? { price: Number(line.price), no: p.no } : null;
}

// 取某商品最近一次「已审核」进货单单价（不晚于出库日期）
function recentPurchasePrice(itemId, asOfDate) {
  const hits = [];
  for (const p of S().purchases) {
    if (p.status !== 'approved') continue;
    if (asOfDate && String(p.date) > String(asOfDate)) continue;
    for (const line of p.lines || []) {
      if (line.itemId === itemId && Number(line.price) > 0) {
        hits.push({ date: String(p.date), createdAt: String(p.createdAt || ''), price: Number(line.price), no: p.no });
      }
    }
  }
  hits.sort((a, b) => (b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)));
  return hits[0] || null;
}

/**
 * 按新口径计算出库成本：
 * - v2.4.1：关联进货单里已有该商品进价时，服务类也按该进价结算成本（计入 costNet/goodsNet）
 * - 服务类且关联进货单里无进价：成本 0，收入计入 serviceNet（毛利待月底服务费结算后归集）
 * - 其他商品：优先用订货单关联的进货单单价 → 否则用最近已审核入库单价 → 回退参考进价
 * 返回 { costNet, goodsNet, serviceNet, costSource, costDetail }
 */
function calcSaleCostLines(lines, options = {}) {
  const state = S();
  const costRate = Number(state.settings.taxRate) || 13;
  const sources = new Set();
  const costDetail = [];
  let costNet = 0;
  let goodsNet = 0;
  let serviceNet = 0;
  for (const line of lines) {
    const item = state.items.find((i) => i.id === line.itemId);
    // v2.4.1：关联进货单里已存在该商品进货价时，无论是否服务类都按该进价结算成本（成本已随采购确认）
    const linked = options.linkedPurchaseId ? purchaseLinePrice(options.linkedPurchaseId, line.itemId) : null;
    // v1.8.16：服务识别同时看类别与名称（含「技术服务」「安装调试服务」等）
    const isService = isServiceItem(item) || (!item && /服务|技术|调试|维保|运维|实施|培训|安装/.test(String(line.name || '')));
    // v2.4.1：服务类只有在关联进货单里找不到进价时，才按「成本0、收入进 serviceNet、月底结算」处理
    if (isService && !linked) {
      serviceNet += Number(line.netAmount) || 0;
      costDetail.push({ itemId: line.itemId, unitCost: 0, source: 'service', name: line.name });
      sources.add('service');
      continue;
    }
    goodsNet += Number(line.netAmount) || 0;
    let unitCost = null;
    let source = '';
    // v2.3.31 成本口径：① 关联进货单（成本已确认，价由该单锁定）→ ② 最近进货价 → ③ 无
    // 关联进货单优先：这张出库单由该进货单下推，成本已随采购确认，不能用最近价覆盖。
    if (linked) { unitCost = linked.price; source = 'linked'; }
    if (unitCost == null) {
      const recent = recentPurchasePrice(line.itemId);
      if (recent) { unitCost = recent.price; source = 'recent'; }
    }
    if (unitCost == null) {
      unitCost = 0;
      source = 'none';
    }
    costNet += (Number(line.qty) || 0) * unitCost / (1 + costRate / 100);
    costDetail.push({ itemId: line.itemId, unitCost: round(unitCost, 4), source, name: line.name });
    sources.add(source);
  }
  // 主来源标记：全为技术服务→service；含关联进货单→linked；否则 recent/none
  let costSource = 'none';
  if (!sources.size) costSource = 'none';
  else if (sources.size === 1) costSource = [...sources][0];
  else if (sources.has('linked')) costSource = 'linked';
  else if (sources.has('recent')) costSource = 'recent';
  else if (sources.has('reference')) costSource = 'reference';
  else costSource = 'mixed';
  return {
    costNet: round(costNet),
    goodsNet: round(goodsNet),
    serviceNet: round(serviceNet),
    costSource,
    costDetail,
  };
}

/**
 * v1.8.16 全量重算出库单成本与毛利：
 * 对所有出库单（含草稿/已审核/已开票）按「最近进货价 / 技术服务成本0」口径重算
 * 并写回单据字段，修复历史半迁移单据（有 netAmount 但成本字段缺失/为 0）毛利虚高的问题。
 * 不改动金额、税额、收付款/开票状态、库存流水——只刷新成本与毛利字段。
 */
// 重算单张出库单的成本/毛利字段；返回是否发生变化（供全量/按月中调用）
function recalcSaleDocCost(doc) {
  const state = S();
  const costRate = Number(state.settings.taxRate) || 13;
  const burdenRate = Number(state.settings.taxBurdenRate) || 1;
  const lines = doc.lines || [];
  if (!lines.length) return null;
  const netAmount = doc.netAmount != null
    ? round(doc.netAmount)
    : round(Number(doc.total || 0) / (1 + (Number(doc.taxRate) || 13) / 100));
  const info = calcSaleCostLines(lines, {
    linkedPurchaseId: doc.linkedPurchaseId || doc.sourcePurchaseId || '',
    asOfDate: doc.date,
  });
  const costNet = info.costNet;
  const taxBurden = round(costNet * burdenRate / 100);
  const costAmount = round(costNet + taxBurden);
  const grossProfit = round(netAmount - costAmount);
  const taxProfit = round(costNet * (costRate / 100));
  const before = { costNet: doc.costNet, costSource: doc.costSource, grossProfit: doc.grossProfit };
  doc.costNet = costNet;
  doc.taxBurden = taxBurden;
  doc.costAmount = costAmount;
  doc.grossProfit = grossProfit;
  doc.grossMargin = netAmount ? round((grossProfit / netAmount) * 100, 1) : 0;
  doc.taxProfit = taxProfit;
  doc.taxProfitNet = round(taxProfit - taxBurden);
  doc.costSource = info.costSource;
  doc.costDetail = info.costDetail;
  doc.goodsNet = info.goodsNet;
  doc.serviceNet = info.serviceNet;
  return {
    changed: before.costNet !== costNet || before.grossProfit !== grossProfit || before.costSource !== info.costSource,
    before,
    after: { costNet, costSource: info.costSource, grossProfit },
  };
}

function recalcAllSaleProfits() {
  const state = S();
  let changed = 0;
  const details = [];
  for (const doc of state.sales || []) {
    const r = recalcSaleDocCost(doc);
    if (r && r.changed) {
      changed += 1;
      details.push({ no: doc.no, before: r.before, after: r.after });
    }
  }
  store.save();
  const metrics = computeMetrics();
  return { total: (state.sales || []).length, changed, details, metrics };
}

/* ===== v1.9.0 月度结账快照：每月初重算毛利/税费并归档，历史月份快照永久可查 ===== */
function monthKeyRange(monthKey) {
  const [y, m] = String(monthKey).split('-').map(Number);
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start, next, y, m };
}

// 计算指定月份的经营快照（口径与仪表盘 computeMetrics 一致：税额按已开发票、毛利按成本价）
function computeMonthSnapshot(monthKey) {
  const state = S();
  const { start, next, y, m } = monthKeyRange(monthKey);
  const taxRate = Number(state.settings.taxRate) || 13;
  const burdenRate = Number(state.settings.taxBurdenRate) || 1;
  const sales = (state.sales || []).filter((s) => s.status === 'approved' && s.date >= start && s.date < next);
  const purchases = (state.purchases || []).filter((p) => p.status === 'approved' && p.date >= start && p.date < next);
  const netOf = (d) => (d.netAmount != null
    ? round(d.netAmount)
    : round(Number(d.total || 0) / (1 + ((Number(d.taxRate) || taxRate) / 100))));
  const salesTotal = round(sum(sales, (s) => Number(s.total || 0)));
  const purchaseTotal = round(sum(purchases, (p) => Number(p.total || 0)));
  const netSales = round(sum(sales, netOf));
  const netPurchase = round(sum(purchases, netOf));
  // 税额：只统计已实际开具/收到的发票，未开票单据不计入；服务费普票不进项抵扣
  const noDeduct = new Set((state.purchases || []).filter((p) => p.noTaxDeduct === true).map((p) => p.id));
  const issued = (state.invoices || []).filter((i) => i.status === 'issued' && i.date >= start && i.date < next);
  const outTax = round(sum(issued.filter((i) => i.type === 'sales'),
    (i) => (i.outputTax != null ? round(i.outputTax) : round(i.taxAmount || 0))));
  const inTax = round(sum(
    issued.filter((i) => i.type === 'purchase' && !(i.billIds || []).some((id) => noDeduct.has(id))),
    (i) => (i.inputTax != null ? round(i.inputTax) : round(i.taxAmount || 0))
  ));
  const taxDiff = round(inTax - outTax);
  // 毛利：商品毛利（不含税净额-成本）+ 技术服务毛利（待结算后归集）
  const costOf = (s) => (s.costAmount != null ? round(s.costAmount) : round(netOf(s) + netOf(s) * burdenRate / 100));
  const goodsGP = round(sum(sales, (s) => round((s.goodsNet != null ? Number(s.goodsNet) : netOf(s)) - costOf(s))));
  const serviceGP = round(sum(sales, (s) => round(Number(s.serviceNet || 0))));
  const grossProfit = round(goodsGP + serviceGP);
  const settledFee = round(sum(
    (state.serviceSettlements || []).filter((x) => String(x.month) === monthKey),
    (x) => Number(x.amount || 0)
  ));
  return {
    month: monthKey,
    label: `${y}年${m}月`,
    salesTotal, purchaseTotal, netSales, netPurchase,
    goodsGrossProfit: goodsGP, serviceGrossProfit: serviceGP,
    grossProfit, grossMargin: netSales ? round((grossProfit / netSales) * 100, 1) : 0,
    settledServiceFee: settledFee, comprehensiveGrossProfit: round(grossProfit - settledFee),
    outputTax: outTax, inputTax: inTax, taxDiff,
    // 实际税务扣税金额：结账时人工填写（可选，默认 0），不参与税额重算，供年底统一统计
    actualTaxPaid: 0,
    salesCount: sales.length, purchaseCount: purchases.length, invoiceCount: issued.length,
  };
}

// 只重算指定月份出库单的成本毛利（月初重算用，不碰其他月份）
function recalcMonthSalesCost(monthKey) {
  const state = S();
  const { start, next } = monthKeyRange(monthKey);
  let changed = 0;
  for (const doc of state.sales || []) {
    if (String(doc.date) < start || String(doc.date) >= next) continue;
    const r = recalcSaleDocCost(doc);
    if (r && r.changed) changed += 1;
  }
  return changed;
}

function listMonthSettlements() {
  const state = S();
  return [...(state.monthSettlements || [])].sort((a, b) => String(b.month).localeCompare(String(a.month)));
}

// 月度结账：重算该月成本 → 生成/覆盖月度快照（已归档月份需 overwrite 才允许重算）
function settleMonth(monthKey, options = {}) {
  const state = S();
  const key = String(monthKey || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) throw new AppError('结算月份格式应为 YYYY-MM');
  if (!Array.isArray(state.monthSettlements)) state.monthSettlements = [];
  const exists = state.monthSettlements.find((x) => x.month === key);
  if (exists && !options.overwrite) throw new AppError(`${key} 已结账，如需重算请先撤销该月结账再重新结算`);
  const recalcCount = options.recalcCost === false ? 0 : recalcMonthSalesCost(key);
  const snap = computeMonthSnapshot(key);
  // 实际扣税金额可选：本次不填时保留已归档的原值（避免重算把人工填写的数字清掉）
  const paidInput = options.actualTaxPaid;
  const actualTaxPaid = paidInput == null || paidInput === ''
    ? (exists && exists.actualTaxPaid != null ? round(Number(exists.actualTaxPaid) || 0) : 0)
    : Math.max(0, round(Number(paidInput) || 0));
  const record = {
    id: exists ? exists.id : `ms_${(state.meta.seq += 1)}`,
    ...snap,
    actualTaxPaid,
    settledAt: nowIso(),
    settledBy: (state.settings.currentUser && state.settings.currentUser.name) || '',
    recalcCount,
  };
  if (exists) Object.assign(exists, record);
  else state.monthSettlements.push(record);
  store.save();
  return record;
}

// 已结账月份补填/修改实际扣税金额；只改这一个字段，不动归档快照
function updateMonthSettlementActualTax(id, amount) {
  const state = S();
  const rec = (state.monthSettlements || []).find((x) => x.id === id);
  if (!rec) throw new AppError('结算记录不存在', 404);
  const value = amount == null || amount === '' ? 0 : Math.max(0, round(Number(amount) || 0));
  rec.actualTaxPaid = value;
  store.save();
  return { ok: true, id, actualTaxPaid: value };
}

function deleteMonthSettlement(id) {
  const state = S();
  if (!Array.isArray(state.monthSettlements)) return { ok: true };
  const before = state.monthSettlements.length;
  state.monthSettlements = state.monthSettlements.filter((x) => x.id !== id);
  if (state.monthSettlements.length === before) throw new AppError('结算记录不存在', 404);
  store.save();
  return { ok: true };
}

// 待结账月份：上月尚未归档且有数据则返回该月 key，否则 null（供前端进入系统时提示）
function pendingSettlementMonth() {
  const state = S();
  const now = new Date(`${today()}T00:00:00`);
  const prev = shiftMonth(now, -1);
  const key = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
  if ((state.monthSettlements || []).some((x) => x.month === key)) return null;
  const { start, next } = monthKeyRange(key);
  const hasData = (state.sales || []).some((s) => s.date >= start && s.date < next)
    || (state.invoices || []).some((i) => i.date >= start && i.date < next);
  return hasData ? key : null;
}

function addStockMove({ date, item, qty, type, doc, note = '', unitCost }) {
  const state = S();
  state.meta.seq += 1;
  state.stockMoves.push({
    id: `sm_${state.meta.seq}`,
    date,
    itemId: item.id,
    type,
    qty: round(qty, 3),
    unitCost: unitCost == null ? null : round(unitCost, 4),
    refNo: doc ? doc.no : '手工调整',
    refId: doc ? doc.id : '',
    partnerId: (doc && (doc.supplierId || doc.customerId)) || '',
    partnerName: (doc && (doc.supplierName || doc.customerName)) || '',
    createdAt: nowIso(),
    note,
  });
}

/** 入库审核：把本单各行录入的 SN 登记为「在库」序列号。 */
function createSerialsForPurchase(doc) {
  const serials = serialState();
  for (const line of doc.lines) {
    if (!line.useSn) continue;
    const item = findItem(line.itemId);
    if (!item || item.manageStock === false) continue;
    const existing = new Set(serials.map((s) => s.sn));
    for (const sn of line.snList || []) {
      if (existing.has(sn)) throw new AppError(`SN「${sn}」已存在，不能重复入库`);
      existing.add(sn);
      stateSeqAdd();
      serials.push({
        id: `sn_${S().meta.seq}`,
        itemId: item.id,
        itemName: item.name,
        sn,
        status: 'inStock',
        inDocId: doc.id,
        inDocNo: doc.no,
        inDate: doc.date,
        outDocId: '',
        outDocNo: '',
        outDate: '',
        partnerId: doc.supplierId || '',
        partnerName: doc.supplierName || '',
        createdAt: nowIso(),
      });
    }
  }
}

/**
 * 出库审核：核销 SN。v1.8.1 起 SN 为可选标记、库存数量始终按商品数量增减：
 * - 指定了具体 SN：只核销这些 SN（个数不超过出库数量，未覆盖的数量来自无 SN 的普通库存）；
 * - 未指定具体 SN：按入库先后先进先出，自动核销最多 line.qty 件在库 SN，不再强制用户选择。
 * 无论是否选 SN，商品库存数量都由 applySale 按单据数量扣减，保持一致。
 */
function shipSerialsForSale(doc) {
  const serials = serialState();
  for (const line of doc.lines) {
    const item = findItem(line.itemId);
    if (!item || item.manageStock === false) continue;
    const available = serials.filter((s) => s.itemId === item.id && s.status === 'inStock');
    const wanted = line.snList || [];
    const ship = (s) => {
      s.status = 'shipped';
      s.outDocId = doc.id;
      s.outDocNo = doc.no;
      s.outDate = doc.date;
      s.partnerId = doc.customerId || '';
      s.partnerName = doc.customerName || '';
    };
    if (line.useSn && wanted.length) {
      // 用户明确选了 SN：逐个核销（个数已校验不超过出库数量），不强制凑满数量
      for (const sn of wanted) {
        const rec = available.find((s) => s.sn === sn);
        if (!rec) throw new AppError(`SN「${sn}」不在「${item.name}」的在库序列号中，请重新选择`);
        ship(rec);
      }
      continue;
    }
    // 未启用 SN 或启用但未选：按入库先后自动核销，最多出库数量件；库存数 < 出库数时全部核销
    available
      .slice()
      .sort((a, b) => `${a.inDate}${a.createdAt}`.localeCompare(`${b.inDate}${b.createdAt}`))
      .slice(0, Math.max(0, line.qty))
      .forEach(ship);
  }
}

function stateSeqAdd() {
  S().meta.seq = (Number(S().meta.seq) || 1000) + 1;
}

/** 修改已审核进货单时冲回该单登记的 SN（已出库的不允许改）。 */
function reverseSerialsForPurchase(doc) {
  const serials = serialState();
  const own = serials.filter((s) => s.inDocId === doc.id);
  if (own.some((s) => s.status === 'shipped')) {
    throw new AppError('该进货单登记的 SN 已有出库记录，不能修改 SN 明细');
  }
  if (own.length) {
    for (const s of own) serials.splice(serials.indexOf(s), 1);
  }
}

/** 修改已审核出货单时把该单核销的 SN 恢复为在库。 */
function reverseSerialsForSale(doc) {
  const serials = serialState();
  for (const s of serials) {
    if (s.outDocId === doc.id && s.status === 'shipped') {
      s.status = 'inStock';
      s.outDocId = '';
      s.outDocNo = '';
      s.outDate = '';
    }
  }
}

function applyPurchase(doc) {
  createSerialsForPurchase(doc);
  for (const line of doc.lines) {
    const item = findItem(line.itemId);
    if (item.manageStock === false) continue;
    item.stock = round(item.stock + line.qty, 3);
    addStockMove({ date: doc.date, item, qty: line.qty, type: 'purchase', doc });
  }
  doc.status = 'approved';
  doc.approvedAt = nowIso();
}

function applySale(doc) {
  const need = new Map();
  for (const line of doc.lines) {
    const item = findItem(line.itemId);
    if (item.manageStock === false) continue;
    need.set(line.itemId, (need.get(line.itemId) || 0) + line.qty);
  }
  for (const [itemId, qty] of need) {
    const item = findItem(itemId);
    if (item.stock + 1e-9 < qty) {
      throw new AppError(`库存不足：「${item.name} ${item.spec}」当前库存 ${item.stock} ${item.unit}`);
    }
  }
  shipSerialsForSale(doc);
  for (const line of doc.lines) {
    const item = findItem(line.itemId);
    if (item.manageStock === false) continue;
    item.stock = round(item.stock - line.qty, 3);
    addStockMove({ date: doc.date, item, qty: -line.qty, type: 'sale', doc });
  }
  doc.status = 'approved';
  doc.approvedAt = nowIso();
}

function createPurchase(payload = {}) {
  const state = S();
  const supplier = findPartner(payload.supplierId);
  if (!supplier) throw new AppError('请选择有效的供应商');
  const date = ensureDate(payload.date);
  const taxRate = Number.isFinite(Number(payload.taxRate)) && Number(payload.taxRate) >= 0
    ? Number(payload.taxRate)
    : Number(S().settings.taxRate) || 13;
  const priceMode = payload.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive';
  const lines = normalizeLines(payload.lines, 'purchase', taxRate, priceMode);
  const netAmount = round(lines.reduce((s, l) => s + l.netAmount, 0));
  const taxAmount = round(lines.reduce((s, l) => s + l.taxAmount, 0));
  const amount = round(lines.reduce((s, l) => s + l.amount, 0));
  const taxBurden = round(netAmount * (Number(S().settings.taxBurdenRate) || 1) / 100);
  state.meta.seq += 1;
  const doc = {
    id: `cg_${state.meta.seq}`,
    no: store.nextNo('purchases', 'CG', date),
    date,
    supplierId: supplier.id,
    supplierName: supplier.name,
    warehouseId: payload.warehouseId || state.warehouses[0].id,
    lines,
    amount,
    priceMode,
    taxRate,
    netAmount,
    taxAmount,
    taxBurden,
    costAmount: round(netAmount + taxBurden),
    taxProfit: taxAmount,
    taxProfitNet: round(taxAmount - taxBurden),
    total: amount,
    status: 'draft',
    remark: String(payload.remark || '').slice(0, 200),
    createdAt: nowIso(),
    approvedAt: '',
    paidAmount: 0,
    invoicedAmount: 0,
  };
  state.purchases.push(doc);
  if (payload.approve === true) applyPurchase(doc);
  store.save();
  return enrichPurchase(doc);
}

function approvePurchase(id) {
  const state = S();
  const doc = state.purchases.find((p) => p.id === id);
  if (!doc) throw new AppError('进货单不存在', 404);
  if (doc.status === 'approved') throw new AppError('该进货单已审核入库，请勿重复操作');
  if (doc.status === 'void') throw new AppError('该进货单已作废');
  applyPurchase(doc);
  store.save();
  return enrichPurchase(doc);
}

function createSale(payload = {}, options = {}) {
  const state = S();
  const customer = findPartner(payload.customerId);
  // v1.8.5：下推草稿允许「客户待选」，在完整编辑界面里再选客户（该界面客户框支持输入搜索）
  const allowNoCustomer = options.allowNoCustomer === true;
  if (!allowNoCustomer && (!customer || !hasRole(customer, 'customer'))) throw new AppError('请选择有效的客户');
  const date = ensureDate(payload.date);
  const recipientName = String(payload.recipientName || (customer && customer.contact) || (customer && customer.name) || '').trim();
  const recipientPhone = String(payload.recipientPhone || (customer ? customer.phone || '—' : '')).trim();
  const recipientAddress = String(payload.recipientAddress || (customer ? customer.address || '—' : '')).trim();

  const taxRate = Number.isFinite(Number(payload.taxRate)) && Number(payload.taxRate) >= 0
    ? Number(payload.taxRate)
    : Number(S().settings.taxRate) || 13;
  const priceMode = payload.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive';
  const lines = normalizeLines(payload.lines, 'sale', taxRate, priceMode, { skipStockCheck: !payload.approve });
  const netAmount = round(lines.reduce((s, l) => s + l.netAmount, 0));
  const taxAmount = round(lines.reduce((s, l) => s + l.taxAmount, 0));
  const amount = round(lines.reduce((s, l) => s + l.amount, 0));
  const costRate = Number(S().settings.taxRate) || 13;
  const costInfo = calcSaleCostLines(lines, {
    linkedPurchaseId: payload.linkedPurchaseId,
    asOfDate: date,
  });
  const costNet = costInfo.costNet;
  const taxBurden = round(costNet * (Number(S().settings.taxBurdenRate) || 1) / 100);
  const costAmount = round(costNet + taxBurden);
  const grossProfit = round(netAmount - costAmount);
  const taxProfit = round(costNet * (costRate / 100));
  state.meta.seq += 1;
  const doc = {
    id: `xs_${state.meta.seq}`,
    no: store.nextNo('sales', 'XS', date),
    date,
    customerId: customer ? customer.id : '',
    customerName: customer ? customer.name : '',
    recipientName,
    recipientPhone,
    recipientAddress,
    warehouseId: payload.warehouseId || state.warehouses[0].id,
    lines,
    amount,
    priceMode,
    taxRate,
    netAmount,
    taxAmount,
    costNet,
    taxBurden,
    costAmount,
    grossProfit,
    grossMargin: netAmount ? round((grossProfit / netAmount) * 100, 1) : 0,
    taxProfit,
    taxProfitNet: round(taxProfit - taxBurden),
    // v1.8.7 成本口径与毛利分层
    costSource: costInfo.costSource,
    costDetail: costInfo.costDetail,
    goodsNet: costInfo.goodsNet,
    serviceNet: costInfo.serviceNet,
    orderId: payload.orderId || '',
    orderNo: payload.orderNo || '',
    linkedPurchaseId: payload.linkedPurchaseId || '',
    settlementId: '',
    total: amount,
    status: 'draft',
    remark: String(payload.remark || '').slice(0, 200),
    createdAt: nowIso(),
    approvedAt: '',
    receivedAmount: 0,
    invoicedAmount: 0,
  };
  state.sales.push(doc);
  if (payload.approve === true) applySale(doc);
  store.save();
  return enrichSale(doc);
}

function approveSale(id) {
  const state = S();
  const doc = state.sales.find((s) => s.id === id);
  if (!doc) throw new AppError('出货单不存在', 404);
  if (doc.status === 'approved') throw new AppError('该出货单已审核出库，请勿重复操作');
  if (doc.status === 'void') throw new AppError('该出货单已作废');
  applySale(doc);
  store.save();
  return enrichSale(doc);
}

/**
 * v1.8.11 反审核：已审核单据退回草稿，冲回库存流水与 SN，便于修改上游后再重新审核。
 * 有下游依赖（收付款/发票/下推出库等）时拒绝，需先处理下游。
 */
function unapproveDoc(kind, id) {
  const state = S();
  const isPurchase = kind === 'purchase';
  const list = isPurchase ? state.purchases : state.sales;
  const doc = list.find((d) => d.id === id);
  if (!doc) throw new AppError(isPurchase ? '进货单不存在' : '出货单不存在', 404);
  if (doc.status !== 'approved') throw new AppError('只有已审核单据可以反审核');
  const blocker = docFlowBlocker(kind, doc);
  if (blocker) throw new AppError(`该单据${blocker}，请先处理下游单据`);

  const snapshot = JSON.parse(JSON.stringify(state));
  try {
    // 冲回库存：按该单产生的流水原路回退，再删除流水
    for (const move of state.stockMoves.filter((m) => m.refId === doc.id)) {
      const item = state.items.find((i) => i.id === move.itemId);
      if (item) item.stock = round(Number(item.stock || 0) - Number(move.qty || 0), 3);
    }
    state.stockMoves = state.stockMoves.filter((m) => m.refId !== doc.id);
    if (isPurchase) reverseSerialsForPurchase(doc);
    else reverseSerialsForSale(doc);
    doc.status = 'draft';
    doc.approvedAt = '';
    if (!isPurchase) {
      const order = (state.orders || []).find((o) => o.convertedSaleId === doc.id);
      if (order) {
        order.status = 'open';
        order.convertedSaleId = '';
        order.convertedSaleNo = '';
        order.convertedAt = '';
      }
    }
    store.save();
    return isPurchase ? enrichPurchase(doc) : enrichSale(doc);
  } catch (err) {
    restoreSnapshot(state, snapshot);
    throw err;
  }
}

/**
 * v1.8.11 统一下游依赖检测：返回阻止原因（字符串），无下游返回 ''。
 * 供「修改保护」「删除保护」「上下游查询」共用，保证口径一致。
 */
function docFlowBlocker(kind, doc) {
  const state = S();
  const isPurchase = kind === 'purchase';
  const funds = isPurchase ? state.payments : state.receipts;
  const fundLabel = isPurchase ? '付款单' : '收款单';
  const fund = funds.find((f) => (f.allocations || []).some((a) => a.billId === doc.id));
  if (fund) return `已被${fundLabel} ${fund.no} 核销，请先删除该${fundLabel}或反审核上游单据`;
  const inv = state.invoices.find(
    (i) => (i.allocations || []).some((a) => a.billId === doc.id) || i.orderId === doc.id
  );
  if (inv) return `已关联发票 ${inv.no}，请先删除该发票`;
  if (isPurchase && serialState().some((s) => s.inDocId === doc.id && s.status === 'shipped')) {
    return '登记的 SN 已有出库记录，请先删除对应出库单';
  }
  if (isPurchase && doc.convertedSaleId) {
    const linked = state.sales.find((s) => s.id === doc.convertedSaleId);
    if (linked) return `已下推出库单 ${linked.no}，请先删除该出库单或反审核`;
  }
  // 由订货单转出的出库单：订货单作为上游时受保护
  if (!isPurchase) {
    const order = (state.orders || []).find((o) => o.convertedSaleId === doc.id);
    // 出库单自身可改的前提是没有收款/发票（上面已检查）
    void order;
  }
  return '';
}

function assertDocEditable(doc) {
  if (doc.status === 'void') throw new AppError('该单据已作废，不能修改');
  // 已审核单据有下游依赖时禁止直接修改（需先删除下游或反审核）
  const isPurchase = statePurchasesHas(doc);
  const blocker = docFlowBlocker(isPurchase ? 'purchase' : 'sale', doc);
  if (blocker) throw new AppError(`该单据${blocker}，不能直接修改`);
  const settled = Number(doc.paidAmount || doc.receivedAmount || 0);
  if (settled > 0.009 || Number(doc.invoicedAmount || 0) > 0.009) {
    throw new AppError('该单据已有收付款或开票记录，不能直接修改；请先处理关联记录');
  }
  const linked = S().invoices.some((inv) => (inv.allocations || []).some((a) => a.billId === doc.id));
  if (linked) throw new AppError('该单据已关联发票，不能直接修改；请先处理发票');
}

function statePurchasesHas(doc) {
  return S().purchases.some((p) => p.id === doc.id);
}

function purchaseFieldsFromPayload(payload = {}) {
  const state = S();
  const supplier = findPartner(payload.supplierId);
  if (!supplier) throw new AppError('请选择有效的供应商');
  const date = ensureDate(payload.date);
  const taxRate = Number.isFinite(Number(payload.taxRate)) && Number(payload.taxRate) >= 0
    ? Number(payload.taxRate)
    : Number(S().settings.taxRate) || 13;
  const priceMode = payload.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive';
  const lines = normalizeLines(payload.lines, 'purchase', taxRate, priceMode);
  const netAmount = round(lines.reduce((s, l) => s + l.netAmount, 0));
  const taxAmount = round(lines.reduce((s, l) => s + l.taxAmount, 0));
  const amount = round(lines.reduce((s, l) => s + l.amount, 0));
  const taxBurden = round(netAmount * (Number(S().settings.taxBurdenRate) || 1) / 100);
  return {
    date,
    supplierId: supplier.id,
    supplierName: supplier.name,
    warehouseId: payload.warehouseId || state.warehouses[0].id,
    lines,
    amount,
    priceMode,
    taxRate,
    netAmount,
    taxAmount,
    taxBurden,
    costAmount: round(netAmount + taxBurden),
    taxProfit: taxAmount,
    taxProfitNet: round(taxAmount - taxBurden),
    total: amount,
    remark: String(payload.remark || '').slice(0, 200),
  };
}

function saleFieldsFromPayload(payload = {}, options = {}) {
  const state = S();
  const customer = findPartner(payload.customerId);
  if (!customer || !hasRole(customer, 'customer')) throw new AppError('请选择有效的客户');
  const date = ensureDate(payload.date);
  const taxRate = Number.isFinite(Number(payload.taxRate)) && Number(payload.taxRate) >= 0
    ? Number(payload.taxRate)
    : Number(S().settings.taxRate) || 13;
  const priceMode = payload.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive';
  const lines = normalizeLines(payload.lines, 'sale', taxRate, priceMode, options);
  const recipientName = String(payload.recipientName || customer.contact || customer.name || '').trim();
  const recipientPhone = String(payload.recipientPhone || customer.phone || '—').trim();
  const recipientAddress = String(payload.recipientAddress || customer.address || '—').trim();

  const netAmount = round(lines.reduce((s, l) => s + l.netAmount, 0));
  const taxAmount = round(lines.reduce((s, l) => s + l.taxAmount, 0));
  const amount = round(lines.reduce((s, l) => s + l.amount, 0));
  const costRate = Number(S().settings.taxRate) || 13;
  const costInfo = calcSaleCostLines(lines, {
    linkedPurchaseId: payload.linkedPurchaseId,
    asOfDate: date,
  });
  const costNet = costInfo.costNet;
  const taxBurden = round(costNet * (Number(S().settings.taxBurdenRate) || 1) / 100);
  const costAmount = round(costNet + taxBurden);
  const grossProfit = round(netAmount - costAmount);
  const taxProfit = round(costNet * (costRate / 100));
  return {
    date,
    customerId: customer.id,
    customerName: customer.name,
    recipientName,
    recipientPhone,
    recipientAddress,
    warehouseId: payload.warehouseId || state.warehouses[0].id,
    lines,
    amount,
    priceMode,
    taxRate,
    netAmount,
    taxAmount,
    costNet,
    taxBurden,
    costAmount,
    grossProfit,
    grossMargin: netAmount ? round((grossProfit / netAmount) * 100, 1) : 0,
    taxProfit,
    taxProfitNet: round(taxProfit - taxBurden),
    costSource: costInfo.costSource,
    costDetail: costInfo.costDetail,
    goodsNet: costInfo.goodsNet,
    serviceNet: costInfo.serviceNet,
    linkedPurchaseId: payload.linkedPurchaseId || '',
    total: amount,
    remark: String(payload.remark || '').slice(0, 200),
  };
}

function updatePurchase(id, payload = {}) {
  const state = S();
  const doc = state.purchases.find((p) => p.id === id);
  if (!doc) throw new AppError('进货单不存在', 404);
  // v1.9.2：只改单价/税率/金额时不冲回库存、不受下游拦截（如防水罩改税率）
  if (isPriceOnlyChange(doc, payload)) return updateDocPricing('purchase', id, payload);
  assertDocEditable(doc);
  const fields = purchaseFieldsFromPayload(payload);
  if (doc.status === 'approved') {
    const oldQty = new Map();
    for (const line of doc.lines) oldQty.set(line.itemId, (oldQty.get(line.itemId) || 0) + line.qty);
    for (const [itemId, qty] of oldQty) {
      const item = findItem(itemId);
      if (item.manageStock === false) continue;
      if (item.stock + 1e-9 < qty) {
        throw new AppError(`「${item.name} ${item.spec || ''}」库存已被后续业务占用，不能减少这笔入库`);
      }
    }
    for (const line of doc.lines) {
      const item = findItem(line.itemId);
      if (item.manageStock === false) continue;
      item.stock = round(item.stock - line.qty, 3);
      addStockMove({ date: doc.date, item, qty: -line.qty, type: 'purchase', doc, note: '修改单据冲回' });
    }
  }
  const approvedAt = doc.approvedAt;
  if (doc.status === 'approved') reverseSerialsForPurchase(doc);
  Object.assign(doc, fields);
  if (doc.status === 'approved') {
    applyPurchase(doc);
    doc.approvedAt = approvedAt || doc.approvedAt;
  }
  store.save();
  return enrichPurchase(doc);
}

function updateSale(id, payload = {}) {
  const state = S();
  const doc = state.sales.find((s) => s.id === id);
  if (!doc) throw new AppError('出货单不存在', 404);
  // v1.9.2：只改单价/税率/金额时不冲回库存、不受下游拦截
  if (isPriceOnlyChange(doc, payload)) return updateDocPricing('sale', id, payload);
  assertDocEditable(doc);
  const fields = saleFieldsFromPayload({
    ...payload,
    linkedPurchaseId: payload.linkedPurchaseId != null ? payload.linkedPurchaseId : (doc.linkedPurchaseId || ''),
  }, { skipStockCheck: true });
  if (doc.status === 'approved') {
    const available = new Map();
    for (const line of doc.lines) {
      const item = findItem(line.itemId);
      if (item.manageStock === false) continue;
      available.set(item.id, (available.get(item.id) || 0) + item.stock + line.qty);
    }
    for (const line of fields.lines) {
      const item = findItem(line.itemId);
      if (item.manageStock === false) continue;
      if ((available.get(item.id) || 0) + 1e-9 < line.qty) {
        throw new AppError(`库存不足：「${item.name} ${item.spec || ''}」修改后需要 ${line.qty} ${item.unit}`);
      }
      available.set(item.id, (available.get(item.id) || 0) - line.qty);
    }
    for (const line of doc.lines) {
      const item = findItem(line.itemId);
      if (item.manageStock === false) continue;
      item.stock = round(item.stock + line.qty, 3);
      addStockMove({ date: doc.date, item, qty: line.qty, type: 'sale', doc, note: '修改单据冲回' });
    }
  }
  const approvedAt = doc.approvedAt;
  if (doc.status === 'approved') reverseSerialsForSale(doc);
  // 联动/结算字段不随普通编辑被覆盖
  const keep = {
    orderId: doc.orderId, orderNo: doc.orderNo,
    linkedPurchaseId: doc.linkedPurchaseId,
    sourcePurchaseId: doc.sourcePurchaseId, sourcePurchaseNo: doc.sourcePurchaseNo,
    settlementId: doc.settlementId,
  };
  Object.assign(doc, fields, keep);
  if (doc.status === 'approved') {
    applySale(doc);
    doc.approvedAt = approvedAt || doc.approvedAt;
  }
  store.save();
  return enrichSale(doc);
}

/**
 * v1.9.2 判断一次普通修改是否「仅改了单价/税率/金额」——
 * 行数、商品、数量、SN 与原单完全一致，且往来单位/日期/仓库/计价方式未变。
 * 这类修改不应触发库存冲回或下游拦截，交由 updateDocPricing 处理。
 */
function isPriceOnlyChange(doc, payload = {}) {
  const oldLines = Array.isArray(doc.lines) ? doc.lines : [];
  const incoming = Array.isArray(payload.lines) ? payload.lines : [];
  if (!oldLines.length || incoming.length !== oldLines.length) return false;
  for (let i = 0; i < oldLines.length; i += 1) {
    const o = oldLines[i];
    const r = incoming[i] || {};
    if (String(r.itemId || '') !== String(o.itemId || '')) return false;
    if (Math.abs((Number(r.qty) || 0) - (Number(o.qty) || 0)) > 1e-9) return false;
    // SN 明细必须一致（顺序与内容）
    const oldSn = Array.isArray(o.snList) ? o.snList.slice() : [];
    const newSn = Array.isArray(r.snList) ? r.snList.slice() : [];
    if (!!o.useSn !== (r.useSn === true || r.useSn === '1')) return false;
    if (oldSn.length !== newSn.length || oldSn.some((s, k) => String(s) !== String(newSn[k]))) return false;
  }
  // 结构性字段：任一变化都不算纯价格修改（避免丢失这些改动）
  const partnerKey = payload.supplierId != null || doc.supplierId != null ? 'supplierId' : 'customerId';
  if (payload[partnerKey] != null && String(payload[partnerKey]) !== String(doc[partnerKey] || '')) return false;
  const structKeys = ['date', 'warehouseId', 'priceMode', 'linkedPurchaseId', 'recipientName', 'recipientPhone', 'recipientAddress'];
  for (const k of structKeys) {
    if (payload[k] != null && String(payload[k]) !== String(doc[k] || '')) return false;
  }
  return true;
}

/**
 * v1.9.1 受限调价：单据已有下游依赖（收付款/开票/下推出库/SN 出库）时，
 * 仍允许调整单价、税率与金额；商品、数量、往来单位、日期、库存、SN 与下游单据一律不动。
 * 严格校验：行数一致、每行 itemId 与 qty 必须与原单相同，否则拒绝。
 */
function updateDocPricing(kind, id, payload = {}) {
  const state = S();
  const isPurchase = kind === 'purchase';
  const isOrder = kind === 'order';
  const list = isPurchase ? state.purchases : isOrder ? (state.orders || []) : state.sales;
  const doc = list.find((d) => d.id === id);
  if (!doc) throw new AppError(isPurchase ? '进货单不存在' : isOrder ? '订货单不存在' : '出货单不存在', 404);
  if (doc.status === 'void') throw new AppError('该单据已作废，不能调整价格');
  const oldLines = Array.isArray(doc.lines) ? doc.lines : [];
  const incoming = Array.isArray(payload.lines) ? payload.lines : [];
  if (incoming.length !== oldLines.length) throw new AppError('调整价格时不能增删商品行');
  for (let i = 0; i < oldLines.length; i += 1) {
    const o = oldLines[i];
    const r = incoming[i] || {};
    if (String(r.itemId || '') !== String(o.itemId || '')) {
      throw new AppError(`第 ${i + 1} 行「${o.name || '商品'}」已锁定，不能更换商品`);
    }
    if (Math.abs((Number(r.qty) || 0) - (Number(o.qty) || 0)) > 1e-9) {
      throw new AppError(`「${o.name || '商品'}」的数量已锁定，不能修改（改数量会影响库存与下游单据）`);
    }
  }
  const taxRate = Number.isFinite(Number(payload.taxRate)) && Number(payload.taxRate) >= 0
    ? Number(payload.taxRate) : (Number(doc.taxRate) || 13);
  const useMode = doc.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive';
  // 价格与税率取新值，商品/数量/SN 强制沿用原单，杜绝任何间接改动
  const merged = oldLines.map((line, i) => {
    const r = incoming[i] || {};
    const price = Number(r.price);
    if (!Number.isFinite(price) || price < 0) throw new AppError(`「${line.name || '商品'}」的单价不正确`);
    return {
      itemId: line.itemId,
      qty: line.qty,
      price,
      taxRate: r.taxRate != null ? r.taxRate : taxRate,
      useSn: line.useSn,
      snList: line.snList,
      remark: String(r.remark != null ? r.remark : line.remark || '').trim().slice(0, 120),
    };
  });
  const lines = normalizeLines(merged, isPurchase ? 'purchase' : 'sale', taxRate, useMode, { skipStockCheck: true });
  const netAmount = round(lines.reduce((s, l) => s + l.netAmount, 0));
  const taxAmount = round(lines.reduce((s, l) => s + l.taxAmount, 0));
  const amount = round(lines.reduce((s, l) => s + l.amount, 0));
  const patch = {
    lines, netAmount, taxAmount, amount, total: amount, taxRate, priceMode: useMode,
    remark: String(payload.remark != null ? payload.remark : doc.remark || '').slice(0, 200),
  };
  if (isPurchase) {
    const taxBurden = round(netAmount * (Number(state.settings.taxBurdenRate) || 1) / 100);
    Object.assign(patch, {
      taxBurden,
      costAmount: round(netAmount + taxBurden),
      taxProfit: taxAmount,
      taxProfitNet: round(taxAmount - taxBurden),
    });
  } else {
    const costInfo = calcSaleCostLines(lines, {
      linkedPurchaseId: doc.linkedPurchaseId || doc.sourcePurchaseId || '',
      asOfDate: doc.date,
    });
    const costNet = costInfo.costNet;
    const taxBurden = round(costNet * (Number(state.settings.taxBurdenRate) || 1) / 100);
    const costAmount = round(costNet + taxBurden);
    const grossProfit = round(netAmount - costAmount);
    const taxProfit = round(costNet * ((Number(state.settings.taxRate) || 13) / 100));
    Object.assign(patch, {
      costNet, taxBurden, costAmount, grossProfit,
      grossMargin: netAmount ? round((grossProfit / netAmount) * 100, 1) : 0,
      taxProfit, taxProfitNet: round(taxProfit - taxBurden),
      costSource: costInfo.costSource, costDetail: costInfo.costDetail,
      goodsNet: costInfo.goodsNet, serviceNet: costInfo.serviceNet,
    });
  }
  Object.assign(doc, patch);
  store.save();
  return isPurchase ? enrichPurchase(doc) : isOrder ? enrichOrder(doc) : enrichSale(doc);
}

function createOrder(payload = {}) {
  const state = S();
  const fields = saleFieldsFromPayload(payload, { skipStockCheck: true });
  state.meta.seq += 1;
  const order = {
    id: `dd_${state.meta.seq}`,
    no: store.nextNo('orders', 'DD', fields.date),
    ...fields,
    status: 'open',
    invoicedAmount: 0,
    linkedPurchaseId: fields.linkedPurchaseId || '',
    linkedPurchaseNo: payload.linkedPurchaseNo || '',
    convertedSaleId: '',
    convertedSaleNo: '',
    convertedAt: '',
    createdAt: nowIso(),
  };
  if (!Array.isArray(state.orders)) state.orders = [];
  state.orders.push(order);
  store.save();
  return enrichOrder(order);
}

function convertOrder(id) {
  const state = S();
  const order = (state.orders || []).find((x) => x.id === id);
  if (!order) throw new AppError('订货单不存在', 404);
  if (order.status === 'converted') throw new AppError('该订货单已生成出库单，请勿重复操作');
  const sale = createSale({
    customerId: order.customerId,
    date: order.date,
    warehouseId: order.warehouseId,
    lines: (order.lines || []).map((l) => ({ itemId: l.itemId, qty: l.qty, price: l.price, taxRate: l.taxRate })),
    priceMode: order.priceMode,
    taxRate: order.taxRate,
    recipientName: order.recipientName,
    recipientPhone: order.recipientPhone,
    recipientAddress: order.recipientAddress,
    orderId: order.id,
    orderNo: order.no,
    linkedPurchaseId: order.linkedPurchaseId || '',
    remark: `由订货单 ${order.no} 转入`,
    approve: false,
  });
  order.status = 'converted';
  order.convertedSaleId = sale.id;
  order.convertedSaleNo = sale.no;
  order.convertedAt = nowIso();
  store.save();
  return { order: enrichOrder(order), sale };
}

/**
 * 进货单下推出库单：把进货单的商品与数量生成一张出库单草稿，形成订单联动。
 * - 单价取商品销售价（无售价则回退进货单单价），数量与行数照搬
 * - 生成草稿、不自动审核，用户确认客户/价格后再审核出库
 * - 双向记录 convertedSaleId / sourcePurchaseId，防止重复下推
 */
function convertPurchaseToSale(id, payload = {}) {
  const state = S();
  const purchase = state.purchases.find((p) => p.id === id);
  if (!purchase) throw new AppError('进货单不存在', 404);
  if (purchase.convertedSaleId) {
    throw new AppError(`该进货单已下推出库单 ${purchase.convertedSaleNo || ''}，请勿重复操作`);
  }
  if (!Array.isArray(purchase.lines) || !purchase.lines.length) {
    throw new AppError('该进货单没有商品明细，不能下推');
  }
  // v2.3.10：下推出库必须先选客户；取消选择就不生成单据，避免出现缺必填的草稿。
  const customer = payload.customerId ? findPartner(payload.customerId) : null;
  if (!customer || !hasRole(customer, 'customer')) {
    throw new AppError('请选择有效的客户后再下推出库单');
  }

  const lines = purchase.lines.map((l) => {
    const item = findItem(l.itemId);
    const salePrice = item && Number(item.salePrice) > 0 ? Number(item.salePrice) : Number(l.price) || 0;
    return {
      itemId: l.itemId,
      qty: l.qty,
      price: salePrice,
      taxRate: l.taxRate,
      // 下推不带入库存序列号：出库时按实际发货重新选择或自动核销
    };
  });
  const saleRef = createSale({
    customerId: customer ? customer.id : '',
    date: payload.date || purchase.date,
    warehouseId: purchase.warehouseId,
    lines,
    priceMode: purchase.priceMode || 'taxInclusive',
    taxRate: purchase.taxRate,
    recipientName: payload.recipientName || (customer && (customer.contact || customer.name)) || '',
    recipientPhone: payload.recipientPhone || (customer && customer.phone) || '',
    recipientAddress: payload.recipientAddress || (customer && customer.address) || '',
    linkedPurchaseId: purchase.id,
    remark: String(payload.remark || `由进货单 ${purchase.no} 下推生成`).slice(0, 200),
    approve: false,
  });
  // createSale 返回的是 enrich 后的副本，联动字段必须写在 store 里的真实对象上，
  // 否则编辑/列表重新读取时来源信息会丢失（v1.8.5 修复）。
  const sale = state.sales.find((s) => s.id === saleRef.id);
  sale.sourcePurchaseId = purchase.id;
  sale.sourcePurchaseNo = purchase.no;
  purchase.convertedSaleId = sale.id;
  purchase.convertedSaleNo = sale.no;
  purchase.convertedAt = nowIso();
  store.save();
  return { purchase: enrichPurchase(purchase), sale: enrichSale(sale) };
}

/** 订货单下游直接关联的发票（转出的出库单通过 order.status 判断）。 */
function orderInvoices(orderId) {
  return (S().invoices || []).filter(
    (inv) => inv.orderId === orderId && inv.orderType === 'order'
  );
}

/** 没有下游连续单据（未转出库单、未开票）的订货单可直接删除。 */
function deleteOrder(id) {
  const state = S();
  const order = (state.orders || []).find((o) => o.id === id);
  if (!order) throw new AppError('订货单不存在', 404);
  if (order.status === 'converted' || order.convertedSaleId) {
    throw new AppError(`该订货单已生成出库单 ${order.convertedSaleNo || ''}，请先处理出库单`);
  }
  const linkedInvoice = (state.invoices || []).find(
    (inv) => inv.orderId === id && inv.orderType === 'order'
  );
  if (linkedInvoice) throw new AppError(`该订货单已关联发票 ${linkedInvoice.no || ''}，不能删除`);
  if (Number(order.invoicedAmount || 0) > 0) throw new AppError('该订货单已有开票记录，不能删除');
  const idx = state.orders.indexOf(order);
  state.orders.splice(idx, 1);
  store.save();
  return { ok: true };
}

function enrichOrder(order) {
  const linkedInvoices = orderInvoices(order.id);
  const canDelete = order.status !== 'converted' && !order.convertedSaleId &&
    linkedInvoices.length === 0 && Number(order.invoicedAmount || 0) <= 0;
  let deleteReason = '';
  if (!canDelete) {
    if (order.status === 'converted' || order.convertedSaleId) deleteReason = '已生成出库单';
    else if (linkedInvoices.length) deleteReason = '已关联发票';
    else if (Number(order.invoicedAmount || 0) > 0) deleteReason = '已有开票记录';
  }
  return {
    ...order,
    statusText: order.status === 'converted' ? '已转出库单' : '待出库',
    customerName: order.customerName || (findPartner(order.customerId) || {}).name || '-',
    itemSummary: (order.lines || []).length ? `${order.lines[0].name}${order.lines.length > 1 ? ` 等 ${order.lines.length} 项` : ''}` : '-',
    lineCount: (order.lines || []).length,
    totalQty: round((order.lines || []).reduce((s, l) => s + l.qty, 0), 3),
    invoicedAmount: round(order.invoicedAmount || 0),
    invoiceOpenAmount: round(Math.max(0, Number(order.total || 0) - Number(order.invoicedAmount || 0))),
    linkedPurchaseId: order.linkedPurchaseId || '',
    linkedPurchaseNo: order.linkedPurchaseNo || (order.linkedPurchaseId
      ? ((S().purchases || []).find((p) => p.id === order.linkedPurchaseId) || {}).no || ''
      : ''),
    canDelete,
    deleteReason,
  };
}

function outstandingOf(doc) {
  return round(Math.max(0, Number(doc.total || 0) - Number(doc.receivedAmount || doc.paidAmount || 0)));
}

function createReceipt(payload = {}) {
  const state = S();
  const partner = findPartner(payload.partnerId);
  // v2.3.8: 与付款单保持一致，收款单只校验单位存在。
  if (!partner) throw new AppError('请选择有效的往来单位');
  const amount = round(Number(payload.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError('收款金额必须大于 0');
  const date = ensureDate(payload.date);
  const method = PAY_METHODS.includes(payload.method) ? payload.method : '银行转账';
  const fund = resolveFundAccount(payload);

  const selectedIds = Array.isArray(payload.billIds) ? [...new Set(payload.billIds.map(String))] : [];
  const allBills = state.sales.filter(
    (s) =>
      s.status === 'approved' &&
      round(s.total - (s.receivedAmount || 0)) > 0.009
  );
  let bills;
  if (selectedIds.length) {
    const byId = new Map(allBills.map((s) => [s.id, s]));
    bills = selectedIds.map((id) => byId.get(id));
    if (bills.some((b) => !b)) throw new AppError('所选单据不存在或已结清，请刷新后重试');
    if (bills.some((b) => b.customerId !== partner.id)) {
      throw new AppError('所选单据必须属于同一客户');
    }
    bills.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  } else {
    bills = allBills
      .filter((s) => s.customerId === partner.id)
      .sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  }

  let remaining = amount;
  const allocations = [];
  for (const bill of bills) {
    if (remaining <= 0.009) break;
    const open = round(bill.total - (bill.receivedAmount || 0));
    const alloc = round(Math.min(open, remaining));
    if (alloc <= 0) continue;
    bill.receivedAmount = round((bill.receivedAmount || 0) + alloc);
    allocations.push({ billId: bill.id, billNo: bill.no, amount: alloc });
    remaining = round(remaining - alloc);
  }

  state.meta.seq += 1;
  const doc = {
    id: `sk_${state.meta.seq}`,
    no: store.nextNo('receipts', 'SK', date),
    date,
    partnerId: partner.id,
    partnerName: partner.name,
    amount,
    method,
    account: fund.label,
    accountId: fund.id,
    allocations,
    allocated: round(amount - remaining),
    unallocated: round(remaining),
    remark: String(payload.remark || '销售货款').slice(0, 200),
    createdAt: nowIso(),
  };
  state.receipts.push(doc);
  store.save();
  return enrichReceipt(doc);
}

function createPayment(payload = {}) {
  const state = S();
  const partner = findPartner(payload.partnerId);
  // v2.3.8: 付款单按实际业务单位保存，档案角色未及时勾选不应阻断；核销仍按 partner.id 严格匹配。
  if (!partner) throw new AppError('请选择有效的往来单位');
  const amount = round(Number(payload.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError('付款金额必须大于 0');
  const date = ensureDate(payload.date);
  const method = PAY_METHODS.includes(payload.method) ? payload.method : '银行转账';
  const fund = resolveFundAccount(payload);

  const selectedIds = Array.isArray(payload.billIds) ? [...new Set(payload.billIds.map(String))] : [];
  const allBills = state.purchases.filter(
    (p) =>
      p.supplierId === partner.id &&
      p.status === 'approved' &&
      round(p.total - (p.paidAmount || 0)) > 0.009
  );
  let bills;
  if (selectedIds.length) {
    const byId = new Map(allBills.map((p) => [p.id, p]));
    bills = selectedIds.map((id) => byId.get(id));
    if (bills.some((b) => !b)) throw new AppError('所选单据不存在或已结清，请刷新后重试');
    if (bills.some((b) => b.supplierId !== partner.id)) {
      throw new AppError('所选单据必须属于同一供应商');
    }
    bills.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  } else {
    bills = allBills.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  }

  let remaining = amount;
  const allocations = [];
  for (const bill of bills) {
    if (remaining <= 0.009) break;
    const open = round(bill.total - (bill.paidAmount || 0));
    const alloc = round(Math.min(open, remaining));
    if (alloc <= 0) continue;
    bill.paidAmount = round((bill.paidAmount || 0) + alloc);
    allocations.push({ billId: bill.id, billNo: bill.no, amount: alloc });
    remaining = round(remaining - alloc);
  }

  state.meta.seq += 1;
  const doc = {
    id: `fk_${state.meta.seq}`,
    no: store.nextNo('payments', 'FK', date),
    date,
    partnerId: partner.id,
    partnerName: partner.name,
    amount,
    method,
    account: fund.label,
    accountId: fund.id,
    allocations,
    allocated: round(amount - remaining),
    unallocated: round(remaining),
    remark: String(payload.remark || '采购货款').slice(0, 200),
    createdAt: nowIso(),
  };
  state.payments.push(doc);
  store.save();
  return enrichPayment(doc);
}

// ===== v2.4.0 update endpoints =====
/**
 * v2.4.0 修改订货单：不扣库存，保留状态/开票/下推信息，仅重算字段。
 * 已转出库单或已有开票记录的订货单不允许整单修改（避免上游额度不一致）。
 */
function updateOrder(id, payload = {}) {
  const state = S();
  const order = (state.orders || []).find((o) => o.id === id);
  if (!order) throw new AppError('订货单不存在', 404);
  if (order.status === 'converted' || order.convertedSaleId) throw new AppError('该订货单已生成出库单，不能修改');
  if (Number(order.invoicedAmount || 0) > 0) throw new AppError('该订货单已有开票记录，请先处理发票后再修改');
  const fields = saleFieldsFromPayload({
    ...payload,
    linkedPurchaseId: payload.linkedPurchaseId != null ? payload.linkedPurchaseId : (order.linkedPurchaseId || ''),
  }, { skipStockCheck: true });
  order.date = fields.date;
  order.customerId = fields.customerId;
  order.customerName = fields.customerName;
  order.lines = fields.lines;
  order.itemSummary = fields.itemSummary;
  order.lineCount = fields.lineCount;
  order.totalQty = fields.totalQty;
  order.total = fields.total;
  order.warehouseId = fields.warehouseId;
  order.taxRate = fields.taxRate;
  order.priceMode = fields.priceMode;
  order.remark = fields.remark;
  order.recipientName = fields.recipientName;
  order.recipientPhone = fields.recipientPhone;
  order.recipientAddress = fields.recipientAddress;
  order.linkedPurchaseId = fields.linkedPurchaseId || '';
  order.linkedPurchaseNo = payload.linkedPurchaseNo != null ? payload.linkedPurchaseNo : (order.linkedPurchaseNo || '');
  store.save();
  return enrichOrder(order);
}

/** v2.4.0 资金单（收/付款）通用修改：先冲回原核销，再按新核销重算，保证上下游金额一致 */
function updateFundDoc(kind, id, payload = {}) {
  const state = S();
  const isReceipt = kind === 'receipt';
  const list = isReceipt ? state.receipts : state.payments;
  const doc = list.find((d) => d.id === id);
  if (!doc) throw new AppError('单据不存在', 404);
  const partner = findPartner(payload.partnerId);
  if (!partner) throw new AppError('请选择有效的往来单位');
  const amount = round(Number(payload.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError('金额必须大于 0');
  const date = ensureDate(payload.date);
  const method = PAY_METHODS.includes(payload.method) ? payload.method : '银行转账';
  const fund = resolveFundAccount(payload);

  const snapshot = JSON.parse(JSON.stringify(state));
  try {
    const bills = isReceipt ? state.sales : state.purchases;
    const field = isReceipt ? 'receivedAmount' : 'paidAmount';
    // 1) 冲回该单据原有核销
    for (const alloc of doc.allocations || []) {
      const bill = bills.find((d) => d.id === alloc.billId);
      if (bill) bill[field] = round(Math.max(0, Number(bill[field] || 0) - Number(alloc.amount || 0)));
    }
    // 2) 重新计算核销（与 createReceipt/createPayment 同口径）
    const selectedIds = Array.isArray(payload.billIds) ? [...new Set(payload.billIds.map(String))] : [];
    const allBills = bills.filter((b) => {
      const ownerId = isReceipt ? b.customerId : b.supplierId;
      return ownerId === partner.id && b.status === 'approved' && round(Number(b.total || 0) - Number(b[field] || 0)) > 0.009;
    });
    const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.no || '').localeCompare(String(b.no || ''));
    let candidates;
    if (selectedIds.length) {
      const byId = new Map(allBills.map((b) => [b.id, b]));
      candidates = selectedIds.map((bid) => byId.get(bid));
      if (candidates.some((b) => !b)) throw new AppError('所选单据不存在或已结清，请刷新后重试');
      candidates.sort(byDate);
    } else {
      candidates = allBills.sort(byDate);
    }
    let remaining = amount;
    const allocations = [];
    for (const bill of candidates) {
      if (remaining <= 0.009) break;
      const open = round(Number(bill.total || 0) - Number(bill[field] || 0));
      const alloc = round(Math.min(open, remaining));
      if (alloc <= 0) continue;
      bill[field] = round(Number(bill[field] || 0) + alloc);
      allocations.push({ billId: bill.id, billNo: bill.no, amount: alloc });
      remaining = round(remaining - alloc);
    }
    // 3) 更新单据（保留单号 / id / 创建时间）
    doc.date = date;
    doc.partnerId = partner.id;
    doc.partnerName = partner.name;
    doc.amount = amount;
    doc.method = method;
    doc.account = fund.label;
    doc.accountId = fund.id;
    doc.allocations = allocations;
    doc.allocated = round(amount - remaining);
    doc.unallocated = round(remaining);
    doc.remark = String(payload.remark || (isReceipt ? '销售货款' : '采购货款')).slice(0, 200);
    store.save();
    return isReceipt ? enrichReceipt(doc) : enrichPayment(doc);
  } catch (err) {
    restoreSnapshot(state, snapshot);
    throw err;
  }
}

function updateReceipt(id, payload = {}) { return updateFundDoc('receipt', id, payload); }
function updatePayment(id, payload = {}) { return updateFundDoc('payment', id, payload); }

function createInvoice(payload = {}) {
  const state = S();
  const type = payload.type === 'purchase' ? 'purchase' : 'sales';
  const isSales = type === 'sales';
  const partner = findPartner(payload.partnerId);
  // v2.3.8: 开票表单已允许选择任意往来单位，后端同样不再按档案角色拦截。
  if (!partner) throw new AppError('请选择往来单位');
  const date = ensureDate(payload.date);
  const taxRate = payload.taxRate == null || payload.taxRate === '' ? 13 : Number(payload.taxRate);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new AppError('税率必须在 0~100 之间');

  let order = null;
  let linkDoc = null;
  const linkMode = payload.linkMode === 'order' || payload.orderId
    ? 'order'
    : (payload.linkMode === 'none' ? 'none' : 'auto');
  if (linkMode === 'order') {
    if (!payload.orderId) throw new AppError('选择关联订单后，必须选择一张订单');
    const ref = String(payload.orderId);
    if (ref.startsWith('sale:') || ref.startsWith('purchase:')) {
      const [kind, id] = ref.split(':');
      const list = kind === 'sale' ? state.sales : state.purchases;
      const key = kind === 'sale' ? 'customerId' : 'supplierId';
      linkDoc = list.find((d) => d.id === id && d[key] === partner.id);
      if (!linkDoc) throw new AppError('关联单据不存在或不属于该往来单位');
      if (!invoiceableDoc(linkDoc)) throw new AppError(`单据 ${linkDoc.no} 为未税单据，不进入发票管理`);
      if (linkDoc.status !== 'approved') throw new AppError('只能关联已审核的出库单/进货单');
    } else if (isSales) {
      const orderRef = ref.startsWith('order:') ? ref.slice(6) : ref;
      order = (state.orders || []).find(
        (o) => o.id === orderRef && o.customerId === partner.id
      );
      if (!order) throw new AppError('关联订货单不存在或不属于该客户');
    } else {
      linkDoc = (state.purchases || []).find(
        (p) => p.id === payload.orderId && p.supplierId === partner.id
      );
      if (!linkDoc) throw new AppError('关联进货单不存在或不属于该供应商');
    }
  }

  const docs = isSales ? state.sales : state.purchases;
  const partnerKey = isSales ? 'customerId' : 'supplierId';
  let pool = docs
    .filter(
      (d) =>
        d[partnerKey] === partner.id &&
        d.status === 'approved' &&
        invoiceableDoc(d) &&
        round(d.total - (d.invoicedAmount || 0)) > 0.009
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));

  if (linkDoc) pool = pool.filter((d) => d.id === linkDoc.id);

  if (Array.isArray(payload.billIds) && payload.billIds.length) {
    const wanted = new Set(payload.billIds);
    const untaxed = docs.find(
      (d) => wanted.has(d.id) && d[partnerKey] === partner.id && !invoiceableDoc(d)
    );
    if (untaxed) throw new AppError(`单据 ${untaxed.no} 为未税单据，不进入发票管理`);
    pool = pool.filter((d) => wanted.has(d.id));
  }
  const explicitAmount = payload.amount != null && payload.amount !== '';
  const docLinked = Array.isArray(payload.billIds) && payload.billIds.length > 0;
  const orderOnlySales = isSales && linkMode === 'order' && !linkDoc;
  const standalone = (linkMode === 'none' && !docLinked) || (linkMode === 'auto' && !docLinked && explicitAmount);
  if (orderOnlySales && order.status === 'cancelled') throw new AppError('该订货单已取消，不能开票');
  if (orderOnlySales && order.status === 'converted' && !order.invoicedAmount) throw new AppError('该订货单已生成出库单，请直接对出库单开票');
  if (!standalone && !orderOnlySales && !pool.length) throw new AppError('所选往来单位没有可开票的已审核单据');
  if (standalone && !explicitAmount) throw new AppError('不关联订单时，请填写开票金额');

  const orderOpen = linkDoc
    ? round(Math.max(0, Number(linkDoc.total || 0) - Number(linkDoc.invoicedAmount || 0)))
    : (orderOnlySales ? round(Math.max(0, Number(order.total || 0) - Number(order.invoicedAmount || 0))) : 0);
  if ((orderOnlySales || linkDoc) && orderOpen <= 0.009) throw new AppError('该单据已全部开票');
  const openTotal = standalone || orderOnlySales
    ? 0
    : round(pool.reduce((s, d) => s + Math.max(0, d.total - (d.invoicedAmount || 0)), 0));
  const cap = (orderOnlySales || linkDoc) ? orderOpen : (standalone ? Infinity : openTotal);
  let amount = payload.amount == null || payload.amount === ''
    ? (standalone ? 0 : cap)
    : round(Number(payload.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError('开票金额必须大于 0');
  if (amount > cap + 0.01) {
    throw new AppError(orderOnlySales
      ? `开票金额不能超过订单待开票金额 ¥${orderOpen.toFixed(2)}`
      : `开票金额不能超过待开票金额 ¥${openTotal.toFixed(2)}`);
  }

  let remaining = amount;
  const allocations = [];
  if (!standalone && !orderOnlySales) {
    for (const bill of pool) {
      if (remaining <= 0.009) break;
      const open = round(bill.total - (bill.invoicedAmount || 0));
      const alloc = round(Math.min(open, remaining));
      if (alloc <= 0) continue;
      bill.invoicedAmount = round((bill.invoicedAmount || 0) + alloc);
      allocations.push({ billId: bill.id, billNo: bill.no, amount: alloc });
      remaining = round(remaining - alloc);
    }
  }

  let directTax = payload.taxMode === 'amount' || (payload.taxMode !== 'rate' && payload.taxAmount != null && payload.taxAmount !== '');
  let taxAmount;
  if (directTax) {
    taxAmount = round(Number(payload.taxAmount));
    if (!Number.isFinite(taxAmount) || taxAmount < 0 || taxAmount >= amount) {
      throw new AppError('直接录入的税额必须大于等于 0 且小于价税合计');
    }
  } else {
    taxAmount = round(amount - amount / (1 + taxRate / 100));
  }
  const netAmount = round(amount - taxAmount);
  const effectiveRate = netAmount > 0 ? round((taxAmount / netAmount) * 100, 2) : 0;

  state.meta.seq += 1;
  let invoiceNo = String(33000000 + state.invoices.length + 1);
  if (payload.invoiceNo != null && String(payload.invoiceNo).trim()) {
    const want = String(payload.invoiceNo).trim();
    if (state.invoices.some((i) => i.invoiceNo === want)) throw new AppError('发票号码已存在，请更换');
    invoiceNo = want;
  }
  const doc = {
    id: `fp_${state.meta.seq}`,
    no: store.nextNo('invoices', isSales ? 'FPX' : 'FPJ', date),
    invoiceNo,
    type,
    date,
    partnerId: partner.id,
    partnerName: partner.name,
    billIds: allocations.map((a) => a.billId),
    allocations,
    orderId: linkDoc ? linkDoc.id : (order ? order.id : null),
    orderNo: linkDoc ? linkDoc.no : (order ? order.no : ''),
    orderType: linkDoc ? (isSales ? 'sale' : 'purchase') : (order ? 'order' : 'purchase'),
    linkMode: order || linkDoc ? 'order' : 'none',
    amount,
    netAmount,
    taxMode: directTax ? 'amount' : 'rate',
    taxRate: directTax ? effectiveRate : taxRate,
    taxAmount,
    status: 'issued',
    remark: String(payload.remark || '').slice(0, 200),
    createdAt: nowIso(),
  };
  state.invoices.push(doc);
  if (orderOnlySales) order.invoicedAmount = round((order.invoicedAmount || 0) + amount);
  store.save();
  return enrichInvoice(doc);
}

function updateInvoice(id, payload = {}) {
  const state = S();
  const old = state.invoices.find((i) => i.id === id);
  if (!old) throw new AppError('发票不存在', 404);
  const snapshot = JSON.parse(JSON.stringify(state));
  try {
    for (const alloc of old.allocations || []) {
      const bill = [...state.sales, ...state.purchases].find((d) => d.id === alloc.billId);
      if (bill) bill.invoicedAmount = round(Math.max(0, Number(bill.invoicedAmount || 0) - Number(alloc.amount || 0)));
    }
    if (old.type === 'sales' && old.orderId && !(old.allocations || []).length) {
      const order = (state.orders || []).find((o) => o.id === old.orderId);
      if (order) order.invoicedAmount = round(Math.max(0, Number(order.invoicedAmount || 0) - Number(old.amount || 0)));
    }
    state.invoices = state.invoices.filter((i) => i.id !== id);
    const fresh = createInvoice({
      ...payload,
      type: old.type,
      partnerId: payload.partnerId || old.partnerId,
      date: payload.date || old.date,
      invoiceNo: old.invoiceNo,
    });
    Object.assign(fresh, {
      id: old.id,
      no: old.no,
      invoiceNo: old.invoiceNo,
      createdAt: old.createdAt,
      status: old.status || 'issued',
    });
    const wantNo = payload.invoiceNo != null && String(payload.invoiceNo).trim() ? String(payload.invoiceNo).trim() : old.invoiceNo;
    if (wantNo !== old.invoiceNo && state.invoices.some((i) => i.invoiceNo === wantNo && i.id !== old.id)) {
      throw new AppError('发票号码已存在，请更换');
    }
    fresh.invoiceNo = wantNo;
    store.save();
    return enrichInvoice(fresh);
  } catch (err) {
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, snapshot);
    store.save();
    throw err;
  }
}

const TAX_RATES = [0, 6, 9, 13];
function normalizeTaxRate(value, fallback = 13) {
  const n = Number(value);
  return TAX_RATES.includes(n) ? n : fallback;
}

function createItem(payload = {}) {
  const state = S();
  const name = String(payload.name || '').trim();
  if (!name) throw new AppError('请填写商品名称');
  if (state.items.some((i) => i.name === name && i.spec === String(payload.spec || '').trim())) {
    throw new AppError('相同名称和规格的商品已存在');
  }
  const nums = state.items
    .map((i) => Number((i.code.match(/(\d+)$/) || [])[1] || 0))
    .filter((n) => Number.isFinite(n));
  const next = (nums.length ? Math.max(...nums) : 1000) + 1;
  state.meta.seq += 1;
  const aliasList = [name];
  const cnPrefix = (name.match(/^[\u4e00-\u9fa5]{2,}/) || [])[0];
  if (cnPrefix && cnPrefix !== name) aliasList.push(cnPrefix);
  if (payload.alias) aliasList.push(String(payload.alias).trim());
  const item = {
    id: `it_${state.meta.seq}`,
    code: String(payload.code || `SP-${next}`).trim(),
    name,
    spec: String(payload.spec || '').trim(),
    category: String(payload.category || '未分类').trim(),
    unit: String(payload.unit || '个').trim(),
    purchasePrice: Math.max(0, Number(payload.purchasePrice) || 0),
    salePrice: Math.max(0, Number(payload.salePrice) || 0),
    taxRate: normalizeTaxRate(payload.taxRate, normalizeTaxRate(state.settings.taxRate, 13)),
    manageStock: payload.manageStock !== false,
    safetyStock: Math.max(0, Number(payload.safetyStock) || 0),
    stock: 0,
    aliases: [...new Set(aliasList.filter(Boolean))],
    createdAt: today(),
    note: String(payload.note || '').slice(0, 200),
  };
  const opening = item.manageStock ? Number(payload.openingStock) || 0 : 0;
  state.items.push(item);
  if (opening > 0) {
    item.stock = round(opening, 3);
    addStockMove({
      date: today(),
      item,
      qty: opening,
      type: 'opening',
      doc: null,
      note: '新建商品期初库存',
    });
  }
  store.save();
  return enrichItem(item);
}

function updateItem(id, payload = {}) {
  const item = findItem(id);
  if (!item) throw new AppError('商品不存在', 404);
  const fields = ['name', 'spec', 'category', 'unit', 'code', 'note'];
  for (const f of fields) {
    if (payload[f] != null) item[f] = String(payload[f]).trim();
  }
  for (const f of ['purchasePrice', 'salePrice', 'safetyStock']) {
    if (payload[f] != null) item[f] = Math.max(0, Number(payload[f]) || 0);
  }
  if (payload.taxRate != null) item.taxRate = normalizeTaxRate(payload.taxRate, item.taxRate == null ? 13 : item.taxRate);
  if (payload.manageStock != null) {
    const next = payload.manageStock !== false;
    if (!next && Number(item.stock) !== 0) throw new AppError('该商品仍有库存，请先清零库存后再关闭库存管理');
    item.manageStock = next;
    if (!next) item.stock = 0;
  }
  if (!item.name) throw new AppError('商品名称不能为空');
  store.save();
  return enrichItem(item);
}

/** 标准化收件人多条目：去重、限长、字段清洗 */
function normalizeRecipients(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const r of list.slice(0, 30)) {
    if (!r || typeof r !== 'object') continue;
    const name = String(r.name || '').trim().slice(0, 40);
    const phone = String(r.phone || '').trim().slice(0, 30);
    const address = String(r.address || '').trim().slice(0, 500);
    const tag = String(r.tag || '').trim().slice(0, 20);
    if (!name && !phone && !address) continue;
    const key = `${name}|${phone}|${address}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: String(r.id || '').slice(0, 40), name, phone, address, tag });
  }
  return out;
}

function createPartner(payload = {}) {
  const state = S();
  const name = String(payload.name || '').trim();
  if (!name) throw new AppError('请填写往来单位名称');
  if (payload.requireBankInfo) {
    if (!String(payload.bank || '').trim()) throw new AppError('请填写开户行');
    if (!String(payload.bankAccount || '').trim()) throw new AppError('请填写银行账号');
  }
  const roles = normalizeRoles(payload);
  const existing = state.partners.find((p) => p.name === name);
  if (existing) {
    const current = rolesOf(existing);
    const merged = [...new Set([...current, ...roles])];
    if (merged.length === current.length) throw new AppError('该往来单位已存在');
    existing.roles = merged;
    existing.type = typeOfRoles(merged);
    existing.aliases = [...new Set([...(existing.aliases || []), name])];
    for (const f of ['contact', 'phone', 'address', 'taxNo', 'bank', 'bankAccount', 'note']) {
      if (!existing[f] && payload[f]) existing[f] = String(payload[f]).trim();
    }
    if (!existing.city && existing.address) existing.city = detectCity(existing.address);
    if (payload.recipients != null) existing.recipients = normalizeRecipients(payload.recipients);
    store.save();
    return enrichPartner(existing);
  }
  const type = typeOfRoles(roles);
  const prefix = type === 'customer' ? 'KH' : type === 'supplier' ? 'GYS' : 'DW';
  const nums = state.partners
    .filter((p) => p.code.startsWith(prefix))
    .map((p) => Number((p.code.match(/(\d+)$/) || [])[1] || 0));
  const next = (nums.length ? Math.max(...nums) : 0) + 1;
  state.meta.seq += 1;
  const address = String(payload.address || '').trim();
  const partner = {
    id: `pt_${state.meta.seq}`,
    code: `${prefix}-${String(next).padStart(3, '0')}`,
    name,
    type,
    roles,
    contact: String(payload.contact || '').trim(),
    phone: String(payload.phone || '').trim(),
    address,
    city: String(payload.city || '').trim() || detectCity(address),
    taxNo: String(payload.taxNo || '').trim(),
    bank: String(payload.bank || '').trim(),
    bankAccount: String(payload.bankAccount || '').trim(),
    creditLimit: Math.max(0, Number(payload.creditLimit) || 0),
    aliases: [name],
    note: String(payload.note || '').slice(0, 200),
    recipients: normalizeRecipients(payload.recipients).length
      ? normalizeRecipients(payload.recipients)
      : ((payload.contact || payload.phone || payload.address)
          ? [{ id: `rc_${Date.now()}`, name: String(payload.contact || '').trim(), phone: String(payload.phone || '').trim(), address, tag: '默认' }]
          : []),
    createdAt: today(),
  };
  state.partners.push(partner);
  store.save();
  return enrichPartner(partner);
}

/** 按名称定位客户并补齐开票 / 收件资料，供合同编辑一键回写 */
function syncPartnerInfo(payload = {}) {
  const state = S();
  const name = String(payload.name || '').trim();
  if (!name) throw new AppError('请填写客户名称');
  let partner = state.partners.find((p) => p.name === name || (p.aliases || []).includes(name));
  if (!partner && payload.createIfMissing !== false) {
    partner = createPartner({
      name,
      type: 'customer',
      roles: ['customer'],
      contact: payload.contact || '', phone: payload.phone || '', address: payload.address || '',
      taxNo: payload.taxNo || '', bank: payload.bank || '', bankAccount: payload.bankAccount || '',
      recipients: payload.recipients || [],
    });
    return enrichPartner(partner);
  }
  if (!partner) throw new AppError('未找到该客户，无法回写资料', 404);
  const fields = ['contact', 'phone', 'address', 'taxNo', 'bank', 'bankAccount'];
  for (const f of fields) {
    if (payload[f] != null && String(payload[f]).trim()) partner[f] = String(payload[f]).trim();
  }
  if (payload.recipients != null) partner.recipients = normalizeRecipients(payload.recipients);
  store.save();
  return enrichPartner(partner);
}

function updatePartner(id, payload = {}) {
  const partner = findPartner(id);
  if (!partner) throw new AppError('往来单位不存在', 404);
  if (payload.requireBankInfo) {
    const bank = payload.bank != null ? String(payload.bank).trim() : (partner.bank || '');
    const bankAccount = payload.bankAccount != null ? String(payload.bankAccount).trim() : (partner.bankAccount || '');
    if (!bank) throw new AppError('请填写开户行');
    if (!bankAccount) throw new AppError('请填写银行账号');
  }
  for (const f of ['name', 'contact', 'phone', 'address', 'taxNo', 'bank', 'bankAccount', 'note']) {
    if (payload[f] != null) partner[f] = String(payload[f]).trim();
  }
  if (payload.city != null) partner.city = String(payload.city).trim();
  if (!partner.city) partner.city = detectCity(partner.address);
  if (payload.creditLimit != null) partner.creditLimit = Math.max(0, Number(payload.creditLimit) || 0);
  if (payload.recipients != null) partner.recipients = normalizeRecipients(payload.recipients);
  if (!partner.name) throw new AppError('名称不能为空');
  if (payload.type != null || payload.roles != null) {
    const current = rolesOf(partner);
    const next = normalizeRoles(payload);
    const removed = current.filter((r) => !next.includes(r));
    if (removed.some((r) => roleHasData(partner, r))) {
      throw new AppError('该单位在对应角色下已有业务数据，不能移除该角色');
    }
    partner.roles = next;
    partner.type = typeOfRoles(next);
  }
  store.save();
  return enrichPartner(partner);
}

function deletePartner(id) {
  const state = S();
  const partner = findPartner(id);
  if (!partner) throw new AppError('往来单位不存在', 404);
  if (partnerHasData(partner)) throw new AppError('该往来单位已有业务数据，不能删除');
  state.partners.splice(state.partners.indexOf(partner), 1);
  store.save();
  return { ok: true, id };
}

function adjustStock(payload = {}) {
  const item = findItem(payload.itemId);
  if (!item) throw new AppError('商品不存在');
  if (item.manageStock === false) throw new AppError('该商品不管理库存，无需调整');
  const delta = Number(payload.delta);
  if (!Number.isFinite(delta) || delta === 0) throw new AppError('调整数量不能为 0');
  if (item.stock + delta < -1e-9) throw new AppError(`调整后库存不能为负数（当前 ${item.stock} ${item.unit}）`);
  const unitCost = Number(payload.unitCost);
  if (!Number.isFinite(unitCost) || unitCost < 0) throw new AppError('请填写调整单价成本（不小于 0）');
  const oldStock = item.stock;
  item.stock = round(item.stock + delta, 3);
  // 入库（正调整）按移动平均更新商品成本；出库（负调整）按当前成本计减，不反推单价
  if (delta > 0 && unitCost > 0) {
    const prevCost = Number(item.cost || item.purchasePrice || 0);
    const newCost = (prevCost * oldStock + unitCost * delta) / (oldStock + delta);
    item.cost = round(newCost, 4);
  }
  addStockMove({
    date: ensureDate(payload.date),
    item,
    qty: delta,
    type: 'adjust',
    doc: null,
    unitCost: round(unitCost, 4),
    note: String(payload.reason || '库存调整').slice(0, 200),
  });
  store.save();
  return enrichItem(item);
}

/**
 * 出入库单删除前的下游依赖检查。返回理由表示禁止删除，空串表示可删。
 * 规则：先删下游（发票 → 收款/付款单），再删出入库单；已出库 SN 的进货单也需先删出库单。
 */
function docDeleteBlocker(kind, doc) {
  return docFlowBlocker(kind, doc);
}

/** 修改保护：返回阻止原因；删除与修改共用同一套下游依赖判断。 */
function docEditBlocker(kind, doc) {
  return docFlowBlocker(kind, doc);
}

function restoreSnapshot(state, snapshot) {
  for (const key of Object.keys(state)) delete state[key];
  Object.assign(state, snapshot);
  store.save();
}

/** 删除进货单/出货单：草稿直接删；已审核则冲回库存、SN 与订单关联，有下游单据时拒绝。 */
function deleteDoc(kind, id) {
  const state = S();
  const isPurchase = kind === 'purchase';
  const list = isPurchase ? state.purchases : state.sales;
  const doc = list.find((d) => d.id === id);
  if (!doc) throw new AppError(isPurchase ? '进货单不存在' : '出货单不存在', 404);
  if (doc.status !== 'draft' && doc.status !== 'approved') {
    throw new AppError(`单据状态为${STATUS_TEXT[doc.status] || doc.status}，不能删除`);
  }
  const blocker = docDeleteBlocker(kind, doc);
  if (blocker) throw new AppError(`该单据${blocker}，不能删除`);
  const snapshot = JSON.parse(JSON.stringify(state));
  try {
    if (doc.status === 'approved') {
      if (isPurchase) reverseSerialsForPurchase(doc);
      else reverseSerialsForSale(doc);
      // 按该单产生的库存流水原路冲回，再删流水，保证库存数量不变
      for (const move of state.stockMoves.filter((m) => m.refId === doc.id)) {
        const item = state.items.find((i) => i.id === move.itemId);
        if (item) item.stock = round(Number(item.stock || 0) - Number(move.qty || 0), 3);
      }
      state.stockMoves = state.stockMoves.filter((m) => m.refId !== doc.id);
      // 由订货单转出的出库单被删除后，还原订货单状态，便于重新转出
      if (!isPurchase) {
        const order = (state.orders || []).find((o) => o.convertedSaleId === doc.id);
        if (order) {
          order.status = 'open';
          order.convertedSaleId = '';
          order.convertedSaleNo = '';
          order.convertedAt = '';
        }
      }
    }
    // 由进货单下推的出库单被删除后（草稿或已审核），还原进货单下推标记，便于重新下推
    if (!isPurchase) {
      const purchase = (state.purchases || []).find((p) => p.convertedSaleId === doc.id);
      if (purchase) {
        purchase.convertedSaleId = '';
        purchase.convertedSaleNo = '';
        purchase.convertedAt = '';
      }
    }
    list.splice(list.indexOf(doc), 1);
    store.save();
    return { ok: true, id, no: doc.no };
  } catch (err) {
    restoreSnapshot(state, snapshot);
    throw err;
  }
}

/** 兼容旧调用：草稿删除仍可用 voidDraft。 */
function voidDraft(kind, id) {
  return deleteDoc(kind, id);
}

/** 删除收款单/付款单：冲回对应出货单/进货单的已收/已付金额。 */
function deleteFundDoc(kind, id) {
  const state = S();
  const isReceipt = kind === 'receipt';
  const list = isReceipt ? state.receipts : state.payments;
  const doc = list.find((d) => d.id === id);
  if (!doc) throw new AppError('单据不存在', 404);
  const snapshot = JSON.parse(JSON.stringify(state));
  try {
    const bills = isReceipt ? state.sales : state.purchases;
    const field = isReceipt ? 'receivedAmount' : 'paidAmount';
    for (const alloc of doc.allocations || []) {
      const bill = bills.find((d) => d.id === alloc.billId);
      if (bill) {
        bill[field] = round(Math.max(0, Number(bill[field] || 0) - Number(alloc.amount || 0)));
      }
    }
    list.splice(list.indexOf(doc), 1);
    store.save();
    return { ok: true, id, no: doc.no };
  } catch (err) {
    restoreSnapshot(state, snapshot);
    throw err;
  }
}

function deleteReceipt(id) {
  return deleteFundDoc('receipt', id);
}

/**
 * v2.3.10：把付款单里的可用预付余额抵扣到同供应商的已审核进货单上。
 * - 支持部分抵扣，剩余部分继续保留为预付余额；
 * - 核销明细写入 doc.allocations，付款单详情与上下游追溯自动可见；
 * - 进货单 paidAmount 同步增加，后续未结金额与自动核销保持一致。
 */
function allocatePayment(id, payload = {}) {
  const state = S();
  const doc = state.payments.find((d) => d.id === id);
  if (!doc) throw new AppError('付款单不存在', 404);
  const available = round(Number(doc.unallocated || 0));
  if (available <= 0.009) throw new AppError('该付款单没有可用预付余额');
  const raw = Array.isArray(payload.allocations) ? payload.allocations : [];
  const merged = new Map();
  for (const x of raw) {
    const billId = String(x && x.billId || '');
    const amount = round(Number(x && x.amount));
    if (!billId || !Number.isFinite(amount) || amount <= 0) continue;
    merged.set(billId, round((merged.get(billId) || 0) + amount));
  }
  if (!merged.size) throw new AppError('请填写要抵扣的金额');
  const snapshot = JSON.parse(JSON.stringify(state));
  try {
    let remaining = available;
    for (const [billId, amount] of merged) {
      const bill = state.purchases.find((p) => p.id === billId);
      if (!bill || bill.supplierId !== doc.partnerId) throw new AppError('所选单据不属于该供应商');
      if (bill.status !== 'approved') throw new AppError('只能抵扣已审核的进货单');
      const open = round(Number(bill.total || 0) - Number(bill.paidAmount || 0));
      if (open <= 0.009) throw new AppError(`进货单 ${bill.no} 已结清`);
      if (amount > open + 0.009) throw new AppError(`抵扣金额超过 ${bill.no} 的未结金额`);
      if (amount > remaining + 0.009) throw new AppError('抵扣金额超过可用预付余额');
      bill.paidAmount = round(Number(bill.paidAmount || 0) + amount);
      const existing = (doc.allocations || []).find((a) => a.billId === bill.id);
      if (existing) existing.amount = round(Number(existing.amount || 0) + amount);
      else {
        doc.allocations = doc.allocations || [];
        doc.allocations.push({ billId: bill.id, billNo: bill.no, amount });
      }
      remaining = round(remaining - amount);
    }
    doc.allocated = round(Number(doc.amount || 0) - remaining);
    doc.unallocated = remaining;
    store.save();
    return enrichPayment(doc);
  } catch (err) {
    restoreSnapshot(state, snapshot);
    throw err;
  }
}

function deletePayment(id) {
  return deleteFundDoc('payment', id);
}

/** 删除发票：冲回关联单据/订货单的已开票金额，让它们可以重新开票。 */
function deleteInvoice(id) {
  const state = S();
  const invoice = state.invoices.find((i) => i.id === id);
  if (!invoice) throw new AppError('发票不存在', 404);
  const snapshot = JSON.parse(JSON.stringify(state));
  try {
    for (const alloc of invoice.allocations || []) {
      const bill = [...state.sales, ...state.purchases].find((d) => d.id === alloc.billId);
      if (bill) {
        bill.invoicedAmount = round(Math.max(0, Number(bill.invoicedAmount || 0) - Number(alloc.amount || 0)));
      }
    }
    if (invoice.type === 'sales' && invoice.orderId && !(invoice.allocations || []).length) {
      const order = (state.orders || []).find((o) => o.id === invoice.orderId);
      if (order) {
        order.invoicedAmount = round(Math.max(0, Number(order.invoicedAmount || 0) - Number(invoice.amount || 0)));
      }
    }
    state.invoices = state.invoices.filter((i) => i.id !== id);
    store.save();
    return { ok: true, id, no: invoice.no };
  } catch (err) {
    restoreSnapshot(state, snapshot);
    throw err;
  }
}

/* ---------------------------- 发票批量识别 ---------------------------- */

/**
 * 批量识别 PDF 电子发票：只做解析与匹配，不写库。
 * @param {Array<{name:string,data:string}>} files base64 文件
 */
function recognizeInvoices(files = []) {
  const state = S();
  const companyName = String(state.settings.companyName || '');
  const list = Array.isArray(files) ? files.slice(0, 50) : [];
  return list.map((file) => {
    const fileName = String((file && file.name) || '发票.pdf');
    const raw = String((file && file.data) || '');
    const result = {
      file: fileName,
      ok: false,
      error: '',
      type: 'purchase',
      role: 'supplier',
      partnerName: '',
      partnerTaxNo: '',
      match: null,
      candidates: [],
      duplicate: '',
    };
    try {
      const base64 = raw.replace(/^data:[^,]*,/, '');
      const buf = Buffer.from(base64, 'base64');
      if (!buf.length) throw new AppError('文件内容为空');
      if (!/\.pdf$/i.test(fileName)) throw new AppError('目前仅支持 PDF 电子发票，图片请先转成 PDF');
      const lines = invoiceOCR.extractLines(buf);
      if (!lines.length) throw new AppError('未提取到文字，可能是扫描件或加密 PDF');
      const fields = invoiceOCR.parseInvoiceFields(lines);
      if (!fields.invoiceNo && !fields.total) throw new AppError('未识别到发票号码与金额，请手动录入');
      const type = invoiceOCR.guessType(fields, companyName);
      const role = type === 'sales' ? 'customer' : 'supplier';
      const partnerName = type === 'sales' ? fields.buyerName : fields.sellerName;
      const partnerTaxNo = type === 'sales' ? fields.buyerTaxNo : fields.sellerTaxNo;
      const match = invoiceOCR.matchPartner(state.partners, { name: partnerName, taxNo: partnerTaxNo, role });
      const dup = state.invoices.find((i) => i.invoiceNo && i.invoiceNo === fields.invoiceNo);
      result.ok = true;
      const { lines: _omit, ...rest } = fields;
      result.fields = rest;
      result.type = type;
      result.role = role;
      result.partnerName = partnerName;
      result.partnerTaxNo = partnerTaxNo;
      result.match = match.partner
        ? { id: match.partner.id, name: match.partner.name, score: match.score, method: match.method }
        : null;
      result.candidates = match.candidates;
      result.duplicate = dup ? dup.no : '';
    } catch (err) {
      result.error = err.message || '识别失败';
    }
    return result;
  });
}

/**
 * 批量导入已识别的发票。未指定往来单位时按名称/税号复用，找不到则新建。
 */
function importInvoices(items = []) {
  const state = S();
  const created = [];
  const failed = [];
  const rows = Array.isArray(items) ? items.slice(0, 100) : [];
  for (const it of rows) {
    const name = String((it && it.partnerName) || '').trim();
    const invoiceNo = String((it && it.invoiceNo) || '').trim();
    try {
      const type = it.type === 'sales' ? 'sales' : 'purchase';
      const role = type === 'sales' ? 'customer' : 'supplier';
      let partnerId = String(it.partnerId || '').trim();
      if (partnerId) {
        const p = state.partners.find((x) => x.id === partnerId);
        if (!p) throw new AppError('所选往来单位不存在');
        if (!rolesOf(p).includes(role)) {
          throw new AppError(`「${p.name}」不是${role === 'customer' ? '客户' : '供应商'}`);
        }
      } else {
        const taxNo = String(it.partnerTaxNo || '').trim();
        const key = invoiceOCR.normalizeName(name);
        const existing = state.partners.find(
          (p) =>
            (taxNo && String(p.taxNo || '').trim() === taxNo) ||
            (key && invoiceOCR.normalizeName(p.name) === key)
        );
        if (existing) {
          if (!rolesOf(existing).includes(role)) {
            const roles = [...new Set([...rolesOf(existing), role])];
            existing.roles = roles;
            existing.type = roles.length > 1 ? 'both' : role;
          }
          if (taxNo && !existing.taxNo) existing.taxNo = taxNo;
          partnerId = existing.id;
        } else {
          if (!name) throw new AppError('缺少往来单位名称');
          const p = createPartner({ name, taxNo, roles: [role] });
          partnerId = p.id;
        }
      }
      const inv = createInvoice({
        type,
        partnerId,
        date: it.date,
        invoiceNo,
        amount: it.amount,
        taxMode: 'amount',
        taxAmount: it.taxAmount,
        linkMode: 'none',
        remark: String(it.remark || '批量识别导入').slice(0, 200),
      });
      created.push({ id: inv.id, no: inv.no, invoiceNo: inv.invoiceNo, partnerName: inv.partnerName, amount: inv.amount });
    } catch (err) {
      failed.push({ invoiceNo, partnerName: name, error: err.message || '导入失败' });
    }
  }
  return { created, failed };
}

/* ---------------------------- 数据加工 ---------------------------- */

function invoiceNosFor(billId, ctx) {
  if (ctx && ctx.invoiceNosByBill) return ctx.invoiceNosByBill.get(billId) || [];
  return S()
    .invoices.filter((inv) => inv.status === 'issued' && (inv.billIds || []).includes(billId))
    .map((inv) => inv.no);
}

/**
 * bootstrap 批量加工的共享索引：
 * 一次性建好「单据→发票号」「单位→应收/应付/是否有业务」映射，
 * 避免每张单据、每个往来单位都全表扫描（O(n²) → O(n)）。
 */
function buildEnrichCtx() {
  const state = S();
  const invoiceNosByBill = new Map();
  for (const inv of state.invoices) {
    if (inv.status !== 'issued') continue;
    for (const billId of inv.billIds || []) {
      let arr = invoiceNosByBill.get(billId);
      if (!arr) invoiceNosByBill.set(billId, (arr = []));
      arr.push(inv.no);
    }
  }
  const receivableBy = new Map();
  const payableBy = new Map();
  const usedPartnerIds = new Set();
  for (const s of state.sales) {
    if (s.customerId) {
      usedPartnerIds.add(s.customerId);
      if (s.status === 'approved') {
        receivableBy.set(
          s.customerId,
          (receivableBy.get(s.customerId) || 0) + Math.max(0, s.total - (s.receivedAmount || 0))
        );
      }
    }
  }
  for (const p of state.purchases) {
    if (p.supplierId) {
      usedPartnerIds.add(p.supplierId);
      if (p.status === 'approved') {
        payableBy.set(
          p.supplierId,
          (payableBy.get(p.supplierId) || 0) + Math.max(0, p.total - (p.paidAmount || 0))
        );
      }
    }
  }
  for (const r of state.receipts) if (r.partnerId) usedPartnerIds.add(r.partnerId);
  for (const p of state.payments) if (p.partnerId) usedPartnerIds.add(p.partnerId);
  for (const i of state.invoices) if (i.partnerId) usedPartnerIds.add(i.partnerId);
  for (const m of state.stockMoves) if (m.partnerId) usedPartnerIds.add(m.partnerId);
  return { invoiceNosByBill, receivableBy, payableBy, usedPartnerIds };
}

function enrichItem(item) {
  const managed = item.manageStock !== false;
  const stock = managed ? Number(item.stock || 0) : 0;
  const warning = managed && stock <= Number(item.safetyStock || 0);
  return {
    ...item,
    manageStock: managed,
    taxRate: normalizeTaxRate(item.taxRate, 13),
    stock,
    stockValue: managed ? round(stock * Number(item.purchasePrice || 0)) : 0,
    grossMargin: item.salePrice
      ? round(((item.salePrice - item.purchasePrice) / item.salePrice) * 100, 1)
      : 0,
    warning,
    stockStatus: !managed ? '不管理库存' : stock <= 0 ? '缺货' : warning ? '预警' : '正常',
  };
}

function enrichPurchase(doc, ctx) {
  const paid = round(doc.paidAmount || 0);
  const rate = Number(doc.taxRate) || 13;
  const legacy = doc.netAmount == null;
  const netAmount = legacy ? round(Number(doc.total || 0) / (1 + rate / 100)) : round(doc.netAmount);
  const taxAmount = legacy ? round(Number(doc.total || 0) - netAmount) : round(doc.taxAmount || 0);
  const taxBurden = legacy
    ? round(netAmount * (Number(S().settings.taxBurdenRate) || 1) / 100)
    : round(doc.taxBurden || 0);
  const costAmount = legacy ? round(netAmount + taxBurden) : round(doc.costAmount || netAmount + taxBurden);
  const taxProfit = legacy ? taxAmount : round(doc.taxProfit || taxAmount);
  const inv = invoiceStateOf(doc);
  const deleteReason = docDeleteBlocker('purchase', doc);
  return {
    ...doc,
    priceMode: doc.priceMode || 'taxInclusive',
    priceModeText: doc.priceMode === 'taxExclusive' ? '不含税价' : '含税价',
    netAmount,
    taxAmount,
    taxBurden,
    costAmount,
    taxProfit,
    taxProfitNet: round(taxProfit - taxBurden),
    canDelete: !deleteReason,
    deleteReason,
    canEdit: !docEditBlocker('purchase', doc),
    editBlocker: docEditBlocker('purchase', doc),
    canUnapprove: doc.status === 'approved' && !deleteReason,
    invoiceable: inv.invoiceable,
    invoiceStatus: inv.status,
    invoiceStatusText: inv.text,
    invoiceTone: inv.tone,
    invoiceOpenAmount: inv.open,
    supplierName: doc.supplierName || (findPartner(doc.supplierId) || {}).name || '-',
    warehouseName: (S().warehouses.find((w) => w.id === doc.warehouseId) || {}).name || '主仓',
    itemSummary: doc.lines.length ? `${doc.lines[0].name}${doc.lines.length > 1 ? ` 等 ${doc.lines.length} 项` : ''}` : '-',
    lineCount: doc.lines.length,
    totalQty: round(doc.lines.reduce((s, l) => s + l.qty, 0), 3),
    paidAmount: paid,
    outstanding: round(Math.max(0, doc.total - paid)),
    statusText: STATUS_TEXT[doc.status] || doc.status,
    invoiceNos: invoiceNosFor(doc.id, ctx),
    invoicedAmount: round(doc.invoicedAmount || 0),
    convertedSaleId: doc.convertedSaleId || '',
    convertedSaleNo: doc.convertedSaleNo || '',
    canConvert: !doc.convertedSaleId,
  };
}

function enrichSale(doc, ctx) {
  const received = round(doc.receivedAmount || 0);
  const rate = Number(doc.taxRate) || 13;
  const costRate = Number(S().settings.taxRate) || 13;
  const legacy = doc.netAmount == null;
  const netAmount = legacy ? round(Number(doc.total || 0) / (1 + rate / 100)) : round(doc.netAmount);
  const taxAmount = legacy ? round(Number(doc.total || 0) - netAmount) : round(doc.taxAmount || 0);
  // v1.8.16：除完全老格式单据外，半迁移单据（有 netAmount 但成本字段缺失/为 0 且无成本明细）也按新口径重算，
  // 修复历史单据毛利虚高；已有成本明细的新单据沿用建单时保存的口径（避免历史成本随进价变动）。
  // v2.3.31：关联进货单下推但成本仍为 0 的历史单（毛利虚高 100%）也按新口径重算。
  const linkedButZero = !!(doc.linkedPurchaseId || doc.sourcePurchaseId) && !Number(doc.costNet);
  // v2.4.1：关联了进货单、但成本明细里还有服务类挂起(service)的历史单，按新口径重算——
  // 若该进货单里已有服务类进价，服务成本应直接结算，不再挂起等月底服务费结算。
  const linkedServicePending = !!(doc.linkedPurchaseId || doc.sourcePurchaseId)
    && Array.isArray(doc.costDetail) && doc.costDetail.some((d) => d && d.source === 'service');
  const needRecalc = legacy || (!Array.isArray(doc.costDetail) && !Number(doc.costNet)) || linkedButZero || linkedServicePending;
  const recalc = needRecalc ? calcSaleCostLines(doc.lines, {
    linkedPurchaseId: doc.linkedPurchaseId || doc.sourcePurchaseId || '',
    asOfDate: doc.date,
  }) : null;
  const costNet = needRecalc ? recalc.costNet : round(doc.costNet || 0);
  const taxBurden = needRecalc
    ? round(costNet * (Number(S().settings.taxBurdenRate) || 1) / 100)
    : round(doc.taxBurden || 0);
  const costAmount = needRecalc ? round(costNet + taxBurden) : round(doc.costAmount || costNet + taxBurden);
  const grossProfit = needRecalc ? round(netAmount - costAmount) : round(doc.grossProfit || 0);
  const taxProfit = needRecalc ? round(costNet * (costRate / 100)) : round(doc.taxProfit || 0);
  const inv = invoiceStateOf(doc);
  const deleteReason = docDeleteBlocker('sale', doc);
  return {
    ...doc,
    priceMode: doc.priceMode || 'taxInclusive',
    priceModeText: doc.priceMode === 'taxExclusive' ? '不含税价' : '含税价',
    netAmount,
    taxAmount,
    costNet,
    taxBurden,
    costAmount,
    grossProfit,
    grossMargin: netAmount ? round((grossProfit / netAmount) * 100, 1) : 0,
    taxProfit,
    taxProfitNet: round(taxProfit - taxBurden),
    canDelete: !deleteReason,
    deleteReason,
    canEdit: !docEditBlocker('sale', doc),
    editBlocker: docEditBlocker('sale', doc),
    canUnapprove: doc.status === 'approved' && !deleteReason,
    invoiceable: inv.invoiceable,
    invoiceStatus: inv.status,
    invoiceStatusText: inv.text,
    invoiceTone: inv.tone,
    invoiceOpenAmount: inv.open,
    customerName: doc.customerName || (findPartner(doc.customerId) || {}).name || '-',
    warehouseName: (S().warehouses.find((w) => w.id === doc.warehouseId) || {}).name || '主仓',
    itemSummary: doc.lines.length ? `${doc.lines[0].name}${doc.lines.length > 1 ? ` 等 ${doc.lines.length} 项` : ''}` : '-',
    lineCount: doc.lines.length,
    totalQty: round(doc.lines.reduce((s, l) => s + l.qty, 0), 3),
    receivedAmount: received,
    outstanding: round(Math.max(0, doc.total - received)),
    statusText: STATUS_TEXT[doc.status] || doc.status,
    invoiceNos: invoiceNosFor(doc.id, ctx),
    invoicedAmount: round(doc.invoicedAmount || 0),
    sourcePurchaseId: doc.sourcePurchaseId || '',
    sourcePurchaseNo: doc.sourcePurchaseNo || '',
    // v1.8.16 成本口径与毛利分层（重算时同步刷新）
    costSource: needRecalc ? recalc.costSource : (doc.costSource || 'reference'),
    costSourceText: COST_SOURCE_TEXT[needRecalc ? recalc.costSource : (doc.costSource || 'reference')] || '参考进价',
    costDetail: needRecalc ? recalc.costDetail : (doc.costDetail || []),
    goodsNet: round(needRecalc ? recalc.goodsNet : (doc.goodsNet != null ? doc.goodsNet : netAmount)),
    serviceNet: round(needRecalc ? recalc.serviceNet : (doc.serviceNet != null ? doc.serviceNet : 0)),
    orderId: doc.orderId || '',
    orderNo: doc.orderNo || '',
    linkedPurchaseId: doc.linkedPurchaseId || '',
    settlementId: doc.settlementId || '',
  };
}

function enrichReceipt(doc) {
  return {
    ...doc,
    canDelete: true,
    billNos: (doc.allocations || []).map((a) => a.billNo).join('、'),
    billCount: (doc.allocations || []).length,
  };
}

function enrichPayment(doc) {
  return {
    ...doc,
    canDelete: true,
    billNos: (doc.allocations || []).map((a) => a.billNo).join('、'),
    billCount: (doc.allocations || []).length,
  };
}

function enrichInvoice(doc) {
  const taxAmount = Number(doc.taxAmount) || 0;
  const netAmount = doc.netAmount != null ? Number(doc.netAmount) : Math.max(0, (Number(doc.amount) || 0) - taxAmount);
  const isSales = doc.type === 'sales';
  return {
    ...doc,
    canDelete: true,
    netAmount: round(netAmount),
    outputTax: isSales ? round(taxAmount) : 0,
    inputTax: isSales ? 0 : round(taxAmount),
    taxBurden: isSales && netAmount > 0 ? round((taxAmount / netAmount) * 100) : null,
    typeText: isSales ? '销项发票' : '进项发票',
    billNos: (doc.allocations || []).map((a) => a.billNo).join('、'),
    billCount: (doc.allocations || []).length,
    orderNo: doc.orderNo || '',
    statusText: STATUS_TEXT[doc.status] || doc.status,
  };
}

function enrichPartner(p, ctx) {
  const state = S();
  const roles = rolesOf(p);
  const ar = ctx
    ? ctx.receivableBy.get(p.id) || 0
    : state.sales
        .filter((s) => s.customerId === p.id && s.status === 'approved')
        .reduce((sum, s) => sum + Math.max(0, s.total - (s.receivedAmount || 0)), 0);
  const ap = ctx
    ? ctx.payableBy.get(p.id) || 0
    : state.purchases
        .filter((s) => s.supplierId === p.id && s.status === 'approved')
        .reduce((sum, s) => sum + Math.max(0, s.total - (s.paidAmount || 0)), 0);
  const hasData = ctx ? ctx.usedPartnerIds.has(p.id) : partnerHasData(p);
  return {
    ...p,
    type: typeOfRoles(roles),
    roles,
    typeText: typeTextOfRoles(roles),
    receivable: round(ar),
    payable: round(ap),
    hasData,
    canDelete: !hasData,
  };
}

/* ---------------------------- 仪表盘指标 ---------------------------- */

function sum(list, fn) {
  return list.reduce((s, item) => s + (Number(fn(item)) || 0), 0);
}

function rangeOfMonth(date) {
  const start = new Date(date.getFullYear(), date.getMonth(), 1);
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  return { start: fmtDate(start), end: fmtDate(end) };
}

/** 指定月份的毛利（按已审核出货单实时计算，口径与仪表盘一致）
 *  monthKey 形如 2026-11；不传则取本月。返回收入、成本、毛利、毛利率与近 6 月趋势。 */
function monthProfit(monthKey) {
  const state = S();
  const now = new Date();
  const key = /^\d{4}-\d{2}$/.test(String(monthKey || ''))
    ? String(monthKey)
    : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [y, m] = key.split('-').map(Number);
  const rateOf = (doc) => Number(doc.taxRate) || Number(state.settings.taxRate) || 13;
  const netOf = (doc) =>
    doc.netAmount != null ? round(doc.netAmount) : round(Number(doc.total || 0) / (1 + rateOf(doc) / 100));
  const costOf = (doc) => (doc.costAmount != null ? round(doc.costAmount) : round(doc.costNet || 0));
  const range = (yy, mm) => ({
    start: `${yy}-${String(mm).padStart(2, '0')}-01`,
    end: mm === 12 ? `${yy + 1}-01-01` : `${yy}-${String(mm + 1).padStart(2, '0')}-01`,
  });

  const calc = (yy, mm) => {
    const { start, end } = range(yy, mm);
    const docs = (state.sales || []).filter((s) => s.date >= start && s.date < end);
    const approved = docs.filter((s) => s.status === 'approved');
    const pending = docs.filter((s) => s.status !== 'approved' && s.status !== 'void');
    const netSales = sum(approved, netOf);
    const cost = sum(approved, costOf);
    const serviceFee = sum(approved, (s) => Number(s.serviceNet || 0));
    const income = round(netSales + serviceFee);
    const grossProfit = round(income - cost);
    return {
      month: `${yy}-${String(mm).padStart(2, '0')}`,
      salesCount: approved.length,
      pendingCount: pending.length,
      netSales: round(netSales),
      serviceFee: round(serviceFee),
      income,
      cost: round(cost),
      grossProfit,
      margin: income > 0 ? round((grossProfit / income) * 100, 1) : 0,
    };
  };

  const cur = calc(y, m);
  const trend = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(y, m - 1 - i, 1);
    trend.push(calc(d.getFullYear(), d.getMonth() + 1));
  }
  return { ...cur, trend };
}

/** 指定年份的毛利汇总 */
function yearProfit(year) {
  const now = new Date();
  const y = Number(year) || now.getFullYear();
  const rows = [];
  for (let m = 1; m <= 12; m += 1) {
    const r = monthProfit(`${y}-${String(m).padStart(2, '0')}`);
    if (r.salesCount || r.pendingCount || r.income || r.cost) rows.push(r);
  }
  const income = round(rows.reduce((s, r) => s + r.income, 0));
  const cost = round(rows.reduce((s, r) => s + r.cost, 0));
  const grossProfit = round(income - cost);
  return {
    year: y,
    months: rows.length,
    salesCount: rows.reduce((s, r) => s + r.salesCount, 0),
    netSales: round(rows.reduce((s, r) => s + r.netSales, 0)),
    serviceFee: round(rows.reduce((s, r) => s + r.serviceFee, 0)),
    income,
    cost,
    grossProfit,
    margin: income > 0 ? round((grossProfit / income) * 100, 1) : 0,
    trend: rows.map((r) => ({ month: r.month, netSales: r.netSales, grossProfit: r.grossProfit, margin: r.margin })),
  };
}

function computeMetrics() {
  const state = S();
  const t = today();
  const now = new Date(`${t}T00:00:00`);
  const thisStart = monthStart(now);
  const prevDate = shiftMonth(now, -1);
  const prevStart = fmtDate(prevDate);
  const prevEnd = fmtDate(new Date(now.getFullYear(), now.getMonth(), 0));
  const nextStart = fmtDate(new Date(now.getFullYear(), now.getMonth() + 1, 1));

  const sales = state.sales.filter((s) => s.status === 'approved');
  const purchases = state.purchases.filter((p) => p.status === 'approved');

  const monthSales = sum(sales.filter((s) => s.date >= thisStart && s.date < nextStart), (s) => s.total);
  const prevSales = sum(sales.filter((s) => s.date >= prevStart && s.date <= prevEnd), (s) => s.total);
  const monthPurchase = sum(
    purchases.filter((p) => p.date >= thisStart && p.date < nextStart),
    (p) => p.total
  );
  const prevPurchase = sum(
    purchases.filter((p) => p.date >= prevStart && p.date <= prevEnd),
    (p) => p.total
  );
  const todaySales = sum(sales.filter((s) => s.date === t), (s) => s.total);
  const todayOrders = sales.filter((s) => s.date === t).length;

  const receivable = sum(sales, (s) => Math.max(0, s.total - (s.receivedAmount || 0)));
  const payable = sum(purchases, (p) => Math.max(0, p.total - (p.paidAmount || 0)));
  const overdue = sum(
    sales.filter(
      (s) => s.total - (s.receivedAmount || 0) > 0.009 && daysBetween(s.date) > 30
    ),
    (s) => Math.max(0, s.total - (s.receivedAmount || 0))
  );
  const stockValue = sum(state.items.filter((i) => i.manageStock !== false), (i) => i.stock * i.purchasePrice);
  const lowStock = state.items.filter((i) => i.manageStock !== false && i.stock <= i.safetyStock);
  const drafts =
    state.sales.filter((s) => s.status === 'draft').length +
    state.purchases.filter((p) => p.status === 'draft').length;
  const monthReceipts = sum(state.receipts.filter((r) => r.date >= thisStart), (r) => r.amount);
  const monthPayments = sum(state.payments.filter((p) => p.date >= thisStart), (p) => p.amount);
  const monthInvoices = sum(
    state.invoices.filter((i) => i.status === 'issued' && i.date >= thisStart),
    (i) => i.amount
  );
  const monthTax = sum(
    state.invoices.filter((i) => i.status === 'issued' && i.date >= thisStart),
    (i) => i.taxAmount
  );
  const taxRateOf = (doc) => Number(doc.taxRate) || Number(state.settings.taxRate) || 13;
  const netOf = (doc) => {
    if (doc.netAmount != null) return round(doc.netAmount);
    const rate = taxRateOf(doc);
    return round(Number(doc.total || 0) / (1 + rate / 100));
  };
  const taxOf = (doc) => {
    if (doc.taxAmount != null) return round(doc.taxAmount);
    return round(Number(doc.total || 0) - netOf(doc));
  };
  // 商品按 id 建一次索引，避免成本重算时每行明细线性查找
  const itemById = new Map(state.items.map((i) => [i.id, i]));
  const costOf = (doc) => {
    if (doc.costAmount != null) return round(doc.costAmount);
    const costRate = Number(state.settings.taxRate) || 13;
    const costNet = round(doc.lines.reduce((s, l) => {
      const item = itemById.get(l.itemId);
      return s + (l.qty * (item ? item.purchasePrice : 0)) / (1 + costRate / 100);
    }, 0));
    return round(costNet + costNet * (Number(state.settings.taxBurdenRate) || 1) / 100);
  };
  const monthSalesDocs = sales.filter((s) => s.date >= thisStart && s.date < nextStart);
  const monthPurchaseDocs = purchases.filter((p) => p.date >= thisStart && p.date < nextStart);
  const monthNetSales = sum(monthSalesDocs, netOf);
  const monthNetPurchase = sum(monthPurchaseDocs, netOf);

  // v1.8.12 税差口径：只统计「已实际开具/收到的发票」，未开票的单据一律不计入。
  // 销项税 = 已开发票（type=sales）的税额；进项税 = 已收发票（type=purchase）的税额，
  // 其中服务费普票（关联了 noTaxDeduct 进货单的发票）不参与进项抵扣。
  // 发票税额统一用 enrichInvoice 产出的 outputTax / inputTax，兼容旧数据回退到 taxAmount。
  const noDeductBillIds = new Set(
    (state.purchases || []).filter((p) => p.noTaxDeduct === true).map((p) => p.id)
  );
  const issuedInvoices = (state.invoices || []).filter((i) => i.status === 'issued');
  const invOutputTax = (i) => (i.outputTax != null ? round(i.outputTax) : round(i.taxAmount || 0));
  const invInputTax = (i) => (i.inputTax != null ? round(i.inputTax) : round(i.taxAmount || 0));
  const monthIssued = issuedInvoices.filter((i) => i.date >= thisStart && i.date < nextStart);
  const monthOutputTax = round(sum(monthIssued.filter((i) => i.type === 'sales'), invOutputTax));
  const monthInputTax = round(
    sum(
      monthIssued.filter(
        (i) => i.type === 'purchase' && !(i.billIds || []).some((id) => noDeductBillIds.has(id))
      ),
      invInputTax
    )
  );
  const monthTaxDiff = round(monthInputTax - monthOutputTax);
  // 累计口径（全部已开发票，不限本月），供前端展示，确保删除/修改发票后即时重算。
  const totalOutputTax = round(sum(issuedInvoices.filter((i) => i.type === 'sales'), invOutputTax));
  const totalInputTax = round(
    sum(
      issuedInvoices.filter(
        (i) => i.type === 'purchase' && !(i.billIds || []).some((id) => noDeductBillIds.has(id))
      ),
      invInputTax
    )
  );
  const totalTaxDiff = round(totalInputTax - totalOutputTax);

  // v1.8.7 毛利分层：商品毛利 / 技术服务毛利（待结算）/ 已结算服务费 / 综合毛利
  const goodsGrossProfit = sum(monthSalesDocs, (s) => {
    const goodsNet = s.goodsNet != null ? Number(s.goodsNet) : netOf(s);
    return round(goodsNet - costOf(s));
  });
  const serviceGrossProfit = sum(monthSalesDocs, (s) => round(Number(s.serviceNet || 0)));
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const settledServiceFee = round(sum(
    (state.serviceSettlements || []).filter((x) => String(x.month) === monthKey),
    (x) => Number(x.amount || 0)
  ));
  const grossProfit = round(goodsGrossProfit + serviceGrossProfit);
  const comprehensiveGrossProfit = round(goodsGrossProfit + serviceGrossProfit - settledServiceFee);

  const pct = (cur, prev) => (prev > 0 ? round(((cur - prev) / prev) * 100, 1) : null);
  const taxBurdenRate = Number(state.settings.taxBurdenRate) || 1;
  const salesInvoices = state.invoices.filter((i) => i.type === 'sales');
  const taxBurdenBase = round(sum(salesInvoices, (i) => (i.netAmount != null ? i.netAmount : Number(i.amount || 0) - Number(i.taxAmount || 0))));
  const taxBurdenAmount = round(taxBurdenBase * taxBurdenRate / 100);

  return {
    companyName: state.settings.companyName,
    today: t,
    monthLabel: `${now.getFullYear()}年${now.getMonth() + 1}月`,
    monthSales: round(monthSales),
    prevSales: round(prevSales),
    monthSalesPct: pct(monthSales, prevSales),
    monthPurchase: round(monthPurchase),
    prevPurchase: round(prevPurchase),
    monthPurchasePct: pct(monthPurchase, prevPurchase),
    todaySales: round(todaySales),
    todayOrders,
    receivable: round(receivable),
    payable: round(payable),
    overdueReceivable: round(overdue),
    stockValue: round(stockValue),
    lowStockCount: lowStock.length,
    draftCount: drafts,
    monthReceipts: round(monthReceipts),
    monthPayments: round(monthPayments),
    monthInvoices: round(monthInvoices),
    monthTax: round(monthTax),
    monthNetSales: round(monthNetSales),
    monthNetPurchase: round(monthNetPurchase),
    monthOutputTax: round(monthOutputTax),
    monthInputTax: round(monthInputTax),
    monthTaxDiff,
    totalOutputTax,
    totalInputTax,
    totalTaxDiff,
    grossProfit: round(grossProfit),
    grossMargin: monthNetSales ? round((grossProfit / monthNetSales) * 100, 1) : 0,
    goodsGrossProfit: round(goodsGrossProfit),
    serviceGrossProfit: round(serviceGrossProfit),
    settledServiceFee,
    comprehensiveGrossProfit,
    serviceMonth: monthKey,
    taxBurdenRate,
    taxBurdenBase,
    taxBurdenAmount,
    itemCount: state.items.length,
    customerCount: state.partners.filter((p) => hasRole(p, 'customer')).length,
    supplierCount: state.partners.filter((p) => hasRole(p, 'supplier')).length,
    totalStockQty: round(sum(state.items.filter((i) => i.manageStock !== false), (i) => i.stock), 3),
  };
}

function computeTrends() {
  const state = S();
  const now = new Date();
  const points = [];
  for (let offset = 5; offset >= 0; offset--) {
    const d = shiftMonth(now, -offset);
    const { start, end } = rangeOfMonth(d);
    const sales = sum(
      state.sales.filter((s) => s.status === 'approved' && s.date >= start && s.date <= end),
      (s) => s.total
    );
    const purchases = sum(
      state.purchases.filter((p) => p.status === 'approved' && p.date >= start && p.date <= end),
      (p) => p.total
    );
    const receipts = sum(state.receipts.filter((r) => r.date >= start && r.date <= end), (r) => r.amount);
    const payments = sum(state.payments.filter((p) => p.date >= start && p.date <= end), (p) => p.amount);
    points.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: `${d.getMonth() + 1}月`,
      sales: round(sales),
      purchases: round(purchases),
      receipts: round(receipts),
      payments: round(payments),
    });
  }
  return points;
}

function computeTopItems() {
  const state = S();
  const now = new Date();
  const { start } = rangeOfMonth(now);
  const map = new Map();
  for (const sale of state.sales) {
    if (sale.status !== 'approved' || sale.date < start) continue;
    for (const line of sale.lines) {
      const row = map.get(line.itemId) || {
        itemId: line.itemId,
        name: line.name,
        spec: line.spec,
        unit: line.unit,
        qty: 0,
        amount: 0,
      };
      row.qty = round(row.qty + line.qty, 3);
      row.amount = round(row.amount + line.amount);
      map.set(line.itemId, row);
    }
  }
  const rows = [...map.values()].sort((a, b) => b.amount - a.amount).slice(0, 6);
  const max = rows.length ? rows[0].amount : 1;
  return rows.map((r) => ({ ...r, percent: round((r.amount / max) * 100, 1) }));
}

function computeTopCustomers() {
  const state = S();
  const now = new Date();
  const { start } = rangeOfMonth(now);
  const map = new Map();
  for (const sale of state.sales) {
    if (sale.status !== 'approved' || sale.date < start) continue;
    const row = map.get(sale.customerId) || {
      partnerId: sale.customerId,
      name: sale.customerName,
      amount: 0,
      orders: 0,
    };
    row.amount = round(row.amount + sale.total);
    row.orders += 1;
    map.set(sale.customerId, row);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount).slice(0, 5);
}

function computeAging(kind = 'receivable') {
  const state = S();
  const isAr = kind === 'receivable';
  const list = isAr
    ? state.sales.filter((s) => s.status === 'approved')
    : state.purchases.filter((p) => p.status === 'approved');
  const buckets = { current: 0, d30: 0, d60: 0, d90: 0, total: 0 };
  const byPartner = new Map();

  for (const doc of list) {
    const open = isAr
      ? Math.max(0, doc.total - (doc.receivedAmount || 0))
      : Math.max(0, doc.total - (doc.paidAmount || 0));
    if (open <= 0.009) continue;
    const days = Math.max(0, daysBetween(doc.date));
    let bucket = 'current';
    if (days > 90) bucket = 'd90';
    else if (days > 60) bucket = 'd60';
    else if (days > 30) bucket = 'd30';
    buckets[bucket] = round(buckets[bucket] + open);
    buckets.total = round(buckets.total + open);

    const pid = isAr ? doc.customerId : doc.supplierId;
    const pname = isAr ? doc.customerName : doc.supplierName;
    const row =
      byPartner.get(pid) ||
      { partnerId: pid, name: pname, current: 0, d30: 0, d60: 0, d90: 0, total: 0, bills: 0 };
    row[bucket] = round(row[bucket] + open);
    row.total = round(row.total + open);
    row.bills += 1;
    byPartner.set(pid, row);
  }
  return {
    buckets,
    partners: [...byPartner.values()].sort((a, b) => b.total - a.total),
  };
}

function computeRecentDocs(limit = 8) {
  const state = S();
  const rows = [
    ...state.sales.map((s) => ({
      id: s.id,
      type: 'sale',
      typeText: '出货单',
      no: s.no,
      date: s.date,
      partner: s.customerName,
      amount: s.total,
      status: s.status,
      statusText: STATUS_TEXT[s.status] || s.status,
      createdAt: s.createdAt,
    })),
    ...state.purchases.map((p) => ({
      id: p.id,
      type: 'purchase',
      typeText: '进货单',
      no: p.no,
      date: p.date,
      partner: p.supplierName,
      amount: p.total,
      status: p.status,
      statusText: STATUS_TEXT[p.status] || p.status,
      createdAt: p.createdAt,
    })),
  ];
  return rows
    .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`))
    .slice(0, limit);
}

function computeTodos() {
  const state = S();
  const drafts = [
    ...state.sales
      .filter((s) => s.status === 'draft')
      .map((s) => ({
        id: s.id,
        kind: 'sale',
        no: s.no,
        date: s.date,
        title: `${s.customerName} 的出货单待审核`,
        amount: s.total,
      })),
    ...state.purchases
      .filter((p) => p.status === 'draft')
      .map((p) => ({
        id: p.id,
        kind: 'purchase',
        no: p.no,
        date: p.date,
        title: `${p.supplierName} 的进货单待审核`,
        amount: p.total,
      })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const overdue = state.sales
    .filter(
      (s) =>
        s.status === 'approved' &&
        s.total - (s.receivedAmount || 0) > 0.009 &&
        daysBetween(s.date) > 30
    )
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 4)
    .map((s) => ({
      id: s.id,
      kind: 'overdue',
      no: s.no,
      date: s.date,
      title: `${s.customerName} 应收逾期 ${daysBetween(s.date)} 天`,
      amount: round(s.total - (s.receivedAmount || 0)),
    }));

  const invoiceTodos = state.sales
    .filter(
      (s) =>
        s.status === 'approved' &&
        Number(s.taxRate === undefined ? 13 : s.taxRate) > 0 &&
        round(s.total - (s.invoicedAmount || 0)) > 0.009
    )
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 3)
    .map((s) => ({
      id: s.id,
      kind: 'invoice',
      no: s.no,
      date: s.date,
      title: `${s.customerName} 的出货单待开票`,
      amount: round(s.total - (s.invoicedAmount || 0)),
    }));

  const settleTodos = state.sales
    .filter(
      (s) =>
        s.status === 'approved' &&
        round(s.total - (s.receivedAmount || 0)) > 0.009 &&
        daysBetween(s.date) <= 30
    )
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 3)
    .map((s) => ({
      id: s.id,
      kind: 'settle',
      no: s.no,
      date: s.date,
      title: `${s.customerName} 的出货单待收款`,
      amount: round(s.total - (s.receivedAmount || 0)),
    }));

  return [...drafts, ...overdue, ...settleTodos, ...invoiceTodos].slice(0, 10);
}

function computeLowStock() {
  return S()
    .items.filter((i) => i.manageStock !== false && i.stock <= i.safetyStock)
    .sort((a, b) => a.stock / Math.max(1, a.safetyStock) - b.stock / Math.max(1, b.safetyStock))
    .map((i) => ({
      id: i.id,
      name: i.name,
      spec: i.spec,
      unit: i.unit,
      stock: i.stock,
      safetyStock: i.safetyStock,
      ratio: Math.min(100, round((i.stock / Math.max(1, i.safetyStock)) * 100, 0)),
    }));
}

/* ------------------------------------------------------------
   资金账户 / 仓库主数据维护
   账户保存在 settings.fundAccounts，随账套一起导出、恢复与备份。
   ------------------------------------------------------------ */
const FUND_ACCOUNT_TYPES = ['银行', '支付宝', '微信', '现金', '其他'];

function fundAccountLabel(a) {
  const name = String((a && a.name) || '').trim();
  const no = String((a && a.accountNo) || '').trim();
  return no ? `${name} · ${no}` : name;
}

function fundAccountsRaw() {
  const list = S().settings.fundAccounts;
  return Array.isArray(list) ? list : [];
}

function paymentDocs() {
  const state = S();
  return [...state.receipts, ...state.payments];
}

/** 账户是否已被收付款单据引用：优先 accountId，兼容旧单据的纯文本 account */
function fundAccountUsage(a) {
  if (!a) return 0;
  const label = fundAccountLabel(a);
  return paymentDocs().filter(
    (d) => (a.id && d.accountId === a.id) || (!d.accountId && label && d.account === label)
  ).length;
}

function listFundAccounts() {
  return fundAccountsRaw().map((a) => {
    const usedCount = fundAccountUsage(a);
    return { ...a, label: fundAccountLabel(a), usedCount, canDelete: usedCount === 0 };
  });
}

function normalizeFundPayload(payload = {}) {
  const type = FUND_ACCOUNT_TYPES.includes(payload.type) ? payload.type : '银行';
  const name = String(payload.name || '').trim().slice(0, 60);
  if (!name) throw new AppError('请填写账户名称');
  return {
    type,
    name,
    accountNo: String(payload.accountNo || '').trim().slice(0, 60),
    bankName: String(payload.bankName || '').trim().slice(0, 80),
    holder: String(payload.holder || '').trim().slice(0, 60),
    remark: String(payload.remark || '').trim().slice(0, 120),
    isDefault: !!payload.isDefault,
  };
}

function createFundAccount(payload = {}) {
  const state = S();
  if (!Array.isArray(state.settings.fundAccounts)) state.settings.fundAccounts = [];
  const list = state.settings.fundAccounts;
  const data = normalizeFundPayload(payload);
  if (list.some((a) => a.name === data.name && String(a.accountNo || '') === data.accountNo)) {
    throw new AppError('同名且同账号的收款账户已存在');
  }
  const makeDefault = data.isDefault || !list.length;
  if (makeDefault) list.forEach((a) => { a.isDefault = false; });
  const account = { id: store.nextId('fa'), ...data, isDefault: makeDefault, createdAt: nowIso() };
  list.push(account);
  store.save();
  return { ...account, label: fundAccountLabel(account), usedCount: 0, canDelete: true };
}

function updateFundAccount(id, payload = {}) {
  const list = fundAccountsRaw();
  const account = list.find((a) => a.id === id);
  if (!account) throw new AppError('账户不存在或已被删除');
  const before = fundAccountLabel(account);
  const data = normalizeFundPayload(payload);
  if (list.some((a) => a.id !== id && a.name === data.name && String(a.accountNo || '') === data.accountNo)) {
    throw new AppError('同名且同账号的收款账户已存在');
  }
  Object.assign(account, data);
  if (data.isDefault) list.forEach((a) => { if (a !== account) a.isDefault = false; });
  const after = fundAccountLabel(account);
  // 账户显示文案变化时同步历史单据，避免出现对不上账的旧名称
  if (before !== after) {
    for (const doc of paymentDocs()) {
      if (doc.accountId === id || (!doc.accountId && doc.account === before)) {
        doc.account = after;
        doc.accountId = id;
      }
    }
  }
  store.save();
  const usedCount = fundAccountUsage(account);
  return { ...account, label: after, usedCount, canDelete: usedCount === 0 };
}

/** 没有关联单据时才可直接删除 */
function deleteFundAccount(id) {
  const list = fundAccountsRaw();
  const idx = list.findIndex((a) => a.id === id);
  if (idx < 0) throw new AppError('账户不存在或已被删除');
  const used = fundAccountUsage(list[idx]);
  if (used) throw new AppError(`该账户已关联 ${used} 笔收付款单据，不能删除`);
  const [removed] = list.splice(idx, 1);
  if (removed.isDefault && list.length) list[0].isDefault = true;
  store.save();
  return { ok: true, id };
}

/** 一键把历史单据里的账户文本识别为可维护的正式账户（不改历史单据金额与编号） */
function importLegacyFundAccounts() {
  const state = S();
  if (!Array.isArray(state.settings.fundAccounts)) state.settings.fundAccounts = [];
  const list = state.settings.fundAccounts;
  const seen = new Set(list.map(fundAccountLabel));
  let added = 0;
  for (const doc of paymentDocs()) {
    const label = String(doc.account || '').trim();
    if (!label || seen.has(label) || doc.accountId) continue;
    seen.add(label);
    const parts = label.split('·').map((x) => x.trim());
    const type = /微信/.test(label) ? '微信' : /支付宝/.test(label) ? '支付宝' : /现金/.test(label) ? '现金' : '银行';
    const account = {
      id: store.nextId('fa'),
      type,
      name: parts[0] || label,
      accountNo: parts.slice(1).join(' · '),
      bankName: type === '银行' ? (parts[0] || '') : '',
      holder: '',
      remark: '由历史单据识别',
      isDefault: !list.length,
      createdAt: nowIso(),
    };
    list.push(account);
    added += 1;
    for (const d of paymentDocs()) {
      if (!d.accountId && String(d.account || '').trim() === label) d.accountId = account.id;
    }
  }
  if (added) store.save();
  return { added, accounts: listFundAccounts() };
}

/** 收付款单的账户一律来自主数据，未匹配时保留调用方文本，不再使用内置示例账号 */
function resolveFundAccount(payload = {}) {
  const list = fundAccountsRaw();
  let found = payload.accountId ? list.find((a) => a.id === payload.accountId) : null;
  if (!found && payload.account) {
    found = list.find((a) => fundAccountLabel(a) === String(payload.account).trim());
  }
  if (payload.accountId && !found) throw new AppError('所选结算账户不存在，请刷新后重试');
  return {
    id: found ? found.id : '',
    label: found ? fundAccountLabel(found) : String(payload.account || '').trim().slice(0, 120),
  };
}

function warehouseUsage(w) {
  if (!w) return 0;
  const state = S();
  const docs = [...state.purchases, ...state.sales, ...(state.orders || []), ...state.stockMoves];
  return docs.filter((d) => d.warehouseId === w.id).length;
}

function listWarehouses() {
  const state = S();
  return state.warehouses.map((w) => {
    const usedCount = warehouseUsage(w);
    return { ...w, usedCount, canDelete: usedCount === 0 && state.warehouses.length > 1 };
  });
}

function normalizeWarehousePayload(payload = {}) {
  const name = String(payload.name || '').trim().slice(0, 60);
  if (!name) throw new AppError('请填写仓库名称');
  return {
    name,
    location: String(payload.location || '').trim().slice(0, 200),
    manager: String(payload.manager || '').trim().slice(0, 40),
  };
}

function createWarehouse(payload = {}) {
  const state = S();
  const data = normalizeWarehousePayload(payload);
  if (state.warehouses.some((w) => w.name === data.name)) throw new AppError('同名仓库已存在');
  const wh = { id: store.nextId('wh'), ...data, createdAt: nowIso() };
  state.warehouses.push(wh);
  store.save();
  return { ...wh, usedCount: 0, canDelete: true };
}

function updateWarehouse(id, payload = {}) {
  const state = S();
  const wh = state.warehouses.find((w) => w.id === id);
  if (!wh) throw new AppError('仓库不存在或已被删除');
  const data = normalizeWarehousePayload(payload);
  if (state.warehouses.some((w) => w.id !== id && w.name === data.name)) throw new AppError('同名仓库已存在');
  Object.assign(wh, data);
  store.save();
  const usedCount = warehouseUsage(wh);
  return { ...wh, usedCount, canDelete: usedCount === 0 && state.warehouses.length > 1 };
}

function deleteWarehouse(id) {
  const state = S();
  const idx = state.warehouses.findIndex((w) => w.id === id);
  if (idx < 0) throw new AppError('仓库不存在或已被删除');
  if (state.warehouses.length <= 1) throw new AppError('至少需要保留一个仓库');
  const used = warehouseUsage(state.warehouses[idx]);
  if (used) throw new AppError(`该仓库已关联 ${used} 笔单据或库存流水，不能删除`);
  const [removed] = state.warehouses.splice(idx, 1);
  store.save();
  return { ok: true, id, name: removed.name };
}

/** v2.0：对外返回的 settings 副本，隐藏 AI API Key 与企业微信 Token */
function publicSettings(s) {
  const out = { ...(s || {}) };
  // v2.3.14 岗位与权限通过 /api/staff 单独读取，不在汇总数据里暴露成员与外部账号 ID
  delete out.staff;
  if (out.ai) out.ai = { ...out.ai, apiKey: out.ai.apiKey ? '****' : '' };
  if (out.wecom) out.wecom = { ...out.wecom, botToken: out.wecom.botToken ? '****' : '' };
  if (out.bot) {
    out.bot = {
      ...out.bot,
      token: out.bot.token ? '****' : '',
      feishu: { ...(out.bot.feishu || {}), appSecret: '', verificationToken: '', encryptKey: '' },
      wecom: { ...(out.bot.wecom || {}), secret: '', callbackToken: '', encodingAesKey: '' },
    };
  }
  return out;
}

function updateSettings(payload = {}) {
  const state = S();
  const s = state.settings;
  const text = (key) => (payload[key] == null ? s[key] : String(payload[key]).trim().slice(0, 300));
  s.companyName = text('companyName') || s.companyName;
  s.shortName = text('shortName');
  s.taxNo = text('taxNo');
  s.phone = text('phone');
  s.legalPerson = text('legalPerson');
  s.address = text('address');
  s.bank = text('bank');
  s.bankAccount = text('bankAccount');
  s.taxRate = normalizeTaxRate(payload.taxRate == null ? s.taxRate : payload.taxRate);
  const burden = Number(payload.taxBurdenRate == null ? s.taxBurdenRate : payload.taxBurdenRate);
  s.taxBurdenRate = Number.isFinite(burden) ? Math.max(0, Math.min(100, round(burden, 2))) : 1;
  s.team = s.team || {};
  for (const key of ['operator', 'finance', 'warehouse']) {
    if (payload[key] != null) s.team[key] = String(payload[key]).trim().slice(0, 40);
  }
  if (s.team.operator) s.currentUser = { ...(s.currentUser || {}), name: s.team.operator };
  if (payload.contractTemplate != null) s.contractTemplate = String(payload.contractTemplate).slice(0, 50000);
  const allowedBlocks = new Set(['brand', 'title', 'no', 'parties', 'intro', 'section', 'products', 'paragraph', 'invoice', 'signatures', 'footer']);
  const normalizeBlocks = (list) => (Array.isArray(list) ? list : [])
    .slice(0, 80)
    .filter((b) => b && allowedBlocks.has(b.type))
    .map((b) => ({ type: b.type, text: String(b.text || '').slice(0, 2000) }));
  for (const key of ['contractBlocks', 'quoteBlocks', 'deliveryBlocks']) {
    if (payload[key] != null) s[key] = normalizeBlocks(payload[key]);
  }
  if (payload.contractLogo != null) s.contractLogo = String(payload.contractLogo).slice(0, 900000);
  if (payload.contractVersion != null) s.contractVersion = String(payload.contractVersion).trim().slice(0, 40) || 'V1.0';
  store.save();
  return publicSettings(s);
}

/* ==========================================================================
   v2.3.14 岗位与权限
   - 岗位：套账管理员固定存在且不可删，其余岗位自定义、可删除
   - 成员：关联登录账号 + 钉钉/飞书 UserID，可后期修改
   - 权限：按模块控制 查看/新增/修改/删除/审核，另有数据可见范围
   - 兼容：单机版、管理员、未关联岗位的成员一律保持原有行为（不受限）
   ========================================================================== */
const registry = require('./registry');
const context = require('./context');

const STAFF_MODULES = [
  { key: 'dashboard', label: '经营概览', ops: ['view'] },
  { key: 'chat', label: 'AI 对话助手', ops: ['view', 'create'] },
  { key: 'purchases', label: '进货单', ops: ['view', 'create', 'edit', 'delete', 'audit'] },
  { key: 'sales', label: '出货单', ops: ['view', 'create', 'edit', 'delete', 'audit'] },
  { key: 'orders', label: '订货单', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'receipts', label: '收款单', ops: ['view', 'create', 'delete'] },
  { key: 'payments', label: '付款单', ops: ['view', 'create', 'delete'] },
  { key: 'invoices', label: '发票管理', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'serviceSettlements', label: '服务费结算', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'monthSettlements', label: '月度结账', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'items', label: '商品与库存', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'partners', label: '往来单位', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'funds', label: '资金账户', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'warehouse', label: '仓库管理', ops: ['view', 'create', 'edit', 'delete'] },
  { key: 'settings', label: '系统设置', ops: ['view', 'edit'] },
];
const STAFF_OPS = [
  { key: 'view', label: '查看' },
  { key: 'create', label: '新增' },
  { key: 'edit', label: '修改' },
  { key: 'delete', label: '删除' },
  { key: 'audit', label: '审核' },
];
const STAFF_DATA_FLAGS = [
  { key: 'cost', label: '成本价 / 进货价' },
  { key: 'profit', label: '毛利与利润' },
  { key: 'tax', label: '税额与税务统计' },
  { key: 'contact', label: '客户与供应商联系方式' },
  { key: 'funds', label: '资金账户与余额' },
];
const STAFF_ADMIN_ROLE_ID = 'role_owner';

function fullStaffPermissions() {
  const out = {};
  for (const m of STAFF_MODULES) out[m.key] = m.ops.slice();
  return out;
}
function fullStaffFlags() {
  const out = {};
  for (const f of STAFF_DATA_FLAGS) out[f.key] = true;
  return out;
}

function staffContext() {
  const cloud = store.isCloud();
  let accounts = [];
  let ownerUserId = '';
  let ownerName = '';
  if (cloud) {
    try {
      const list = registry.listUsers(context.tenantId()) || [];
      accounts = list.filter((u) => u.status !== 'disabled');
      const owner = accounts.find((u) => u.role === 'owner');
      ownerUserId = owner ? owner.id : '';
      ownerName = owner ? owner.name : '';
    } catch (_) { /* 注册表未就绪时按无账号处理 */ }
  }
  return { cloud, accounts, ownerUserId, ownerName };
}

/** 纯函数：补全固定管理员、清洗所有字段，保证输出稳定（不会每次生成随机值） */
function normalizeStaff(raw, ctx) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const settings = S().settings;
  const adminName = ctx.ownerName
    || (settings.currentUser && settings.currentUser.name)
    || (settings.team && settings.team.operator)
    || '套账管理员';
  const moduleOps = {};
  for (const m of STAFF_MODULES) moduleOps[m.key] = m.ops.slice();
  const validOps = STAFF_OPS.map((o) => o.key);

  const roles = [{
    id: STAFF_ADMIN_ROLE_ID,
    name: '套账管理员',
    system: true,
    quickView: false,
    permissions: fullStaffPermissions(),
    dataFlags: fullStaffFlags(),
    note: '建立账套时自动创建，拥有全部权限，不可删除',
    createdAt: '',
  }];
  const roleIds = new Set([STAFF_ADMIN_ROLE_ID]);
  (Array.isArray(src.roles) ? src.roles : []).forEach((r, i) => {
    if (!r || r.system || r.id === STAFF_ADMIN_ROLE_ID) return;
    let id = String(r.id || '').trim().slice(0, 40) || `role_${i + 1}`;
    if (roleIds.has(id)) id = `role_${i + 1}`;
    if (roleIds.has(id)) return;
    roleIds.add(id);
    const permissions = {};
    for (const m of STAFF_MODULES) {
      const arr = Array.isArray(r.permissions && r.permissions[m.key]) ? r.permissions[m.key] : [];
      permissions[m.key] = arr.filter((op) => validOps.includes(op) && moduleOps[m.key].includes(op));
    }
    const dataFlags = {};
    for (const f of STAFF_DATA_FLAGS) dataFlags[f.key] = !!(r.dataFlags && r.dataFlags[f.key]);
    roles.push({
      id,
      name: String(r.name || '').trim().slice(0, 20) || '未命名岗位',
      system: false,
      quickView: !!r.quickView,
      permissions,
      dataFlags,
      note: String(r.note || '').trim().slice(0, 100),
      createdAt: String(r.createdAt || '').slice(0, 40),
    });
  });

  const members = [{
    id: 'member_owner',
    name: adminName,
    roleId: STAFF_ADMIN_ROLE_ID,
    accountId: ctx.ownerUserId || '',
    system: true,
    status: 'active',
    feishuUserId: '',
    dingtalkUserId: '',
    note: '账套创建人',
    createdAt: String(src.ownerCreatedAt || '').slice(0, 40),
  }];
  const usedAccounts = new Set(ctx.ownerUserId ? [ctx.ownerUserId] : []);
  const accountIds = new Set(ctx.accounts.map((a) => a.id));
  const fallbackRole = roles.find((r) => !r.system);
  (Array.isArray(src.members) ? src.members : []).forEach((m, i) => {
    if (!m || m.system || m.id === 'member_owner') return;
    let id = String(m.id || '').trim().slice(0, 40) || `member_${i + 1}`;
    if (members.some((x) => x.id === id)) id = `member_${i + 1}`;
    if (members.some((x) => x.id === id)) return;
    let accountId = String(m.accountId || '').trim();
    if (accountId && (!accountIds.has(accountId) || usedAccounts.has(accountId))) accountId = '';
    if (accountId) usedAccounts.add(accountId);
    const roleId = roles.some((r) => r.id === m.roleId)
      ? String(m.roleId)
      : (fallbackRole ? fallbackRole.id : '');
    members.push({
      id,
      name: String(m.name || '').trim().slice(0, 30) || '未命名人员',
      roleId,
      accountId,
      system: false,
      status: m.status === 'disabled' ? 'disabled' : 'active',
      feishuUserId: String(m.feishuUserId || '').trim().slice(0, 80),
      dingtalkUserId: String(m.dingtalkUserId || '').trim().slice(0, 80),
      note: String(m.note || '').trim().slice(0, 100),
      createdAt: String(m.createdAt || '').slice(0, 40),
    });
  });
  return { version: 1, ownerCreatedAt: String(src.ownerCreatedAt || ''), roles, members };
}

function ensureStaff() {
  const state = S();
  const raw = state.settings.staff && typeof state.settings.staff === 'object' ? state.settings.staff : {};
  const seed = raw.ownerCreatedAt ? raw : { ...raw, ownerCreatedAt: nowIso() };
  const cfg = normalizeStaff(seed, staffContext());
  if (JSON.stringify(cfg) !== JSON.stringify(state.settings.staff)) {
    state.settings.staff = cfg;
    store.save();
  }
  return cfg;
}

function isStaffAdmin(session) {
  if (!store.isCloud()) return true; // 单机版只有一个登录密码
  return !!(session && session.role === 'owner');
}

/** null 表示不受限（管理员 / 未关联岗位 / 单机版） */
function staffPermissionFor(session, normalized) {
  if (!store.isCloud()) return null;
  if (!session || !session.userId || session.role === 'owner') return null;
  const cfg = normalized || ensureStaff();
  const member = cfg.members.find((m) => !m.system && m.accountId === session.userId && m.status === 'active');
  if (!member) return null; // 兼容旧账套：没有关联岗位的成员保持原有行为
  const role = cfg.roles.find((r) => r.id === member.roleId);
  if (!role) return { perms: {}, flags: {} }; // 未分配岗位 → 最小权限
  if (role.system) return null;
  return { perms: role.permissions || {}, flags: role.dataFlags || {} };
}

function staffState(session) {
  const cfg = ensureStaff();
  const ctx = staffContext();
  const blankBinding = {
    feishu: { corpId: '', appId: '', verified: false },
    dingtalk: { corpId: '', appId: '', verified: false },
  };
  let orgBinding = blankBinding;
  let joinRequests = [];
  let tenants = [];
  if (ctx.cloud) {
    try {
      orgBinding = registry.orgBindingOf(context.tenantId());
      joinRequests = registry.listJoinRequests(context.tenantId());
      tenants = registry.tenantsOfUser(session && session.userId);
    } catch (_) { /* 老注册表可能还没有这些字段 */ }
  }
  return {
    cloud: ctx.cloud,
    modules: STAFF_MODULES,
    ops: STAFF_OPS,
    dataFlags: STAFF_DATA_FLAGS,
    roles: cfg.roles,
    members: cfg.members,
    accounts: ctx.accounts.map((a) => ({ id: a.id, username: a.username, name: a.name, role: a.role })),
    currentUserId: (session && session.userId) || '',
    isOwner: isStaffAdmin(session),
    effective: staffPermissionFor(session, cfg),
    orgBinding,
    joinRequests,
    tenants: tenants.map((t) => ({
      id: t.id, companyName: t.companyName, active: t.id === (session && session.tenantId),
    })),
  };
}

/** 整体替换：管理员岗位/成员始终由服务端重建，客户端无法伪造或删除 */
function updateStaff(payload = {}, session = {}) {
  if (!isStaffAdmin(session)) throw new AppError('仅套账管理员可以修改岗位与权限', 403);
  const cfg = ensureStaff();
  const next = normalizeStaff({
    ownerCreatedAt: cfg.ownerCreatedAt,
    roles: Array.isArray(payload.roles) ? payload.roles : [],
    members: Array.isArray(payload.members) ? payload.members : [],
  }, staffContext());
  S().settings.staff = next;
  store.save();
  return staffState(session);
}

/** 审核通过加入申请后，把新账号挂到指定岗位 */
function approveJoinMember(payload = {}, session = {}) {
  if (!isStaffAdmin(session)) throw new AppError('仅套账管理员可以审核加入申请', 403);
  const cfg = ensureStaff();
  const accountId = String(payload.userId || '').trim();
  const roleId = String(payload.roleId || '');
  if (!accountId) throw new AppError('缺少成员账号');
  if (!roleId || !cfg.roles.some((r) => r.id === roleId && !r.system)) {
    throw new AppError('请先为该成员建立一个非管理员岗位');
  }
  const next = normalizeStaff({
    ownerCreatedAt: cfg.ownerCreatedAt,
    roles: cfg.roles,
    members: [...cfg.members, {
      id: `member_${accountId}`,
      name: String(payload.name || payload.username || '新成员').trim().slice(0, 30),
      roleId,
      accountId,
      status: 'active',
      createdAt: nowIso(),
    }],
  }, staffContext());
  S().settings.staff = next;
  store.save();
  return staffState(session);
}

/** 接口路径 → 权限模块；未列出的接口（登录、健康、自助）不做管控 */
const STAFF_API_MODULES = [
  [/^\/api\/purchases(?:\/|$)/, 'purchases'],
  [/^\/api\/sales(?:\/|$)/, 'sales'],
  [/^\/api\/orders(?:\/|$)/, 'orders'],
  [/^\/api\/receipts(?:\/|$)/, 'receipts'],
  [/^\/api\/payments(?:\/|$)/, 'payments'],
  [/^\/api\/invoices(?:\/|$)/, 'invoices'],
  [/^\/api\/service-settlements(?:\/|$)/, 'serviceSettlements'],
  [/^\/api\/month-settlements(?:\/|$)/, 'monthSettlements'],
  [/^\/api\/items(?:\/|$)/, 'items'],
  [/^\/api\/partners(?:\/|$)/, 'partners'],
  [/^\/api\/stock(?:\/|$)/, 'items'],
  [/^\/api\/fund-accounts(?:\/|$)/, 'funds'],
  [/^\/api\/warehouses(?:\/|$)/, 'warehouse'],
  [/^\/api\/settings(?:\/|$)/, 'settings'],
  [/^\/api\/ai(?:\/|$)/, 'settings'],
  [/^\/api\/wecom(?:\/|$)/, 'settings'],
  [/^\/api\/bot(?:\/|$)/, 'settings'],
  [/^\/api\/backups(?:\/|$)/, 'settings'],
  [/^\/api\/import(?:\/|$)/, 'settings'],
  [/^\/api\/demo(?:\/|$)/, 'settings'],
  [/^\/api\/maintenance(?:\/|$)/, 'settings'],
  [/^\/api\/contract(?:\/|$)/, 'settings'],
  [/^\/api\/chat(?:\/|$)/, 'chat'],
];
function staffModuleForPath(pathname) {
  for (const pair of STAFF_API_MODULES) if (pair[0].test(pathname)) return pair[1];
  return '';
}
function staffOpFor(method, pathname) {
  if (/\/(approve|unapprove)(?:\/|$)/.test(pathname)) return 'audit';
  if (method === 'DELETE') return 'delete';
  if (method === 'PATCH' || method === 'PUT') return 'edit';
  if (method === 'POST') return 'create';
  return 'view';
}
function checkStaffAccess(session, method, pathname) {
  let eff;
  // 任何上下文/账套异常都不应影响登录、健康检查等无关接口
  try { eff = staffPermissionFor(session); } catch (_) { return; }
  if (!eff) return;
  const key = staffModuleForPath(pathname);
  if (!key) return;
  const op = staffOpFor(method, pathname);
  const allowed = eff.perms[key] || [];
  if (!allowed.includes(op)) {
    const label = (STAFF_MODULES.find((m) => m.key === key) || {}).label || key;
    const opLabel = (STAFF_OPS.find((o) => o.key === op) || {}).label || op;
    throw new AppError(`当前岗位没有「${label}」的${opLabel}权限，请联系套账管理员`, 403);
  }
}

/** 汇总读取也按岗位过滤：没有查看权限的模块不返回单据，敏感字段按数据可见范围脱敏 */
function bootstrapFor(session) {
  const data = bootstrap();
  const eff = staffPermissionFor(session);
  data.staffPermissions = eff ? eff.perms : null;
  data.staffFlags = eff ? eff.flags : null;
  if (!eff) return data;
  const canView = (key) => (eff.perms[key] || []).includes('view');
  const viewMap = {
    purchases: 'purchases', sales: 'sales', orders: 'orders',
    receipts: 'receipts', payments: 'payments', invoices: 'invoices',
    serviceSettlements: 'serviceSettlements', monthSettlements: 'monthSettlements',
    items: 'items', partners: 'partners',
  };
  for (const field of Object.keys(viewMap)) {
    if (!canView(viewMap[field]) && Array.isArray(data[field])) data[field] = [];
  }
  if (!canView('funds')) data.settings = { ...data.settings, fundAccounts: [] };
  if (!canView('warehouse')) data.warehouses = [];
  const zero = (o, keys) => { if (!o) return; for (const k of keys) if (k in o) o[k] = 0; };
  if (data.metrics) {
    if (!eff.flags.profit) zero(data.metrics, [
      'grossProfit', 'goodsGrossProfit', 'serviceGrossProfit', 'comprehensiveGrossProfit',
      'settledServiceFee', 'grossMargin', 'monthProfit', 'yearProfit',
    ]);
    if (!eff.flags.tax) zero(data.metrics, [
      'totalOutputTax', 'totalInputTax', 'totalTaxDiff',
      'monthOutputTax', 'monthInputTax', 'monthTaxDiff',
    ]);
    if (!eff.flags.cost) zero(data.metrics, ['stockValue']);
    if (!eff.flags.funds) zero(data.metrics, ['receivable', 'payable']);
  }
  if (!eff.flags.cost && Array.isArray(data.items)) {
    data.items.forEach((it) => zero(it, ['cost', 'costPrice', 'purchasePrice', 'lastPurchasePrice', 'avgCost']));
  }
  if (!eff.flags.profit) {
    for (const f of ['purchases', 'sales', 'orders']) {
      (data[f] || []).forEach((doc) => zero(doc, ['profit', 'grossProfit', 'taxProfit', 'profitRate']));
    }
  }
  if (!eff.flags.tax) {
    for (const f of ['invoices', 'purchases', 'sales']) {
      (data[f] || []).forEach((doc) => zero(doc, ['tax', 'taxAmount', 'outputTax', 'inputTax']));
    }
  }
  if (!eff.flags.contact && Array.isArray(data.partners)) {
    data.partners.forEach((p) => { p.contact = ''; p.phone = ''; p.address = ''; });
  }
  return data;
}

/**
 * 首次使用引导：写入公司信息与岗位人员，并标记引导完成。
 * 公司名称会立即成为单据抬头、合同与顶部导航显示的名称。
 */
function completeOnboarding(payload = {}) {
  const state = S();
  const s = state.settings;
  const text = (v, max = 120) => String(v == null ? '' : v).trim().slice(0, max);

  const companyName = text(payload.companyName);
  if (!companyName) throw new AppError('请填写公司名称');
  const operator = text(payload.operator, 40);
  if (!operator) throw new AppError('请填写操作人');

  s.companyName = companyName;
  s.shortName = text(payload.shortName, 40) || companyName.replace(/股份有限公司|有限责任公司|有限公司|公司/g, '').slice(0, 20);
  s.taxNo = text(payload.taxNo, 60);
  s.address = text(payload.address, 200);
  s.phone = text(payload.phone, 60);
  s.team = s.team || {};
  s.team.operator = operator;
  s.team.finance = text(payload.finance, 40);
  s.team.warehouse = text(payload.warehouse, 40);
  s.currentUser = { name: operator, role: '操作人' };

  state.onboarding = {
    done: true,
    acceptedAt: nowIso(),
    version: 1,
  };
  store.save();
  return { settings: s, onboarding: state.onboarding };
}

function onboardingState() {
  const state = S();
  return {
    done: !!(state.onboarding && state.onboarding.done),
    companyName: (state.settings && state.settings.companyName) || '',
  };
}

/* ===== v1.8.7 技术服务费月度结算 ===== */
function listServiceSettlements() {
  const state = S();
  return [...(state.serviceSettlements || [])]
    .sort((a, b) => String(b.month).localeCompare(String(a.month)) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .map((s) => ({
      ...s,
      partnerName: s.partnerName || (findPartner(s.partnerId) || {}).name || '—',
    }));
}

/* ===== 服务费结算：抵扣出货单分配 =====
 * mode: single 单选全抵扣 / group 多单整组合并算毛利 / split 多单逐单分配成本。
 * 规则：只能抵扣已审核、含技术服务收入的出货单；多选必须同一客户；
 *   single 服务费不得超过该单收入；split 每单金额>0 且不超过该单收入、合计等于服务费。
 */
function normalizeServiceAllocation(state, payload, amount) {
  if (payload == null || payload === '') return null;
  if (typeof payload !== 'object' || Array.isArray(payload)) throw new AppError('抵扣出货单数据格式不正确');
  const mode = String(payload.mode || '');
  if (!['single', 'group', 'split'].includes(mode)) throw new AppError('请选择正确的抵扣方式');
  const ids = Array.isArray(payload.saleIds) ? payload.saleIds.map(String).filter(Boolean) : [];
  if (!ids.length) throw new AppError('请选择要抵扣的出货单');
  if (new Set(ids).size !== ids.length) throw new AppError('同一出货单不能重复选择');
  if (mode === 'single' && ids.length !== 1) throw new AppError('单选全抵扣只能选择一张出货单');
  if (mode !== 'single' && ids.length < 2) throw new AppError('多单抵扣至少选择两张出货单');

  const docs = ids.map((id) => (state.sales || []).find((s) => String(s.id) === id));
  if (docs.some((d) => !d)) throw new AppError('所选出货单不存在');
  if (docs.some((d) => d.status !== 'approved')) throw new AppError('只能抵扣已审核的出货单');
  if (docs.some((d) => !(Number(d.serviceNet || 0) > 0))) throw new AppError('只能抵扣含技术服务收入的出货单');

  const customerIds = new Set(docs.map((d) => String(d.customerId || '')));
  if (mode !== 'single' && customerIds.size !== 1) throw new AppError('多选抵扣的出货单必须属于同一客户');

  const amounts = payload.amounts && typeof payload.amounts === 'object' ? payload.amounts : {};
  const fee = round(Number(amount));
  const details = docs.map((d) => {
    const serviceNet = round(Number(d.serviceNet || 0));
    let allocated = 0;
    if (mode === 'single') allocated = fee;
    else if (mode === 'split') {
      allocated = round(Number(amounts[String(d.id)]));
      if (!Number.isFinite(allocated) || allocated <= 0) throw new AppError('请为出货单 ' + d.no + ' 填写抵扣金额');
      if (allocated > serviceNet + 0.009) throw new AppError('出货单 ' + d.no + ' 的抵扣金额不能超过其技术服务收入 ' + serviceNet);
    }
    return {
      saleId: d.id, saleNo: d.no, date: d.date,
      customerId: String(d.customerId || ''), customerName: d.customerName || '',
      serviceNet, amount: allocated,
    };
  });
  if (mode === 'single' && fee > details[0].serviceNet + 0.009) {
    throw new AppError('服务费 ' + fee + ' 超过出货单 ' + details[0].saleNo + ' 的技术服务收入 ' + details[0].serviceNet);
  }
  if (mode === 'split') {
    const sum = round(details.reduce((s, x) => s + x.amount, 0));
    if (Math.abs(sum - fee) > 0.009) throw new AppError('逐单抵扣金额合计 ' + sum + ' 与服务费金额 ' + fee + ' 不一致');
  }
  const totalServiceNet = round(details.reduce((s, x) => s + x.serviceNet, 0));
  const first = docs[0];
  return {
    mode,
    customerId: String(first.customerId || ''),
    customerName: first.customerName || (findPartner(first.customerId) || {}).name || '—',
    details,
    totalServiceNet,
    totalAmount: fee,
    groupGrossProfit: mode === 'group' ? round(totalServiceNet - fee) : null,
  };
}

/** 某张出货单被哪笔服务费结算抵扣（单据毛利展示用） */
function serviceAllocationOfSale(saleId) {
  const state = S();
  for (const s of state.serviceSettlements || []) {
    const a = s.allocation;
    if (!a || !Array.isArray(a.details)) continue;
    const d = a.details.find((x) => String(x.saleId) === String(saleId));
    if (d) {
      return {
        ...d, mode: a.mode, settlementId: s.id, settlementMonth: s.month,
        partnerName: s.partnerName, groupGrossProfit: a.groupGrossProfit,
      };
    }
  }
  return null;
}

function createServiceSettlement(payload = {}) {
  const state = S();
  const month = String(payload.month || '').slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError('请选择正确的结算月份（YYYY-MM）');
  const partner = findPartner(payload.partnerId);
  if (!partner) throw new AppError('请选择结算公司（往来单位）');
  if (!rolesOf(partner).includes('supplier')) throw new AppError('结算公司必须是供应商');

  // 来源：关联进货单（普票，不抵扣进项税）或单独填写服务费
  const source = payload.source === 'purchase' ? 'purchase' : 'manual';
  let sourceDoc = null;
  let amount;
  if (source === 'purchase') {
    if (!payload.sourceDocId) throw new AppError('请选择要结算的进货单');
    sourceDoc = state.purchases.find((p) => p.id === payload.sourceDocId);
    if (!sourceDoc) throw new AppError('进货单不存在');
    if (sourceDoc.supplierId !== partner.id) throw new AppError('该进货单不属于所选结算公司');
    if (sourceDoc.status !== 'approved') throw new AppError('只能关联已审核的进货单');
    const dupDoc = (state.serviceSettlements || []).find((s) => s.sourceDocId === sourceDoc.id);
    if (dupDoc) throw new AppError(`进货单 ${sourceDoc.no} 已用于服务费结算`);
    amount = payload.amount == null || payload.amount === ''
      ? round(sourceDoc.total || 0)
      : Number(payload.amount);
    // 服务费按普票处理：不允许抵扣进项税
    sourceDoc.noTaxDeduct = true;
    sourceDoc.taxDeductible = false;
  } else {
    amount = Number(payload.amount);
  }
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError('请填写正确的服务费金额');
  const allocation = normalizeServiceAllocation(state, payload.allocation, amount);
  if (!Array.isArray(state.serviceSettlements)) state.serviceSettlements = [];
  const dup = state.serviceSettlements.find((s) => s.month === month && s.partnerId === partner.id);
  if (dup) throw new AppError(`${month} 与「${partner.name}」已有结算记录，请先删除后再结算`);
  state.meta.seq += 1;
  const record = {
    id: `svc_${state.meta.seq}`,
    month,
    partnerId: partner.id,
    partnerName: partner.name,
    amount: round(amount),
    source,
    sourceDocId: sourceDoc ? sourceDoc.id : '',
    sourceDocNo: sourceDoc ? sourceDoc.no : '',
    invoiceKind: '普通发票（不抵扣进项税）',
    taxDeductible: false,
    allocation,
    note: String(payload.note || '').slice(0, 200),
    createdAt: nowIso(),
  };
  state.serviceSettlements.push(record);
  store.save();
  return record;
}

/**
 * v1.9.3 修改服务费结算：调整月份/公司/来源/金额/备注。
 * 关联进货单变化时，先释放旧进货单的「普票不抵扣」标记，再给新单据标记。
 */
function updateServiceSettlement(id, payload = {}) {
  const state = S();
  const list = state.serviceSettlements || [];
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) throw new AppError('结算记录不存在', 404);
  const old = list[idx];
  const month = String(payload.month || '').slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError('请选择正确的结算月份（YYYY-MM）');
  const partner = findPartner(payload.partnerId);
  if (!partner) throw new AppError('请选择结算公司（往来单位）');
  if (!rolesOf(partner).includes('supplier')) throw new AppError('结算公司必须是供应商');
  const dup = list.find((s) => s.id !== id && s.month === month && s.partnerId === partner.id);
  if (dup) throw new AppError(`${month} 与「${partner.name}」已有结算记录，不能重复`);

  const source = payload.source === 'purchase' ? 'purchase' : 'manual';
  let sourceDoc = null;
  let amount;
  if (source === 'purchase') {
    if (!payload.sourceDocId) throw new AppError('请选择要结算的进货单');
    sourceDoc = state.purchases.find((p) => p.id === payload.sourceDocId);
    if (!sourceDoc) throw new AppError('进货单不存在');
    if (sourceDoc.supplierId !== partner.id) throw new AppError('该进货单不属于所选结算公司');
    if (sourceDoc.status !== 'approved') throw new AppError('只能关联已审核的进货单');
    const dupDoc = list.find((s) => s.id !== id && s.sourceDocId === sourceDoc.id);
    if (dupDoc) throw new AppError(`进货单 ${sourceDoc.no} 已用于服务费结算`);
    amount = payload.amount == null || payload.amount === '' ? round(sourceDoc.total || 0) : Number(payload.amount);
  } else {
    amount = Number(payload.amount);
  }
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError('请填写正确的服务费金额');
  const allocation = payload.allocation === undefined
    ? (old.allocation || null)
    : normalizeServiceAllocation(state, payload.allocation, amount);

  // 释放旧进货单的不抵扣标记（若不再被其他结算引用）
  if (old.source === 'purchase' && old.sourceDocId && old.sourceDocId !== (sourceDoc && sourceDoc.id)) {
    const stillUsed = list.some((s) => s.id !== id && s.sourceDocId === old.sourceDocId);
    if (!stillUsed) {
      const oldDoc = state.purchases.find((p) => p.id === old.sourceDocId);
      if (oldDoc) { delete oldDoc.noTaxDeduct; delete oldDoc.taxDeductible; }
    }
  }
  if (sourceDoc) { sourceDoc.noTaxDeduct = true; sourceDoc.taxDeductible = false; }
  Object.assign(old, {
    month,
    partnerId: partner.id,
    partnerName: partner.name,
    amount: round(amount),
    source,
    sourceDocId: sourceDoc ? sourceDoc.id : '',
    sourceDocNo: sourceDoc ? sourceDoc.no : '',
    allocation,
    note: String(payload.note || '').slice(0, 200),
  });
  old.updatedAt = nowIso();
  store.save();
  return old;
}

function deleteServiceSettlement(id) {
  const state = S();
  const list = state.serviceSettlements || [];
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) throw new AppError('结算记录不存在', 404);
  const [record] = list.splice(idx, 1);
  if (record.source === 'purchase' && record.sourceDocId) {
    const doc = state.purchases.find((p) => p.id === record.sourceDocId);
    if (doc) { delete doc.noTaxDeduct; delete doc.taxDeductible; }
  }
  store.save();
  return { ok: true };
}

/**
 * v1.8.11 上下游全链路查询。
 * 给定任意单据 {kind, id}，返回上游来源与下游关联的所有单据清单。
 * kind: purchase / sale / order / receipt / payment / invoice / settlement
 */
function traceDoc(kind, id) {
  const state = S();
  const node = (k, doc, dir, relation) => ({
    kind: k,
    id: doc.id,
    no: doc.no || doc.invoiceNo || doc.month || doc.id,
    label: ({
      purchase: '进货单', sale: '出货单', order: '订货单', receipt: '收款单',
      payment: '付款单', invoice: '发票', settlement: '服务费结算',
    })[k] || k,
    partnerName: doc.partnerName || doc.customerName || doc.supplierName || '',
    date: doc.date || doc.month || '',
    amount: Number(doc.total || doc.amount || 0),
    status: doc.status || '',
    dir,
    relation,
  });
  const up = [];
  const down = [];
  const push = (arr, k, doc, dir, rel) => { if (doc) arr.push(node(k, doc, dir, rel)); };

  if (kind === 'purchase') {
    const doc = state.purchases.find((d) => d.id === id);
    if (!doc) throw new AppError('进货单不存在', 404);
    // 下游：下推出库、付款核销、发票、服务费结算、SN 出库
    const sale = state.sales.find((s) => s.id === doc.convertedSaleId || s.sourcePurchaseId === doc.id);
    push(down, 'sale', sale, 'down', '下推出库单');
    state.payments.filter((f) => (f.allocations || []).some((a) => a.billId === doc.id))
      .forEach((f) => push(down, 'payment', f, 'down', '付款核销'));
    state.invoices.filter((i) => (i.allocations || []).some((a) => a.billId === doc.id) || i.orderId === doc.id)
      .forEach((i) => push(down, 'invoice', i, 'down', '关联发票'));
    (state.serviceSettlements || []).filter((s) => s.sourceDocId === doc.id)
      .forEach((s) => push(down, 'settlement', s, 'down', '服务费结算'));
    const shipped = serialState().find((s) => s.inDocId === doc.id && s.status === 'shipped');
    if (shipped && shipped.outDocId) {
      push(down, 'sale', state.sales.find((s) => s.id === shipped.outDocId), 'down', 'SN 出库');
    }
  } else if (kind === 'sale') {
    const doc = state.sales.find((d) => d.id === id);
    if (!doc) throw new AppError('出货单不存在', 404);
    const order = (state.orders || []).find((o) => o.convertedSaleId === doc.id);
    push(up, 'order', order, 'up', '由订货单转入');
    push(up, 'purchase', state.purchases.find((p) => p.id === doc.sourcePurchaseId || p.convertedSaleId === doc.id), 'up', '来源进货单');
    push(up, 'purchase', state.purchases.find((p) => p.id === doc.linkedPurchaseId), 'up', '成本来源进货单');
    state.receipts.filter((f) => (f.allocations || []).some((a) => a.billId === doc.id))
      .forEach((f) => push(down, 'receipt', f, 'down', '收款核销'));
    state.invoices.filter((i) => (i.allocations || []).some((a) => a.billId === doc.id) || i.orderId === doc.id)
      .forEach((i) => push(down, 'invoice', i, 'down', '关联发票'));
  } else if (kind === 'order') {
    const doc = (state.orders || []).find((d) => d.id === id);
    if (!doc) throw new AppError('订货单不存在', 404);
    push(up, 'purchase', state.purchases.find((p) => p.id === doc.linkedPurchaseId), 'up', '关联进货单（成本来源）');
    const sale = state.sales.find((s) => s.id === doc.convertedSaleId);
    push(down, 'sale', sale, 'down', '转出库单');
    state.invoices.filter((i) => i.orderId === doc.id && !(i.allocations || []).length)
      .forEach((i) => push(down, 'invoice', i, 'down', '关联发票'));
  } else if (kind === 'receipt' || kind === 'payment') {
    const doc = (kind === 'receipt' ? state.receipts : state.payments).find((d) => d.id === id);
    if (!doc) throw new AppError('单据不存在', 404);
    for (const a of doc.allocations || []) {
      push(up, kind === 'receipt' ? 'sale' : 'purchase',
        (kind === 'receipt' ? state.sales : state.purchases).find((d) => d.id === a.billId),
        'up', '核销来源单据');
    }
  } else if (kind === 'invoice') {
    const doc = state.invoices.find((d) => d.id === id);
    if (!doc) throw new AppError('发票不存在', 404);
    for (const a of doc.allocations || []) {
      push(up, doc.type === 'sales' ? 'sale' : 'purchase',
        (doc.type === 'sales' ? state.sales : state.purchases).find((d) => d.id === a.billId),
        'up', '开票来源单据');
    }
    if (doc.orderId) {
      push(up, doc.linkMode === 'order' && !doc.allocations?.length ? 'order' : (doc.type === 'sales' ? 'sale' : 'purchase'),
        (doc.type === 'sales'
          ? (state.sales.find((d) => d.id === doc.orderId) || (state.orders || []).find((d) => d.id === doc.orderId))
          : state.purchases.find((d) => d.id === doc.orderId)),
        'up', '关联订单');
    }
  } else if (kind === 'settlement') {
    const doc = (state.serviceSettlements || []).find((d) => d.id === id);
    if (!doc) throw new AppError('结算记录不存在', 404);
    push(up, 'purchase', state.purchases.find((p) => p.id === doc.sourceDocId), 'up', '来源进货单');
    // 服务费结算对应月份的技服出库单作为依据
    state.sales.filter((s) => s.month === doc.month || String(s.date || '').slice(0, 7) === doc.month)
      .forEach((s) => { if (Number(s.serviceNet || 0) > 0) push(up, 'sale', s, 'up', '当月技术服务出库'); });
  } else {
    throw new AppError('不支持的单据类型', 400);
  }

  const dedupe = (arr) => {
    const seen = new Set();
    return arr.filter((x) => { const k = `${x.kind}:${x.id}:${x.relation}`; if (seen.has(k)) return false; seen.add(k); return true; });
  };
  return { kind, id, up: dedupe(up), down: dedupe(down), total: dedupe(up).length + dedupe(down).length };
}

function bootstrap() {
  const state = S();
  const sales = [...state.sales].sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  const purchases = [...state.purchases].sort((a, b) =>
    `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`)
  );
  const receipts = [...state.receipts].sort((a, b) =>
    `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`)
  );
  const payments = [...state.payments].sort((a, b) =>
    `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`)
  );
  const invoices = [...state.invoices].sort((a, b) =>
    `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`)
  );
  const stockMoves = [...state.stockMoves].sort((a, b) =>
    `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`)
  );
  const ctx = buildEnrichCtx();
  return {
    settings: publicSettings({ ...state.settings, fundAccounts: listFundAccounts() }),
    warehouses: listWarehouses(),
    cities: CITIES,
    provinces: PROVINCES,
    items: state.items.map(enrichItem).sort((a, b) => a.code.localeCompare(b.code)),
    partners: state.partners.map((p) => enrichPartner(p, ctx)).sort((a, b) => a.code.localeCompare(b.code)),
    purchases: purchases.map((d) => enrichPurchase(d, ctx)),
    sales: sales.map((d) => enrichSale(d, ctx)),
    orders: [...(state.orders || [])].sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`)).map(enrichOrder),
    receipts: receipts.map(enrichReceipt),
    payments: payments.map(enrichPayment),
    invoices: invoices.map(enrichInvoice),
    serviceSettlements: listServiceSettlements(),
    monthSettlements: listMonthSettlements(),
    pendingSettlementMonth: pendingSettlementMonth(),
    stockMoves,
    serials: [...serialState()].sort((a, b) =>
      `${b.inDate}${b.createdAt}`.localeCompare(`${a.inDate}${a.createdAt}`)
    ),
    metrics: computeMetrics(),
    trends: computeTrends(),
    topItems: computeTopItems(),
    topCustomers: computeTopCustomers(),
    aging: { receivable: computeAging('receivable'), payable: computeAging('payable') },
    recentDocs: computeRecentDocs(),
    todos: computeTodos(),
    lowStock: computeLowStock(),
    generatedAt: nowIso(),
  };
}

module.exports = {
  AppError,
  monthProfit,
  yearProfit,
  PAY_METHODS,
  bootstrap,
  createPurchase,
  approvePurchase,
  unapproveDoc,
  traceDoc,
  updateDocPricing,
  updatePurchase,
  convertPurchaseToSale,
  createSale,
  createOrder,
  convertOrder,
  deleteOrder,
  approveSale,
  updateSale,
  updateOrder,
  updateReceipt,
  updatePayment,
  createReceipt,
  deleteReceipt,
  createPayment,
  allocatePayment,
  deletePayment,
  createInvoice,
  updateInvoice,
  deleteInvoice,
  recognizeInvoices,
  importInvoices,
  listServiceSettlements,
  serviceAllocationOfSale,
  createServiceSettlement,
  updateServiceSettlement,
  deleteServiceSettlement,
  isServiceItem,
  recentPurchasePrice,
  updateSettings,
  staffState,
  updateStaff,
  approveJoinMember,
  checkStaffAccess,
  bootstrapFor,
  FUND_ACCOUNT_TYPES,
  listFundAccounts,
  createFundAccount,
  updateFundAccount,
  deleteFundAccount,
  importLegacyFundAccounts,
  listWarehouses,
  createWarehouse,
  updateWarehouse,
  deleteWarehouse,
  completeOnboarding,
  onboardingState,
  createItem,
  updateItem,
  createPartner,
  updatePartner,
  syncPartnerInfo,
  normalizeRecipients,
  deletePartner,
  adjustStock,
  voidDraft,
  deleteDoc,
  deleteFundDoc,
  listSerials: () => serialState(),
  computeMetrics,
  recalcAllSaleProfits,
  computeMonthSnapshot,
  listMonthSettlements,
  settleMonth,
  updateMonthSettlementActualTax,
  deleteMonthSettlement,
  pendingSettlementMonth,
  outstandingOf,
  enrichPurchase,
  enrichSale,
  enrichInvoice,
  enrichReceipt,
  enrichPayment,
  enrichPartner,
  enrichItem,
};
