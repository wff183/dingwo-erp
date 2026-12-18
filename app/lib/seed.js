'use strict';

const {
  fmtDate,
  today,
  addDays,
  round,
  daysBetween,
  pad,
  beijingISO,
} = require('./util');

const WAREHOUSE = { id: 'wh_main', name: '主仓', location: '', manager: '' };

function baseSettings() {
  return {
    companyName: '',
    shortName: '',
    taxNo: '',
    address: '',
    phone: '',
    legalPerson: '',
    currentUser: { name: '', role: '操作人' },
    team: { operator: '', finance: '', warehouse: '' },
    bank: '',
    bankAccount: '',
    fundAccounts: [],
    taxRate: 13,
    taxBurdenRate: 1,
    contractVersion: 'V1.0',
    contractLogo: '',
  };
}

const ITEM_DEFS = [
  { code: 'SP-1001', name: '智能网关', spec: 'XG-200', category: '智能硬件', unit: '台', purchasePrice: 680, salePrice: 980, safetyStock: 20, opening: 160, aliases: ['网关', 'XG200'] },
  { code: 'SP-1002', name: '工业交换机', spec: 'IES-8口', category: '网络设备', unit: '台', purchasePrice: 420, salePrice: 650, safetyStock: 15, opening: 120, aliases: ['交换机'] },
  { code: 'SP-1003', name: '温湿度传感器', spec: 'TH-10', category: '智能硬件', unit: '个', purchasePrice: 85, salePrice: 135, safetyStock: 40, opening: 420, aliases: ['温湿度', '传感器'] },
  { code: 'SP-1004', name: 'PLC控制器', spec: 'FX5U-32MT', category: '工控设备', unit: '台', purchasePrice: 1250, salePrice: 1780, safetyStock: 10, opening: 48, aliases: ['PLC', '可编程控制器'] },
  { code: 'SP-1005', name: '断路器', spec: '3P/63A', category: '电气元件', unit: '个', purchasePrice: 46, salePrice: 72, safetyStock: 80, opening: 620, aliases: ['空开', '3P63A'] },
  { code: 'SP-1006', name: '电力电缆', spec: 'RVV 3×2.5', category: '线缆辅材', unit: '米', purchasePrice: 6.8, salePrice: 9.5, safetyStock: 500, opening: 3200, aliases: ['电缆', 'RVV'] },
  { code: 'SP-1007', name: '人脸识别终端', spec: 'F7-Pro', category: '安防设备', unit: '台', purchasePrice: 980, salePrice: 1480, safetyStock: 12, opening: 72, aliases: ['人脸', '识别终端'] },
  { code: 'SP-1008', name: '门禁控制器', spec: 'MJ-4', category: '安防设备', unit: '台', purchasePrice: 260, salePrice: 420, safetyStock: 25, opening: 130, aliases: ['门禁'] },
  { code: 'SP-1009', name: '梯控主板', spec: 'TK-V3', category: '智能硬件', unit: '块', purchasePrice: 320, salePrice: 520, safetyStock: 30, opening: 180, aliases: ['梯控', '主板'] },
  { code: 'SP-1010', name: '中间继电器', spec: '24V/8脚', category: '电气元件', unit: '个', purchasePrice: 18, salePrice: 32, safetyStock: 100, opening: 760, aliases: ['继电器'] },
  { code: 'SP-1011', name: '开关电源', spec: '12V/5A', category: '电气元件', unit: '个', purchasePrice: 42, salePrice: 68, safetyStock: 60, opening: 330, aliases: ['电源'] },
  { code: 'SP-1012', name: '超六类网线', spec: '305米/箱', category: '线缆辅材', unit: '箱', purchasePrice: 380, salePrice: 560, safetyStock: 20, opening: 95, aliases: ['网线', '六类线'] },
  { code: 'SP-1013', name: '网络机柜', spec: '42U', category: '网络设备', unit: '台', purchasePrice: 850, salePrice: 1280, safetyStock: 8, opening: 36, aliases: ['机柜'] },
  { code: 'SP-1014', name: '光电传感器', spec: 'E3Z-D61', category: '工控设备', unit: '个', purchasePrice: 55, salePrice: 92, safetyStock: 50, opening: 280, aliases: ['光电'] },
  { code: 'SP-1015', name: '伺服电机', spec: '750W', category: '工控设备', unit: '台', purchasePrice: 1180, salePrice: 1650, safetyStock: 10, opening: 42, aliases: ['伺服'] },
  { code: 'SP-1016', name: '触摸屏', spec: 'HMI 7寸', category: '工控设备', unit: '台', purchasePrice: 760, salePrice: 1100, safetyStock: 15, opening: 66, aliases: ['HMI', '人机界面'] },
  { code: 'SP-1017', name: 'UPS电源', spec: '3KVA', category: '电气元件', unit: '台', purchasePrice: 1450, salePrice: 2100, safetyStock: 6, opening: 24, aliases: ['UPS', '不间断电源'] },
  { code: 'SP-1018', name: '接线端子', spec: 'UK-2.5', category: '电气元件', unit: '个', purchasePrice: 1.2, salePrice: 2.5, safetyStock: 800, opening: 5200, aliases: ['端子'] },
  { code: 'SP-1019', name: 'LED指示灯', spec: '22mm/220V', category: '电气元件', unit: '个', purchasePrice: 3.5, salePrice: 6, safetyStock: 300, opening: 1800, aliases: ['指示灯'] },
  { code: 'SP-1020', name: '配电箱', spec: '600×800', category: '电气元件', unit: '台', purchasePrice: 260, salePrice: 420, safetyStock: 18, opening: 88, aliases: ['电箱'] },
];

const SUPPLIER_DEFS = [
  { name: '杭州华强电子有限公司', contact: '王建国', phone: '13857126842', city: '杭州', address: '杭州市余杭区文一西路 1288 号' },
  { name: '苏州精密工控设备有限公司', contact: '李明', phone: '13915537621', city: '苏州', address: '苏州市工业园区星湖街 328 号' },
  { name: '深圳市联创科技有限公司', contact: '张伟', phone: '13602548890', city: '深圳', address: '深圳市南山区科技园科苑路 15 号' },
  { name: '上海众合电气有限公司', contact: '周敏', phone: '13817654320', city: '上海', address: '上海市嘉定区安亭镇墨玉路 66 号' },
  { name: '宁波恒达线缆有限公司', contact: '陈刚', phone: '13757468812', city: '宁波', address: '宁波市鄞州区姜山镇工业园' },
  { name: '广州智造供应链有限公司', contact: '刘洋', phone: '13570392218', city: '广州', address: '广州市黄埔区科学大道 182 号' },
];

const CUSTOMER_DEFS = [
  { name: '浙江中控智能工程有限公司', contact: '孙浩', phone: '13805718866', city: '杭州', address: '杭州市滨江区江陵路 88 号' },
  { name: '杭州安泰弱电工程有限公司', contact: '吴倩', phone: '13957106632', city: '杭州', address: '杭州市拱墅区莫干山路 972 号' },
  { name: '上海鼎信自动化科技有限公司', contact: '赵磊', phone: '13701886677', city: '上海', address: '上海市闵行区都会路 2059 号' },
  { name: '江苏智联楼宇工程有限公司', contact: '钱峰', phone: '13951668871', city: '南京', address: '南京市建邺区江东中路 289 号' },
  { name: '宁波甬安智能科技有限公司', contact: '周浩', phone: '13738886021', city: '宁波', address: '宁波市高新区扬帆路 999 号' },
  { name: '合肥创达机电有限公司', contact: '李静', phone: '13855196642', city: '合肥', address: '合肥市蜀山区望江西路 800 号' },
  { name: '苏州华瑞建设有限公司', contact: '徐明', phone: '13962187735', city: '苏州', address: '苏州市姑苏区干将东路 666 号' },
  { name: '绍兴上虞城建安装有限公司', contact: '陈亮', phone: '13857592210', city: '绍兴', address: '绍兴市上虞区市民大道 668 号' },
  { name: '嘉兴南湖数字科技有限公司', contact: '沈佳', phone: '13757368809', city: '嘉兴', address: '嘉兴市南湖区亚太路 705 号' },
  { name: '湖州吴兴智能工程有限公司', contact: '杨帆', phone: '13705726631', city: '湖州', address: '湖州市吴兴区太湖路 1188 号' },
];

const PARTNER_SUFFIX = /(股份有限公司|有限责任公司|有限公司|集团有限公司|集团|公司|商行|经营部)$/;
const CITY_PREFIX = /^(杭州|苏州|深圳|上海|宁波|广州|浙江|江苏|安徽|合肥|绍兴|嘉兴|湖州|南京)/;

function partnerAliases(name) {
  const set = new Set([name]);
  const noSuffix = name.replace(PARTNER_SUFFIX, '');
  set.add(noSuffix);
  const noCity = noSuffix.replace(CITY_PREFIX, '');
  if (noCity.length >= 2) set.add(noCity);
  const noIndustry = noCity.replace(/(电子|科技|电气|智能|工控设备|线缆|供应链|自动化|楼宇工程|建设工程|机电|数字科技)$/g, '');
  if (noIndustry.length >= 2) set.add(noIndustry);
  return [...set];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildDemo() {
  const rnd = mulberry32(20261109);
  const randInt = (min, max) => Math.floor(rnd() * (max - min + 1)) + min;
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const chance = (p) => rnd() < p;
  const now = new Date();
  const todayStr = fmtDate(now);

  const state = {
    meta: {
      version: 2,
      seq: 1000,
      createdAt: beijingISO(),
      seededAt: beijingISO(),
      seedVersion: 2,
    },
    settings: baseSettings(),
    warehouses: [WAREHOUSE],
    items: [],
    partners: [],
    purchases: [],
    sales: [],
    orders: [],
    receipts: [],
    payments: [],
    invoices: [],
    serviceSettlements: [],
    stockMoves: [],
    serials: [],
    auth: null,
    onboarding: { done: false, acceptedAt: '', version: 1 },
  };

  const nextId = (prefix) => {
    state.meta.seq += 1;
    return `${prefix}_${state.meta.seq}`;
  };
  const counters = {};
  const nextNo = (prefix, date) => {
    const ym = date.slice(0, 7).replace('-', '');
    const key = prefix + ym;
    counters[key] = (counters[key] || 0) + 1;
    return `${prefix}${ym}${String(counters[key]).padStart(3, '0')}`;
  };
  const stamp = (date, hour, minute) => `${date}T${pad(hour)}:${pad(minute)}:00`;

  // 商品
  state.items = ITEM_DEFS.map((d) => ({
    id: nextId('it'),
    code: d.code,
    name: d.name,
    spec: d.spec,
    category: d.category,
    unit: d.unit,
    purchasePrice: d.purchasePrice,
    salePrice: d.salePrice,
    safetyStock: d.safetyStock,
    stock: 0,
    aliases: d.aliases,
    createdAt: todayStr,
    note: '',
  }));

  // 往来单位
  const makePartner = (d, type, idx) => ({
    id: nextId('pt'),
    code: `${type === 'customer' ? 'KH' : 'GYS'}-${String(idx + 1).padStart(3, '0')}`,
    name: d.name,
    type,
    contact: d.contact,
    phone: d.phone,
    address: d.address,
    city: d.city,
    taxNo: '',
    creditLimit: type === 'customer' ? randInt(8, 30) * 10000 : 0,
    aliases: partnerAliases(d.name),
    note: '',
    createdAt: todayStr,
  });
  state.partners = [
    ...SUPPLIER_DEFS.map((d, i) => makePartner(d, 'supplier', i)),
    ...CUSTOMER_DEFS.map((d, i) => makePartner(d, 'customer', i)),
  ];

  // 期初库存
  const openDateObj = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const openDate = fmtDate(openDateObj);
  for (const item of state.items) {
    const def = ITEM_DEFS.find((d) => d.code === item.code);
    item.stock = def.opening;
    state.stockMoves.push({
      id: nextId('sm'),
      date: openDate,
      itemId: item.id,
      type: 'opening',
      qty: def.opening,
      refNo: '期初库存',
      refId: '',
      partnerId: '',
      partnerName: '',
      createdAt: stamp(openDate, 8, 30),
      note: '系统初始化期初库存',
    });
  }

  const applyMove = (date, item, qty, type, doc) => {
    item.stock = round(item.stock + qty, 3);
    state.stockMoves.push({
      id: nextId('sm'),
      date,
      itemId: item.id,
      type,
      qty: round(qty, 3),
      refNo: doc.no,
      refId: doc.id,
      partnerId: doc.supplierId || doc.customerId || '',
      partnerName: doc.supplierName || doc.customerName || '',
      createdAt: doc.createdAt,
      note: '',
    });
  };

  const buildLines = (kind, count, priceMode) => {
    const lines = [];
    const used = new Set();
    for (let i = 0; i < count; i++) {
      let item = pick(state.items);
      let guard = 0;
      while (used.has(item.id) && guard++ < 20) item = pick(state.items);
      used.add(item.id);
      const base = kind === 'sale' ? item.salePrice : item.purchasePrice;
      const factor = priceMode === 'sale' ? 0.95 + rnd() * 0.05 : 0.97 + rnd() * 0.05;
      const price = round(base * factor, 2);
      let qty;
      if (kind === 'sale') {
        qty = item.purchasePrice > 800 ? randInt(1, 5) : randInt(3, 16);
      } else {
        qty = item.purchasePrice > 800 ? randInt(2, 8) : randInt(10, 60);
      }
      if (kind === 'sale' && item.stock < qty) {
        qty = Math.floor(item.stock);
        if (qty <= 0) continue;
      }
      lines.push({
        itemId: item.id,
        name: item.name,
        spec: item.spec,
        unit: item.unit,
        qty,
        price,
        amount: round(qty * price),
      });
    }
    return lines;
  };

  const makePurchase = (date, supplier, status, hour) => {
    const lines = buildLines('purchase', randInt(1, 3), 'purchase');
    if (!lines.length) return null;
    const amount = round(lines.reduce((s, l) => s + l.amount, 0));
    const doc = {
      id: nextId('cg'),
      no: nextNo('CG', date),
      date,
      supplierId: supplier.id,
      supplierName: supplier.name,
      warehouseId: WAREHOUSE.id,
      lines,
      amount,
      taxRate: 13,
      taxAmount: round(amount - amount / 1.13),
      total: amount,
      status,
      remark: status === 'draft' ? '待补充采购合同附件' : '',
      createdAt: stamp(date, hour || randInt(9, 17), randInt(0, 59)),
      approvedAt: status === 'approved' ? stamp(date, 18, 0) : '',
      paidAmount: 0,
      invoicedAmount: 0,
    };
    state.purchases.push(doc);
    if (status === 'approved') {
      for (const line of lines) {
        const item = state.items.find((it) => it.id === line.itemId);
        applyMove(date, item, line.qty, 'purchase', doc);
      }
    }
    return doc;
  };

  const makeSale = (date, customer, status, hour) => {
    const lines = buildLines('sale', randInt(1, 3), 'sale');
    if (!lines.length) return null;
    const amount = round(lines.reduce((s, l) => s + l.amount, 0));
    const cost = round(
      lines.reduce((s, l) => {
        const item = state.items.find((it) => it.id === l.itemId);
        return s + l.qty * (item ? item.purchasePrice : 0);
      }, 0)
    );
    const doc = {
      id: nextId('xs'),
      no: nextNo('XS', date),
      date,
      customerId: customer.id,
      customerName: customer.name,
      warehouseId: WAREHOUSE.id,
      lines,
      amount,
      taxRate: 13,
      taxAmount: round(amount - amount / 1.13),
      total: amount,
      costAmount: cost,
      grossProfit: round(amount - cost),
      status,
      remark: '',
      createdAt: stamp(date, hour || randInt(9, 17), randInt(0, 59)),
      approvedAt: status === 'approved' ? stamp(date, 18, 30) : '',
      receivedAmount: 0,
      invoicedAmount: 0,
    };
    state.sales.push(doc);
    if (status === 'approved') {
      for (const line of lines) {
        const item = state.items.find((it) => it.id === line.itemId);
        applyMove(date, item, -line.qty, 'sale', doc);
      }
    }
    return doc;
  };

  // 近 6 个月业务数据
  for (let offset = 5; offset >= 0; offset--) {
    const monthDate = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    const maxDay = offset === 0 ? now.getDate() : new Date(now.getFullYear(), now.getMonth() - offset + 1, 0).getDate();
    const purchaseCount = offset === 0 ? 3 : randInt(3, 5);
    const saleCount = offset === 0 ? 4 : randInt(5, 8);

    for (let i = 0; i < purchaseCount; i++) {
      const day = randInt(1, Math.max(3, maxDay - 1));
      const date = fmtDate(new Date(monthDate.getFullYear(), monthDate.getMonth(), day));
      const status = offset === 0 && i === purchaseCount - 1 ? 'draft' : 'approved';
      makePurchase(date, pick(state.partners.filter((p) => p.type === 'supplier')), status);
    }
    for (let i = 0; i < saleCount; i++) {
      const day = randInt(1, maxDay);
      const date = fmtDate(new Date(monthDate.getFullYear(), monthDate.getMonth(), day));
      const status = offset === 0 && i === saleCount - 1 ? 'draft' : 'approved';
      makeSale(date, pick(state.partners.filter((p) => p.type === 'customer')), status);
    }
  }

  // 补两张待处理草稿，方便演示待办
  makeSale(todayStr, state.partners.filter((p) => p.type === 'customer')[0], 'draft', 9);
  makePurchase(todayStr, state.partners.filter((p) => p.type === 'supplier')[1], 'draft', 10);

  // 收款、付款：按单据日期自动分配
  const approvedSales = state.sales
    .filter((s) => s.status === 'approved')
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const sale of approvedSales) {
    if (!chance(0.72)) continue;
    const full = chance(0.55);
    const amount = full ? sale.total : round(sale.total * (0.3 + rnd() * 0.4));
    if (amount <= 0) continue;
    let offsetDays = randInt(1, 14);
    let date = addDays(sale.date, offsetDays);
    if (date > todayStr) date = todayStr;
    const receipt = {
      id: nextId('sk'),
      no: nextNo('SK', date),
      date,
      partnerId: sale.customerId,
      partnerName: sale.customerName,
      amount: round(amount),
      method: pick(['银行转账', '银行转账', '承兑汇票', '支付宝', '微信收款']),
      account: '招商银行 · 8866',
      allocations: [{ billId: sale.id, billNo: sale.no, amount: round(amount) }],
      allocated: round(amount),
      unallocated: 0,
      remark: '销售货款',
      createdAt: stamp(date, 15, randInt(0, 59)),
    };
    sale.receivedAmount = round((sale.receivedAmount || 0) + amount);
    state.receipts.push(receipt);
  }

  const approvedPurchases = state.purchases
    .filter((p) => p.status === 'approved')
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const purchase of approvedPurchases) {
    if (!chance(0.7)) continue;
    const full = chance(0.6);
    const amount = full ? purchase.total : round(purchase.total * (0.35 + rnd() * 0.4));
    if (amount <= 0) continue;
    let date = addDays(purchase.date, randInt(1, 12));
    if (date > todayStr) date = todayStr;
    const payment = {
      id: nextId('fk'),
      no: nextNo('FK', date),
      date,
      partnerId: purchase.supplierId,
      partnerName: purchase.supplierName,
      amount: round(amount),
      method: pick(['银行转账', '银行转账', '承兑汇票', '现金']),
      account: '招商银行 · 8866',
      allocations: [{ billId: purchase.id, billNo: purchase.no, amount: round(amount) }],
      allocated: round(amount),
      unallocated: 0,
      remark: '采购货款',
      createdAt: stamp(date, 14, randInt(0, 59)),
    };
    purchase.paidAmount = round((purchase.paidAmount || 0) + amount);
    state.payments.push(payment);
  }

  // 发票
  let invoiceSeq = 0;
  const makeInvoice = (doc, type) => {
    if (doc.invoicedAmount > 0 || doc.total <= 0) return;
    let date = addDays(doc.date, randInt(0, 6));
    if (date > todayStr) date = todayStr;
    invoiceSeq += 1;
    const inv = {
      id: nextId('fp'),
      no: nextNo(type === 'sales' ? 'FPX' : 'FPJ', date),
      invoiceNo: String(33000000 + invoiceSeq),
      type,
      date,
      partnerId: type === 'sales' ? doc.customerId : doc.supplierId,
      partnerName: type === 'sales' ? doc.customerName : doc.supplierName,
      billIds: [doc.id],
      allocations: [{ billId: doc.id, billNo: doc.no, amount: doc.total }],
      amount: doc.total,
      taxRate: 13,
      taxAmount: round(doc.total - doc.total / 1.13),
      status: 'issued',
      remark: '',
      createdAt: stamp(date, 16, randInt(0, 59)),
    };
    doc.invoicedAmount = doc.total;
    state.invoices.push(inv);
  };
  for (const sale of approvedSales) {
    if (chance(0.68)) makeInvoice(sale, 'sales');
  }
  for (const purchase of approvedPurchases) {
    if (chance(0.6)) makeInvoice(purchase, 'purchase');
  }

  // 让部分商品处于库存预警状态，便于演示
  const lowTargets = ['SP-1007', 'SP-1015', 'SP-1017'];
  for (const code of lowTargets) {
    const item = state.items.find((i) => i.code === code);
    if (!item) continue;
    const delta = item.stock - Math.max(0, item.safetyStock - randInt(1, 5));
    if (delta > 0) {
      item.stock = round(item.stock - delta, 3);
      state.stockMoves.push({
        id: nextId('sm'),
        date: todayStr,
        itemId: item.id,
        type: 'adjust',
        qty: -delta,
        refNo: '库存校准',
        refId: '',
        partnerId: '',
        partnerName: '',
        createdAt: stamp(todayStr, 8, 10),
        note: '演示用库存校准',
      });
    }
  }

  return state;
}

/**
 * 正式账套：只保留公司信息、角色和默认仓库，所有业务与基础资料为空。
 * 首次使用需先建立商品、客户/供应商，再开单。
 */
function buildBlank() {
  const now = new Date();
  return {
    meta: {
      version: 2,
      seq: 1000,
      createdAt: beijingISO(now),
      seededAt: beijingISO(now),
      seedVersion: 2,
    },
    settings: baseSettings(),
    warehouses: [{ ...WAREHOUSE }],
    items: [],
    partners: [],
    purchases: [],
    sales: [],
    orders: [],
    receipts: [],
    payments: [],
    invoices: [],
    serviceSettlements: [],
    stockMoves: [],
    serials: [],
    auth: null,
    onboarding: { done: false, acceptedAt: '', version: 1 },
  };
}

function build() {
  return buildBlank();
}

module.exports = { build, buildBlank, buildDemo, partnerAliases, ITEM_DEFS };
