'use strict';

const store = require('./store');
const service = require('./service');
const ai = require('./ai');
const { today, round, daysBetween, monthStart, fmtDate } = require('./util');

const PENDING_TTL = 30 * 60 * 1000;

function compact(s) {
  return String(s || '').replace(/\s+/g, '');
}

function money(n) {
  return `¥${Number(n || 0).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function qty(n) {
  return Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 3 });
}

function pct(n) {
  if (n == null) return '—';
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
}

function sum(list, fn) {
  return list.reduce((s, x) => s + (Number(fn(x)) || 0), 0);
}

function partnerAliases(p) {
  const set = new Set([p.name, ...(p.aliases || [])]);
  const noSuffix = p.name.replace(/(股份有限公司|有限责任公司|有限公司|集团有限公司|集团|公司|商行|经营部)$/g, '');
  set.add(noSuffix);
  const noCity = noSuffix.replace(/^(杭州|苏州|深圳|上海|宁波|广州|浙江|江苏|安徽|合肥|绍兴|嘉兴|湖州|南京)/, '');
  if (noCity.length >= 2) set.add(noCity);
  // 允许用户只叫前几个字，例如「浙江中控」「杭州安泰」。
  // 至少 4 个字，避免「杭州」这类地域词误匹配多家单位。
  for (const base of [noSuffix, noCity]) {
    for (let i = 4; i < base.length; i += 1) set.add(base.slice(0, i));
  }
  return [...set].filter((a) => a && a.length >= 2);
}

// 纯通用英文词不作为型号别名，避免「AC / PoE / Pro」误匹配一堆商品
const GENERIC_MODEL = new Set([
  'pro', 'plus', 'max', 'mini', 'se', 'lite', 'poe', 'ac', 'dc', 'ip', 'usb', 'hdmi',
  'led', 'lcd', 'wifi', 'lan', 'wan', 'ap', 'pc', 'ok', 'new', 'old', 'tv', 'hd',
]);

function itemAliases(item) {
  const set = new Set([item.name, item.code, ...(item.aliases || [])]);
  const name = String(item.name || '');
  // 型号片段：Y3s / G2pro / X3W / MS03K / D2，用户往往只说型号
  for (const m of name.match(/[A-Za-z]+[A-Za-z0-9-]*/g) || []) {
    if (m.length < 2) continue;
    if (!/\d/.test(m) && m.length < 3) continue;
    if (GENERIC_MODEL.has(m.toLowerCase())) continue;
    set.add(m);
  }
  // 去掉「(带门铃刷卡)」这类说明后的主名
  const main = name.replace(/[（(][^（）()]*[)）]/g, '').trim();
  if (main.length >= 3 && main !== name) set.add(main);
  return [...set].filter((a) => a && a.length >= 2);
}

function partnerHasRole(p, role) {
  const roles = Array.isArray(p.roles) && p.roles.length ? p.roles : p.type === 'both' ? ['customer', 'supplier'] : [p.type];
  return roles.includes(role);
}

function findPartner(text, type) {
  const state = store.get();
  const list = state.partners.filter((p) => partnerHasRole(p, type));
  let best = null;
  let bestScore = 0;
  for (const p of list) {
    for (const alias of partnerAliases(p)) {
      if (text.includes(alias) && alias.length > bestScore) {
        best = p;
        bestScore = alias.length;
      }
    }
  }
  return best;
}

function findPartnerBest(text) {
  const state = store.get();
  let best = null;
  let bestLen = 0;
  for (const p of state.partners) {
    for (const a of partnerAliases(p)) {
      if (text.includes(a) && a.length > bestLen) {
        best = p;
        bestLen = a.length;
      }
    }
  }
  return best;
}

/** 把「德广科技有限公司」「杭州德广电子有限公司」都归一成「德广」，用于简称匹配 */
function companyCore(name) {
  let s = String(name || '').replace(/[（(][^）)]*[)）]/g, '').trim();
  for (let i = 0; i < 2; i += 1) {
    s = s
      .replace(/(股份有限公司|有限责任公司|有限公司|集团有限公司|集团|公司|商行|经营部|工作室|服务中心)$/g, '')
      .replace(/(科技|电子|智能|网络|信息|实业|贸易|设备|技术|工程|材料|机电|自动化|安防|数码|软件)$/g, '')
      .replace(
        /^(中国|浙江|江苏|安徽|广东|山东|河南|河北|福建|四川|湖北|湖南|北京|上海|天津|重庆|杭州|苏州|深圳|宁波|广州|南京|合肥|绍兴|嘉兴|湖州|无锡|常州|东莞|厦门|青岛|郑州|长沙|武汉|成都|西安)/,
        ''
      );
  }
  return s.replace(/[\s·—-]/g, '').trim();
}

/** 先用别名精确找，找不到再用「公司核心词」模糊找（德广科技 → 杭州德广电子） */
function findPartnerLoose(text, type) {
  const exact = findPartner(text, type);
  if (exact) return exact;
  const state = store.get();
  const list = state.partners.filter((p) => partnerHasRole(p, type));
  const t = String(text || '');
  const cores = [];
  const core = companyCore(t);
  if (core.length >= 2) cores.push(core);
  const STOP = new Set(['联系人', '联系电话', '联系', '电话', '手机', '地址', '税号', '信用', '额度', '信息', '资料', '档案', '查询', '多少', '什么', '公司', '有限', '科技', '电子', '智能', '网络', '集团', '开户', '行号']);
  for (const m of t.match(/[\u4e00-\u9fa5A-Za-z0-9]{2,}/g) || []) {
    const c = companyCore(m);
    if (c.length >= 2) cores.push(c);
    // 中文 2~4 字滑窗，覆盖「浙江中控」这类简称
    for (const cn of m.match(/[\u4e00-\u9fa5]+/g) || []) {
      for (let len = 4; len >= 2; len -= 1) {
        for (let i = 0; i + len <= cn.length; i += 1) {
          const piece = cn.slice(i, i + len);
          if (!STOP.has(piece)) cores.push(piece);
        }
      }
    }
  }
  cores.sort((a, b) => b.length - a.length);
  let best = null;
  let bestLen = 0;
  for (const p of list) {
    const pc = companyCore(p.name);
    if (!pc) continue;
    for (const c of cores) {
      if (c === pc && pc.length >= bestLen) {
        best = p;
        bestLen = pc.length;
      } else if (c.length >= 2 && pc.includes(c) && c.length > bestLen) {
        best = p;
        bestLen = c.length;
      } else if (pc.length >= 2 && c.includes(pc) && pc.length > bestLen) {
        best = p;
        bestLen = pc.length;
      }
    }
  }
  return best;
}

function findAllPartners(text, type) {
  const state = store.get();
  const list = state.partners.filter((p) => partnerHasRole(p, type));
  const hits = [];
  for (const p of list) {
    let score = 0;
    for (const alias of partnerAliases(p)) {
      if (text.includes(alias)) score = Math.max(score, alias.length);
    }
    if (score) hits.push({ partner: p, score });
  }
  return hits.sort((a, b) => b.score - a.score).map((h) => h.partner);
}

function findItemByText(text) {
  const state = store.get();
  let best = null;
  let bestScore = 0;
  for (const item of state.items) {
    for (const alias of itemAliases(item)) {
      const idx = text.indexOf(alias);
      if (idx >= 0 && alias.length > bestScore) {
        best = item;
        bestScore = alias.length;
      }
    }
  }
  return best;
}

function findAllItems(text) {
  const state = store.get();
  const hits = [];
  for (const item of state.items) {
    let best = null;
    for (const alias of itemAliases(item)) {
      const idx = text.indexOf(alias);
      if (idx >= 0 && (!best || alias.length > best.alias.length)) best = { idx, alias };
    }
    if (best) hits.push({ item, idx: best.idx, len: best.alias.length });
  }
  // 长匹配优先：避免「魔点G2pro」同时把「魔点G2 MD5004A」也算进来
  hits.sort((a, b) => b.len - a.len || a.idx - b.idx);
  const kept = [];
  for (const h of hits) {
    const covered = kept.some(
      (k) => k.item.id !== h.item.id && h.idx >= k.idx && h.idx + h.len <= k.idx + k.len
    );
    if (!covered) kept.push(h);
  }
  kept.sort((a, b) => a.idx - b.idx);
  const uniq = [];
  for (const h of kept) if (!uniq.some((x) => x.item.id === h.item.id)) uniq.push(h);
  return uniq;
}

function stripDocNos(text) {
  return text.replace(/(?:CG|XS|SK|FK|FPX|FPJ)\d{6,}/gi, '');
}

/* v2.0 中文数字识别：把「两台」「二十个」「单价 六百八」转成阿拉伯数字，
   只在「中文数字 + 量词/价格词」的明确场景替换，避免把「一般」「十分」误判成数字。 */
const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 贰: 2, 三: 3, 叁: 3, 四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9 };
const CN_UNIT = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
const CN_CHARS = '零〇一壹二两贰三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟';

function cnToNumber(str) {
  let total = 0;
  let cur = 0;
  let seen = false;
  for (const ch of String(str)) {
    if (CN_DIGIT[ch] != null) {
      cur = CN_DIGIT[ch];
      seen = true;
    } else if (CN_UNIT[ch]) {
      total += (cur || 1) * CN_UNIT[ch];
      cur = 0;
      seen = true;
    } else {
      return null;
    }
  }
  return seen ? total + cur : null;
}

function normalizeCnNumbers(text) {
  const numRe = new RegExp(`([${CN_CHARS}]{1,6})(?=\\s*(?:台|个|件|套|只|箱|包|米|卷|张|块|元|支|条|片|组|对|批|公斤|千克|kg|KG))`, 'g');
  let out = String(text).replace(numRe, (m) => {
    const v = cnToNumber(m);
    return v == null ? m : String(v);
  });
  // 价格词后面的中文数字（可能没有量词），例如「单价 六百八」
  const priceCn = new RegExp(`((?:单价|进价|售价|价格|价)\\s*[:：]?\\s*)([${CN_CHARS}]{1,6})`, 'g');
  out = out.replace(priceCn, (m, prefix, num) => {
    const v = cnToNumber(num);
    return v == null ? m : prefix + String(v);
  });
  return out;
}

function extractLines(text, kind) {
  const hits = findAllItems(text);
  if (!hits.length) return [];
  const lines = [];
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const end = i + 1 < hits.length ? hits[i + 1].idx : text.length;
    let segment = normalizeCnNumbers(text.slice(hit.idx + hit.len, end));
    const priceMatch = segment.match(/(?:单价|进价|售价|价格|价)\s*[:：]?\s*[¥￥]?\s*(\d+(?:\.\d+)?)/);
    let price = priceMatch ? Number(priceMatch[1]) : null;
    if (priceMatch) segment = segment.replace(priceMatch[0], '');

    const nums = [...segment.matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
    const q = nums.find((n) => n > 0);
    if (!q) continue;
    if (price == null) {
      const rest = nums.filter((n) => n !== q);
      if (rest.length) price = rest[0];
    }
    const item = hit.item;
    const priceDefault = price == null;
    const finalPrice = price == null ? (kind === 'purchase' ? item.purchasePrice : item.salePrice) : price;
    lines.push({
      itemId: item.id,
      name: item.name,
      spec: item.spec,
      unit: item.unit,
      qty: round(q, 3),
      price: round(finalPrice),
      amount: round(q * finalPrice),
      priceDefault,
    });
  }
  return lines;
}

function extractAmount(text) {
  const cleaned = stripDocNos(text).replace(/[¥￥]/g, '');
  const labeled = cleaned.match(/(?:金额|货款|价税合计|开票金额|收款|付款|支付|收到|付给)\s*[:：]?\s*(\d+(?:\.\d+)?)/);
  if (labeled) return Number(labeled[1]);
  const ms = [...cleaned.matchAll(/(\d+(?:\.\d+)?)\s*(?:元|块)?/g)].map((m) => Number(m[1]));
  const filtered = ms.filter((n) => n >= 0.01);
  return filtered.length ? filtered[filtered.length - 1] : null;
}

function extractMethod(text) {
  if (/微信/.test(text)) return '微信收款';
  if (/支付宝/.test(text)) return '支付宝';
  if (/承兑/.test(text)) return '承兑汇票';
  if (/现金/.test(text)) return '现金';
  return '银行转账';
}

function typeText(type) {
  return type === 'purchase' ? '进货单' : '出货单';
}

function docCard(doc, type) {
  const isPurchase = type === 'purchase';
  const partnerName = isPurchase ? doc.supplierName : doc.customerName;
  return {
    type: 'doc',
    title: `${typeText(type)} · ${doc.no}`,
    subtitle: isPurchase ? '进货入库' : '销售出库',
    fields: [
      [isPurchase ? '供应商' : '客户', partnerName],
      ['单据日期', doc.date],
      ['计价方式', `${doc.priceModeText || '含税价'} · ${doc.taxRate}%`],
      ['状态', doc.status === 'approved' ? (isPurchase ? '已入库' : '已出库') : '待审核'],
      ['不含税 / 税额', `${money(doc.netAmount)} / ${money(doc.taxAmount)}`],
      isPurchase
        ? ['税额净收益', money(doc.taxProfitNet)]
        : ['毛利 / 毛利率', `${money(doc.grossProfit)} / ${Number(doc.grossMargin || 0).toFixed(1)}%`],
      ['商品项数', `${doc.lines.length} 项`],
    ],
    lines: doc.lines.map((l) => ({
      name: l.name,
      spec: l.spec,
      qty: l.qty,
      unit: l.unit,
      price: l.price,
      amount: l.amount,
    })),
    totalLabel: '价税合计',
    total: doc.total,
    note: doc.remark || '',
  };
}

function previewCard(type, payload, partner, lines) {
  const isPurchase = type === 'purchase';
  const rate = Number(payload.taxRate) || 13;
  const mode = payload.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive';
  const entered = round(sum(lines, (l) => l.amount));
  const net = mode === 'taxExclusive' ? entered : round(entered / (1 + rate / 100));
  const tax = round((mode === 'taxExclusive' ? net * (1 + rate / 100) : entered) - net);
  return {
    type: 'doc',
    title: isPurchase ? '进货单预览' : '出货单预览',
    subtitle: isPurchase ? '确认为待审核草稿 · 审核后入库' : '确认为待审核草稿 · 审核后出库',
    fields: [
      [isPurchase ? '供应商' : '客户', partner.name],
      ['单据日期', payload.date],
      ['计价方式', `${mode === 'taxExclusive' ? '不含税价' : '含税价'} · ${rate}%`],
      ['商品项数', `${lines.length} 项`],
      ['默认单价', lines.some((l) => l.priceDefault) ? '部分商品按资料价' : '已按你的报价'],
      ['不含税 / 税额', `${money(net)} / ${money(tax)}`],
    ],
    lines: lines.map((l) => ({
      name: l.name,
      spec: l.spec,
      qty: l.qty,
      unit: l.unit,
      price: l.price,
      amount: mode === 'taxExclusive' ? round(l.amount * (1 + rate / 100)) : l.amount,
    })),
    totalLabel: '价税合计',
    total: round(mode === 'taxExclusive' ? net * (1 + rate / 100) : entered),
    note: '数据确认无误后点击「确认执行」',
  };
}


/* v2.3.2 AI 开单预览可编辑：从 payload 还原完整明细，并校验合并修改 */
function partnerRolesOf(p) {
  return Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type];
}

function editLinesFromPayload(payload) {
  const state = store.get();
  const rows = Array.isArray(payload && payload.lines) ? payload.lines : [];
  return rows
    .map((l) => {
      const item = state.items.find((i) => i.id === l.itemId);
      if (!item) return null;
      const own = String(l.spec == null ? '' : l.spec).trim();
      return {
        itemId: item.id,
        name: item.name,
        spec: own || String(item.spec || ''),
        unit: String(item.unit || ''),
        qty: Number(l.qty) || 0,
        price: Number(l.price) || 0,
      };
    })
    .filter(Boolean);
}

function docEditData(type, payload) {
  const id = type === 'purchase' ? payload.supplierId : payload.customerId;
  const partner = store.get().partners.find((p) => p.id === id);
  return {
    kind: type,
    partnerId: partner ? partner.id : '',
    partnerName: partner ? partner.name : '',
    date: payload.date,
    taxRate: Number(payload.taxRate) || 13,
    priceMode: payload.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive',
    remark: String(payload.remark || ''),
    lines: editLinesFromPayload(payload),
  };
}

/** 校验前端提交的预览修改，返回新的 edit 快照、payload 与摘要；不做任何写库。 */
function applyDocPatch(type, payload, patch) {
  const docType = type === 'create_sale' ? 'sale' : type === 'create_purchase' ? 'purchase' : type;
  if (docType !== 'purchase' && docType !== 'sale') throw new Error('这个操作不支持修改');
  const isPurchase = docType === 'purchase';
  const next = docEditData(docType, payload);
  const p = patch && typeof patch === 'object' ? patch : {};

  if (p.partnerId != null && String(p.partnerId) !== next.partnerId) {
    const partner = store.get().partners.find((x) => x.id === String(p.partnerId));
    if (!partner) throw new Error('请选择有效的往来单位');
    if (!partnerRolesOf(partner).includes(isPurchase ? 'supplier' : 'customer')) {
      throw new Error(isPurchase ? '所选单位不是供应商' : '所选单位不是客户');
    }
    next.partnerId = partner.id;
    next.partnerName = partner.name;
  }
  if (p.date != null) {
    const d = String(p.date).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('日期格式不正确，应为 YYYY-MM-DD');
    next.date = d;
  }
  if (p.taxRate != null) {
    const rate = Number(p.taxRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('税率应在 0 到 100 之间');
    next.taxRate = rate;
  }
  if (p.priceMode != null) {
    if (p.priceMode !== 'taxInclusive' && p.priceMode !== 'taxExclusive') throw new Error('计价方式不正确');
    next.priceMode = p.priceMode;
  }
  if (p.remark != null) next.remark = String(p.remark).slice(0, 200);

  if (p.lines != null) {
    if (!Array.isArray(p.lines) || !p.lines.length) throw new Error('至少保留一行商品明细');
    if (p.lines.length > 50) throw new Error('一次最多 50 行商品明细');
    next.lines = p.lines.map((raw, idx) => {
      const item = store.get().items.find((i) => i.id === String((raw && raw.itemId) || ''));
      if (!item) throw new Error(`第 ${idx + 1} 行的商品不存在`);
      const qty = Number(raw.qty);
      const price = Number(raw.price);
      if (!Number.isFinite(qty) || qty <= 0) throw new Error(`「${item.name}」的数量必须大于 0`);
      if (!Number.isFinite(price) || price < 0) throw new Error(`「${item.name}」的单价不正确`);
      return {
        itemId: item.id,
        name: item.name,
        spec: String(raw.spec == null ? '' : raw.spec).trim().slice(0, 120),
        unit: String(item.unit || ''),
        qty: round(qty, 3),
        price: round(price),
      };
    });
  }

  const newPayload = {
    ...payload,
    [isPurchase ? 'supplierId' : 'customerId']: next.partnerId,
    date: next.date,
    taxRate: next.taxRate,
    priceMode: next.priceMode,
    remark: next.remark,
    lines: next.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, price: l.price, spec: l.spec })),
  };
  const entered = round(sum(next.lines, (l) => round(l.qty * l.price)));
  const total = next.priceMode === 'taxExclusive' ? round(entered * (1 + next.taxRate / 100)) : entered;
  return {
    edit: next,
    payload: newPayload,
    summary: `${typeText(docType)} ${next.partnerName} ${money(total)}`,
  };
}

function dataEntry(kind, label, payload, note) {
  return { kind, label, payload: payload || {}, note: note || '' };
}

function createChat() {
  const pending = new Map();

  function remember(type, payload, summary) {
    const id = `pd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    pending.set(id, { id, type, payload, summary, createdAt: Date.now() });
    // 清理过期待确认操作
    for (const [key, value] of pending) {
      if (Date.now() - value.createdAt > PENDING_TTL) pending.delete(key);
    }
    return id;
  }

  const suggestions = {
    default: ['本月销售情况', '库存预警', '最近单据', '应收款情况'],
    purchase: ['本月采购情况', '应付账款', '库存预警', '最近进货单'],
    sale: ['本月销售情况', '应收账款', '库存预警', '热销商品'],
    finance: ['应收款情况', '应付款情况', '本月收款', '本月付款'],
    invoice: ['本月开票情况', '待开票单据', '销项发票', '进项发票'],
  };

  function isBlank() {
    const state = store.get();
    return !state.items.length && !state.partners.length;
  }

  function quickSuggestions() {
    return [
      '新增客户：宁波启明智能，联系人 王工',
      '新增商品：智能网关 XG-200，单位 台，售价 980',
      '库存查询',
      '本月销售情况',
    ];
  }

  /* ------------------------- 查询 ------------------------- */

  /* ---------- 商品历史价格：从进货单/出货单明细取真实成交价，模型只负责问，不负责算 ---------- */
  function collectPriceRows(item) {
    const state = store.get();
    const rows = [];
    const push = (docs, kind) => {
      for (const d of docs || []) {
        if (!d || d.status === 'void') continue;
        for (const l of d.lines || []) {
          const same = l.itemId ? l.itemId === item.id : l.name === item.name;
          if (!same) continue;
          const rate = Number(d.taxRate) || Number(state.settings.taxRate) || 13;
          const p = Number(l.price) || 0;
          const exclusive = d.priceMode === 'taxExclusive';
          rows.push({
            date: d.date || '',
            no: d.no || '',
            kind,
            partner: kind === 'purchase' ? d.supplierName || '' : d.customerName || '',
            qty: Number(l.qty) || 0,
            inc: exclusive ? round(p * (1 + rate / 100)) : round(p),
            net: exclusive ? round(p) : round(p / (1 + rate / 100)),
            amount: Number(l.amount) || 0,
            status: d.status === 'approved' ? (kind === 'purchase' ? '已入库' : '已出库') : '待审核',
          });
        }
      }
    };
    push(state.purchases, 'purchase');
    push(state.sales, 'sale');
    rows.sort((a, b) => `${b.date}`.localeCompare(`${a.date}`) || `${b.no}`.localeCompare(`${a.no}`));
    return rows;
  }

  function itemPriceAnswer(text, priceType) {
    const hits = findAllItems(text).sort((a, b) => b.len - a.len);
    const items = [];
    for (const h of hits) {
      if (!items.some((x) => x.id === h.item.id)) items.push(h.item);
    }
    const targets = items.slice(0, 2);

    if (!targets.length) {
      const kw = compact(text).replace(
        /(进货价|采购价|进价|售价|卖价|销售价|成交价|价格|报价|多少钱|什么价|上次|最近|历史|所有|罗列|列出|看看|查一下|查查|请问|帮我|我想|知道|是多少|多少|的|呢|吗|？|\?)/g,
        ''
      );
      return {
        text: kw
          ? `账套里没找到和「${kw}」对应的商品。把型号说全一点（例如 Y3s 星光摄像头），或者它还没建档。`
          : '要查哪个商品的进货价？把型号或名称说给我，比如「Y3s 的进货价是多少」。',
        cards: [],
        suggestions: suggestions.default,
      };
    }

    const cards = [];
    const lines = [];
    const prepared = targets.map((item) => ({ item, rows: collectPriceRows(item) }));
    // 有记录的优先展示；全部都没记录时才逐个说明
    const withData = prepared.filter((p) => p.rows.length > 0);
    const shown = withData.length ? withData : prepared;
    const purchaseCount = (store.get().purchases || []).filter((d) => d && d.status !== 'void').length;
    // 「卖多少钱」优先看销售价，其余默认看进货价
    const wantSell = priceType === 'sell' || /(售价|卖价|销售价|出货价|卖多少|卖多少钱|卖出)/.test(text);

    for (const { item, rows } of shown) {
      const buys = rows.filter((r) => r.kind === 'purchase');
      const sells = rows.filter((r) => r.kind === 'sale');
      const label = item.spec && !item.name.includes(item.spec) ? `${item.name} ${item.spec}` : item.name;

      const primary = wantSell && sells.length ? sells : buys;
      const approved = primary.filter((r) => r.status === (primary === sells ? '已出库' : '已入库'));
      const stat = approved.length ? approved : primary;

      if (!stat.length) {
        const other = primary === buys ? sells : buys;
        const otherNote = other.length
          ? `有 ${other.length} 笔${primary === buys ? '出货' : '进货'}记录，最近一次单价 ${money(
              other[0].inc
            )}（${other[0].date}）。`
          : '';
        lines.push(
          `${label}：账套里 ${purchaseCount} 张进货单没有它的成交记录。${otherNote}商品资料参考进价 ${money(
            item.purchasePrice
          )}、售价 ${money(item.salePrice)}、库存 ${qty(item.stock)} ${
            item.unit || ''
          }。如果确实进过货，可能是历史库存导入、或单据里没有关联到该商品档案。`
        );
        continue;
      }

      const isSell = primary === sells;
      const kindName = isSell ? '出货' : '进货';
      const latest = stat[0];
      const sorted = [...stat].sort((a, b) => a.inc - b.inc);
      const lowest = sorted[0];
      const highest = sorted[sorted.length - 1];
      const totalQty = stat.reduce((s, r) => s + r.qty, 0);
      const totalAmt = stat.reduce((s, r) => s + r.inc * r.qty, 0);
      const avg = totalQty ? totalAmt / totalQty : 0;

      const other = isSell ? buys : sells;
      const otherNote = other.length
        ? ` 另参考最近${isSell ? '进价' : '出货价'} ${money(other[0].inc)}（${other[0].date}）。`
        : '';
      lines.push(
        `${label} 共 ${stat.length} 笔${kindName}：最近一次 ${latest.date}，含税单价 ${money(latest.inc)}（${
          latest.partner || '—'
        }）；区间 ${money(lowest.inc)} ~ ${money(highest.inc)}，加权均价 ${money(avg)}。${otherNote}`
      );

      cards.push({
        type: 'kpi',
        items: [
          { label: `最近${isSell ? '售价' : '进价'}`, value: money(latest.inc), tone: 'primary' },
          { label: '最低', value: money(lowest.inc) },
          { label: '最高', value: money(highest.inc) },
          { label: '加权均价', value: money(avg), tone: 'success' },
        ],
      });
      cards.push({
        type: 'table',
        title: `${label} · ${kindName}价明细（${stat.length} 笔）`,
        columns: [
          { key: 'date', label: '日期' },
          { key: 'no', label: '单号' },
          { key: 'partner', label: isSell ? '客户' : '供应商' },
          { key: 'qty', label: '数量', align: 'right' },
          { key: 'inc', label: '含税单价', align: 'right' },
          { key: 'net', label: '未税单价', align: 'right' },
          { key: 'amount', label: '价税合计', align: 'right' },
          { key: 'status', label: '状态' },
        ],
        rows: primary.slice(0, 50).map((r) => ({
          date: r.date,
          no: r.no,
          partner: r.partner || '—',
          qty: `${qty(r.qty)} ${item.unit || ''}`,
          inc: money(r.inc),
          net: money(r.net),
          amount: money(r.amount),
          status: r.status,
        })),
      });
    }

    return {
      text: lines.join('\n') || '没有查到价格记录。',
      cards,
      suggestions: [`${targets[0].name} 还有多少库存`, '最近进货单', '本月采购情况'],
    };
  }

  /* ---------- 毛利 / 利润：开放性问题（「上个月赚了多少」）落地到月度毛利 ---------- */
  function periodOfText(text) {
    const now = new Date();
    const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const t = String(text || '');
    if (/上上个月|前个月/.test(t)) return keyOf(new Date(now.getFullYear(), now.getMonth() - 2, 1));
    if (/上个月|上月/.test(t)) return keyOf(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    const m1 = t.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
    if (m1) return `${m1[1]}-${String(Number(m1[2])).padStart(2, '0')}`;
    const m2 = t.match(/(?:^|[^\d年])(\d{1,2})\s*月/);
    if (m2 && Number(m2[1]) >= 1 && Number(m2[1]) <= 12) {
      return `${now.getFullYear()}-${String(Number(m2[1])).padStart(2, '0')}`;
    }
    if (/去年|上年/.test(t)) return String(now.getFullYear() - 1);
    if (/今年|本年|年度|全年/.test(t)) return String(now.getFullYear());
    return keyOf(now);
  }

  function resolvePeriod(text, period) {
    const now = new Date();
    const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const p = String(period || '');
    if (p === 'lastMonth' || p === 'last_month') return keyOf(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    if (p === 'thisMonth' || p === 'this_month') return keyOf(now);
    if (p === 'lastYear' || p === 'last_year') return String(now.getFullYear() - 1);
    if (p === 'thisYear' || p === 'this_year') return String(now.getFullYear());
    if (/^\d{4}-\d{2}$/.test(p) || /^\d{4}$/.test(p)) return p;
    return periodOfText(text);
  }

  function profitAnswer(text, period, focus) {
    const p = resolvePeriod(text, period);
    const isYear = /^\d{4}$/.test(p);
    const data = isYear ? service.yearProfit(Number(p)) : service.monthProfit(p);
    const label = isYear ? `${p} 年` : `${p.slice(0, 4)} 年 ${Number(p.slice(5))} 月`;
    const isSales = focus === 'sales';

    if (!data.salesCount && !data.income && !data.cost) {
      return {
        text: `${label}还没有已审核的出货单，暂时算不出${isSales ? '销售额' : '毛利'}。${
          data.pendingCount ? `另有 ${data.pendingCount} 张待审核，审核后才会计入。` : ''
        }可以直接说「给某公司出货 …」开单，或者换一个有数据的月份。`,
        cards: [],
        options: ['上个月毛利', '本月毛利', '最近单据'],
      };
    }

    const costLow = data.income > 0 && data.cost / data.income < 0.05;
    const warn = costLow
      ? ' 成本只占收入很小一部分，通常是部分商品没有进货成本（历史导入或还没走过进货单），这部分要按成本价补录后才准。'
      : '';
    const pendingNote = data.pendingCount ? `，另有 ${data.pendingCount} 张待审核未计入` : '';
    const head = isSales ? `销售额 ${money(data.income)}` : `毛利 ${money(data.grossProfit)}`;
    const tail = isSales
      ? `毛利 ${money(data.grossProfit)}（毛利率 ${data.margin}%），成本 ${money(data.cost)}`
      : `毛利率 ${data.margin}%，收入 ${money(data.income)}、成本 ${money(data.cost)}`;
    const textOut = `${label}：${head}，${tail}。${data.salesCount} 张出货单已计入${pendingNote}。${warn}`;

    const trendRows = (data.trend || []).map((r) => ({
      month: isYear ? r.month : `${Number(r.month.slice(5))} 月`,
      income: money(r.income != null ? r.income : r.netSales),
      profit: money(r.grossProfit),
      margin: `${r.margin}%`,
    }));

    return {
      text: textOut,
      cards: [
        {
          type: 'kpi',
          items: [
            { label: isSales ? '销售额' : '收入', value: money(data.income), tone: 'primary' },
            { label: '成本', value: money(data.cost) },
            { label: '毛利', value: money(data.grossProfit), tone: 'success' },
            { label: '毛利率', value: `${data.margin}%`, tone: data.margin >= 0 ? 'success' : 'danger' },
          ],
        },
        {
          type: 'table',
          title: isYear ? `${p} 年各月毛利` : `近 6 个月毛利`,
          columns: [
            { key: 'month', label: '月份' },
            { key: 'income', label: '收入', align: 'right' },
            { key: 'profit', label: '毛利', align: 'right' },
            { key: 'margin', label: '毛利率', align: 'right' },
          ],
          rows: trendRows,
        },
      ],
      options: isYear
        ? ['本月毛利', '上个月毛利', '本月销售情况']
        : ['上个月毛利', '本月毛利', '本月销售情况', '库存预警'],
    };
  }

  /** 热销排行：按已审核出货单明细汇总，模型只判断维度，排名由本地算 */
  function rankAnswer(text, period) {
    const p = resolvePeriod(text, period);
    const isYear = /^\d{4}$/.test(p);
    const label = isYear ? `${p} 年` : `${p.slice(0, 4)} 年 ${Number(p.slice(5))} 月`;
    const start = isYear ? `${p}-01-01` : `${p}-01`;
    const mm = isYear ? 12 : Number(p.slice(5));
    const end = isYear
      ? `${Number(p) + 1}-01-01`
      : mm === 12
        ? `${Number(p.slice(0, 4)) + 1}-01-01`
        : `${p.slice(0, 4)}-${String(mm + 1).padStart(2, '0')}-01`;
    const byQty = /(销量|数量|件数|卖得最多|台数|卖得最多)/.test(text) && !/(金额|销售额|钱|收入)/.test(text);
    const docs = (store.get().sales || []).filter((s) => s.status === 'approved' && s.date >= start && s.date < end);
    const map = new Map();
    for (const s of docs) {
      for (const l of s.lines || []) {
        const k = l.itemId || l.name;
        const cur = map.get(k) || { name: l.name, unit: l.unit || '', qty: 0, amount: 0, orders: 0 };
        cur.qty += Number(l.qty) || 0;
        cur.amount += Number(l.amount) || 0;
        cur.orders += 1;
        map.set(k, cur);
      }
    }
    const rows = [...map.values()]
      .sort((a, b) => (byQty ? b.qty - a.qty : b.amount - a.amount))
      .slice(0, 8);
    if (!rows.length) {
      return {
        text: `${label}还没有已审核的出货单，排不了热销榜。`,
        cards: [],
        options: ['本月销售情况', '上个月毛利', '库存预警'],
      };
    }
    const top = rows[0];
    return {
      text: `${label}卖得最好的是「${top.name}」，${
        byQty ? `共 ${qty(top.qty)} ${top.unit}` : `销售额 ${money(top.amount)}`
      }，出现在 ${top.orders} 张出货单里。下面是前 ${rows.length} 名。`,
      cards: [
        {
          type: 'table',
          title: `${label}热销商品（按${byQty ? '销量' : '销售额'}）`,
          columns: [
            { key: 'name', label: '商品' },
            { key: 'qty', label: '数量', align: 'right' },
            { key: 'amount', label: '销售额', align: 'right' },
            { key: 'orders', label: '单据数', align: 'right' },
          ],
          rows: rows.map((r, i) => ({
            name: `${i + 1}. ${r.name}`,
            qty: `${qty(r.qty)} ${r.unit}`,
            amount: money(r.amount),
            orders: `${r.orders} 张`,
          })),
        },
      ],
      options: ['上个月热销商品', '本月销售情况', '商品库存'],
    };
  }

  function stockAnswer(text) {
    const state = store.get();
    const items = state.items;
    const isLow = /预警|不足|缺货|低于|安全库存/.test(text);
    const item = findItemByText(text);

    if (item) {
      const moves = state.stockMoves
        .filter((m) => m.itemId === item.id)
        .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`))
        .slice(0, 6);
      const typeMap = { opening: '期初', purchase: '采购入库', sale: '销售出库', adjust: '库存调整' };
      return {
        text: `「${item.name} ${item.spec}」当前库存 ${qty(item.stock)} ${item.unit}，安全库存 ${qty(
          item.safetyStock
        )} ${item.unit}。${item.stock <= item.safetyStock ? '库存已低于安全线，建议及时补货。' : '库存状态正常。'}`,
        cards: [
          {
            type: 'kpi',
            items: [
              { label: '当前库存', value: `${qty(item.stock)} ${item.unit}`, tone: item.stock <= item.safetyStock ? 'warning' : 'primary' },
              { label: '安全库存', value: `${qty(item.safetyStock)} ${item.unit}` },
              { label: '库存金额', value: money(item.stock * item.purchasePrice), tone: 'success' },
              { label: '参考售价', value: money(item.salePrice) },
            ],
          },
          {
            type: 'table',
            title: '最近库存流水',
            columns: [
              { key: 'date', label: '日期' },
              { key: 'type', label: '类型' },
              { key: 'qty', label: '数量', align: 'right' },
              { key: 'refNo', label: '关联单据' },
            ],
            rows: moves.map((m) => ({
              date: m.date,
              type: typeMap[m.type] || m.type,
              qty: `${m.qty > 0 ? '+' : ''}${qty(m.qty)} ${item.unit}`,
              refNo: m.refNo,
            })),
          },
        ],
        suggestions: suggestions.default,
      };
    }

    const list = isLow
      ? items.filter((i) => i.stock <= i.safetyStock).sort((a, b) => a.stock / Math.max(1, a.safetyStock) - b.stock / Math.max(1, b.safetyStock))
      : [...items].sort((a, b) => b.stock * b.purchasePrice - a.stock * a.purchasePrice);

    const rows = list.slice(0, 8).map((i) => ({
      name: i.name,
      spec: i.spec,
      stock: `${qty(i.stock)} ${i.unit}`,
      safety: `${qty(i.safetyStock)} ${i.unit}`,
      value: money(i.stock * i.purchasePrice),
      status: i.stock <= i.safetyStock ? '预警' : '正常',
    }));
    return {
      text: isLow
        ? `目前有 ${list.length} 个商品低于安全库存，建议优先补货。`
        : `共 ${items.length} 个商品，库存总值 ${money(sum(items, (i) => i.stock * i.purchasePrice))}。以下是库存金额最高的商品：`,
      cards: [
        {
          type: 'table',
          title: isLow ? '库存预警商品' : '商品库存概览',
          columns: [
            { key: 'name', label: '商品' },
            { key: 'spec', label: '规格' },
            { key: 'stock', label: '库存', align: 'right' },
            { key: 'safety', label: '安全库存', align: 'right' },
            { key: 'value', label: '库存金额', align: 'right' },
            { key: 'status', label: '状态', kind: 'badge' },
          ],
          rows,
        },
      ],
      suggestions: suggestions.sale,
    };
  }

  function salesAnswer(text) {
    const state = store.get();
    const m = service.computeMetrics();
    if (/客户|排行|top|大客户/i.test(text)) {
      const rows = service.bootstrap().topCustomers.map((c) => ({
        name: c.name,
        orders: `${c.orders} 单`,
        amount: money(c.amount),
      }));
      return {
        text: `本月销售额 ${money(m.monthSales)}，共有 ${rows.length} 家客户进入排行。`,
        cards: [
          {
            type: 'table',
            title: '本月客户销售排行',
            columns: [
              { key: 'name', label: '客户' },
              { key: 'orders', label: '出货单数', align: 'right' },
              { key: 'amount', label: '销售额', align: 'right' },
            ],
            rows,
          },
        ],
        suggestions: suggestions.sale,
      };
    }
    if (/商品|产品|热销|卖得/.test(text)) {
      const rows = service.bootstrap().topItems.map((i) => ({
        name: i.name,
        spec: i.spec,
        qty: `${qty(i.qty)} ${i.unit}`,
        amount: money(i.amount),
      }));
      return {
        text: '这是本月出货金额最高的商品，可以结合库存预警安排补货。',
        cards: [
          {
            type: 'table',
            title: '本月热销商品',
            columns: [
              { key: 'name', label: '商品' },
              { key: 'spec', label: '规格' },
              { key: 'qty', label: '销量', align: 'right' },
              { key: 'amount', label: '销售额', align: 'right' },
            ],
            rows,
          },
        ],
        suggestions: suggestions.sale,
      };
    }
    const trends = service.bootstrap().trends;
    return {
      text: `本月（${m.monthLabel}）销售额 ${money(m.monthSales)}，较上月 ${
        m.monthSalesPct == null ? '暂无可比数据' : `${pct(m.monthSalesPct)}`
      }；今日销售额 ${money(m.todaySales)}，毛利率 ${m.grossMargin}%。`,
      cards: [
        {
          type: 'kpi',
          items: [
            { label: '本月销售额', value: money(m.monthSales), sub: pct(m.monthSalesPct), tone: 'primary' },
            { label: '今日销售额', value: money(m.todaySales), sub: `${m.todayOrders} 张出货单` },
            { label: '本月毛利', value: money(m.grossProfit), sub: `毛利率 ${m.grossMargin}%`, tone: 'success' },
            { label: '应收账款', value: money(m.receivable), sub: `逾期 ${money(m.overdueReceivable)}`, tone: 'warning' },
          ],
        },
        {
          type: 'table',
          title: '近 6 个月销售 / 采购',
          columns: [
            { key: 'month', label: '月份' },
            { key: 'sales', label: '销售额', align: 'right' },
            { key: 'purchases', label: '采购额', align: 'right' },
            { key: 'receipts', label: '收款', align: 'right' },
          ],
          rows: trends.map((t) => ({
            month: t.label,
            sales: money(t.sales),
            purchases: money(t.purchases),
            receipts: money(t.receipts),
          })),
        },
      ],
      suggestions: suggestions.sale,
    };
  }

  function purchaseAnswer() {
    const m = service.computeMetrics();
    const trends = service.bootstrap().trends;
    return {
      text: `本月采购额 ${money(m.monthPurchase)}，较上月 ${
        m.monthPurchasePct == null ? '暂无可比数据' : pct(m.monthPurchasePct)
      }；当前应付账款 ${money(m.payable)}，其中逾期 ${money(m.overdueReceivable)} 为应收口径、应付请到资金页查看账龄。`,
      cards: [
        {
          type: 'kpi',
          items: [
            { label: '本月采购额', value: money(m.monthPurchase), sub: pct(m.monthPurchasePct), tone: 'primary' },
            { label: '应付账款', value: money(m.payable), tone: 'warning' },
            { label: '本月付款', value: money(m.monthPayments), tone: 'success' },
            { label: '待审核进货单', value: `${m.draftCount} 张` },
          ],
        },
        {
          type: 'table',
          title: '近 6 个月采购趋势',
          columns: [
            { key: 'month', label: '月份' },
            { key: 'purchases', label: '采购额', align: 'right' },
            { key: 'payments', label: '付款', align: 'right' },
          ],
          rows: trends.map((t) => ({
            month: t.label,
            purchases: money(t.purchases),
            payments: money(t.payments),
          })),
        },
      ],
      suggestions: suggestions.purchase,
    };
  }

  function financeAnswer(text) {
    const m = service.computeMetrics();
    const isPayable = /应付|欠供应商|付款/.test(text) && !/应收|收款/.test(text);
    const aging = service.bootstrap().aging[isPayable ? 'payable' : 'receivable'];
    const rows = aging.partners.slice(0, 8).map((p) => ({
      name: p.name,
      bills: `${p.bills} 张`,
      current: money(p.current),
      d30: money(p.d30),
      d60: money(p.d60),
      d90: money(p.d90),
      total: money(p.total),
    }));
    return {
      text: isPayable
        ? `当前应付账款合计 ${money(m.payable)}，其中 30 天以上未付 ${money(aging.buckets.d30 + aging.buckets.d60 + aging.buckets.d90)}。`
        : `当前应收账款合计 ${money(m.receivable)}，其中逾期（30 天以上）${money(m.overdueReceivable)}。`,
      cards: [
        {
          type: 'kpi',
          items: isPayable
            ? [
                { label: '应付合计', value: money(m.payable), tone: 'warning' },
                { label: '30 天内', value: money(aging.buckets.current) },
                { label: '31–60 天', value: money(aging.buckets.d30) },
                { label: '60 天以上', value: money(aging.buckets.d60 + aging.buckets.d90), tone: 'danger' },
              ]
            : [
                { label: '应收合计', value: money(m.receivable), tone: 'primary' },
                { label: '其中逾期', value: money(m.overdueReceivable), tone: 'danger' },
                { label: '本月收款', value: money(m.monthReceipts), tone: 'success' },
                { label: '30 天内', value: money(aging.buckets.current) },
              ],
        },
        {
          type: 'table',
          title: isPayable ? '供应商应付账龄' : '客户应收账龄',
          columns: [
            { key: 'name', label: isPayable ? '供应商' : '客户' },
            { key: 'bills', label: '未结单据', align: 'right' },
            { key: 'current', label: '30 天内', align: 'right' },
            { key: 'd30', label: '31–60 天', align: 'right' },
            { key: 'd60', label: '61–90 天', align: 'right' },
            { key: 'd90', label: '90 天以上', align: 'right' },
            { key: 'total', label: '合计', align: 'right' },
          ],
          rows,
        },
      ],
      suggestions: suggestions.finance,
    };
  }

  function recentAnswer(text) {
    const state = store.get();
    const docNo = (text.match(/(?:CG|XS)\d{6,}/i) || [])[0];
    if (docNo) {
      const upper = docNo.toUpperCase();
      const sale = state.sales.find((s) => s.no.toUpperCase() === upper);
      if (sale) {
        return { text: `找到出货单 ${sale.no}。`, cards: [docCard(sale, 'sale')], suggestions: suggestions.sale };
      }
      const purchase = state.purchases.find((p) => p.no.toUpperCase() === upper);
      if (purchase) {
        return {
          text: `找到进货单 ${purchase.no}。`,
          cards: [docCard(purchase, 'purchase')],
          suggestions: suggestions.purchase,
        };
      }
      return { text: `没有找到单号 ${docNo} 的单据，请确认单号是否正确。`, cards: [] };
    }
    const rows = service.bootstrap().recentDocs.map((d) => ({
      no: d.no,
      type: d.typeText,
      partner: d.partner,
      amount: money(d.amount),
      status: d.statusText,
      date: d.date,
    }));
    return {
      text: '这是最近录入的单据，包含进货单和出货单。',
      cards: [
        {
          type: 'table',
          title: '最近单据',
          columns: [
            { key: 'no', label: '单号' },
            { key: 'type', label: '类型' },
            { key: 'partner', label: '往来单位' },
            { key: 'amount', label: '金额', align: 'right' },
            { key: 'status', label: '状态', kind: 'badge' },
            { key: 'date', label: '日期' },
          ],
          rows,
        },
      ],
      suggestions: suggestions.default,
    };
  }

  function partnerAnswer(text) {
    const state = store.get();
    const isSupplier = /供应商/.test(text);
    const partner = findPartner(text, isSupplier ? 'supplier' : 'customer');
    if (partner) {
      const bp = service.bootstrap();
      const p = bp.partners.find((x) => x.id === partner.id);
      const bills = isSupplier
        ? state.purchases.filter((d) => d.supplierId === partner.id && d.status !== 'void')
        : state.sales.filter((d) => d.customerId === partner.id && d.status !== 'void');
      return {
        text: `${p.name}（${p.typeText}，编号 ${p.code}）当前${
          isSupplier ? '应付' : '应收'
        } ${money(isSupplier ? p.payable : p.receivable)}，共有 ${bills.length} 张单据。`,
        cards: [
          {
            type: 'kpi',
            items: [
              { label: isSupplier ? '应付余额' : '应收余额', value: money(isSupplier ? p.payable : p.receivable), tone: 'warning' },
              { label: '累计单据', value: `${bills.length} 张` },
              { label: '联系人', value: p.contact || '—' },
              { label: '联系电话', value: p.phone || '—' },
            ],
          },
        ],
        suggestions: suggestions.finance,
      };
    }
    const list = state.partners
      .filter((p) => partnerHasRole(p, isSupplier ? 'supplier' : 'customer'))
      .map((p) => service.enrichPartner(p))
      .sort((a, b) => (isSupplier ? b.payable - a.payable : b.receivable - a.receivable))
      .slice(0, 8);
    return {
      text: `共 ${state.partners.filter((p) => partnerHasRole(p, isSupplier ? 'supplier' : 'customer')).length} 家${
        isSupplier ? '供应商' : '客户'
      }，以下按${isSupplier ? '应付' : '应收'}余额排序。`,
      cards: [
        {
          type: 'table',
          title: isSupplier ? '供应商列表' : '客户列表',
          columns: [
            { key: 'name', label: '名称' },
            { key: 'contact', label: '联系人' },
            { key: 'phone', label: '电话' },
            { key: 'balance', label: isSupplier ? '应付' : '应收', align: 'right' },
          ],
          rows: list.map((p) => ({
            name: p.name,
            contact: p.contact || '—',
            phone: p.phone || '—',
            balance: money(isSupplier ? p.payable : p.receivable),
          })),
        },
      ],
      suggestions: suggestions.default,
    };
  }

  /** 查某家单位的联系人、电话、地址、税号与往来情况（简称/错名也能对上） */
  function partnerInfoAnswer(text) {
    const state = store.get();
    const asCustomer = findPartnerLoose(text, 'customer');
    const asSupplier = findPartnerLoose(text, 'supplier');
    // 完整名称优先，避免「杭州德广电子有限公司」被模糊匹配成另一家「德广科技」
    const exact = findPartnerBest(text);
    const partner = exact || asCustomer || asSupplier;
    if (!partner) {
      const clean = String(text || '')
        .replace(/(的)?(联系人|联系电话|电话|手机号|地址|税号|信用代码|开户行|信用额度|档案|资料|信息|是什么|多少|查询|查一下)/g, '')
        .trim();
      return {
        text: `账套里没找到和「${clean || '这家单位'}」对应的客户或供应商。可以说完整名称，或用简称（比如「德广」）。`,
        cards: [],
        options: ['客户列表', '供应商列表', '本月销售情况'],
      };
    }

    const p = service.enrichPartner(partner);
    const docs = []
      .concat(
        (state.purchases || [])
          .filter((d) => d.supplierId === partner.id && d.status !== 'void')
          .map((d) => ({ date: d.date, no: d.no, kind: '进货', who: d.supplierName, amount: d.total }))
      )
      .concat(
        (state.sales || [])
          .filter((d) => d.customerId === partner.id && d.status !== 'void')
          .map((d) => ({ date: d.date, no: d.no, kind: '出货', who: d.customerName, amount: d.total }))
      )
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    const guessed = partner && !findPartnerBest(text);
    const note = guessed
      ? `（你说的是「${String(text || '').slice(0, 12)}」，账套里对应的是「${p.name}」）`
      : '';
    const missing = ['contact', 'phone', 'address', 'taxNo']
      .filter((k) => !partner[k])
      .map((k) => ({ contact: '联系人', phone: '电话', address: '地址', taxNo: '税号' }[k]));
    const emptyNote = missing.length ? `\n这家单位的${missing.join('、')}还没填，可以在「往来单位」里补录。` : '';
    const textOut = `${p.name}${note}：${p.typeText || '往来单位'}，编号 ${p.code || '—'}。\n联系人 ${p.contact || '—'}，电话 ${p.phone || '—'}。\n地址 ${p.address || '—'}。\n税号 ${p.taxNo || '—'}，信用额度 ${money(partner.creditLimit || 0)}。\n应收 ${money(p.receivable || 0)}、应付 ${money(p.payable || 0)}，共 ${docs.length} 张单据${
      docs.length ? `，最近一次 ${docs[0].date} ${docs[0].no}` : ''
    }。${emptyNote}`;

    const cards = [
      {
        type: 'kpi',
        items: [
          { label: '联系人', value: p.contact || '—', tone: 'primary' },
          { label: '联系电话', value: p.phone || '—' },
          { label: '应收', value: money(p.receivable || 0), tone: 'warning' },
          { label: '应付', value: money(p.payable || 0) },
        ],
      },
    ];
    if (docs.length) {
      cards.push({
        type: 'table',
        title: `与「${p.name}」的最近单据`,
        columns: [
          { key: 'date', label: '日期' },
          { key: 'no', label: '单号' },
          { key: 'kind', label: '类型' },
          { key: 'amount', label: '价税合计', align: 'right' },
        ],
        rows: docs.slice(0, 6).map((d) => ({
          date: d.date,
          no: d.no,
          kind: d.kind,
          amount: money(d.amount),
        })),
      });
    }
    return {
      text: textOut,
      cards,
      options: [`${p.name} 应收多少`, `${p.name} 最近出货`, '客户列表'],
    };
  }

  function invoiceAnswer(text) {
    const state = store.get();
    const m = service.computeMetrics();
    const isPurchase = /进项|采购/.test(text);
    const list = state.invoices
      .filter((i) => i.status === 'issued' && i.type === (isPurchase ? 'purchase' : 'sales'))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 8);
    return {
      text: isPurchase
        ? `本月取得进项发票 ${money(m.monthInvoices)}（含税），当前应付 ${money(m.payable)}。`
        : `本月已开销项发票 ${money(m.monthInvoices)}（含税），其中税额 ${money(m.monthTax)}。`,
      cards: [
        {
          type: 'kpi',
          items: [
            { label: isPurchase ? '进项发票数' : '销项发票数', value: `${list.length} 张`, tone: 'primary' },
            { label: '本月开票金额', value: money(m.monthInvoices) },
            { label: '本月税额', value: money(m.monthTax), tone: 'success' },
            { label: '待开票', value: '请在发票页查看', tone: 'warning' },
          ],
        },
        {
          type: 'table',
          title: isPurchase ? '最近进项发票' : '最近销项发票',
          columns: [
            { key: 'no', label: '发票编号' },
            { key: 'partner', label: isPurchase ? '供应商' : '客户' },
            { key: 'amount', label: '价税合计', align: 'right' },
            { key: 'tax', label: '税额', align: 'right' },
            { key: 'date', label: '开票日期' },
          ],
          rows: list.map((i) => ({
            no: i.no,
            partner: i.partnerName,
            amount: money(i.amount),
            tax: money(i.taxAmount),
            date: i.date,
          })),
        },
      ],
      suggestions: suggestions.invoice,
    };
  }

  /* ------------------------- 创建类操作 ------------------------- */

  function addItemAnswer(raw) {
    const text = compact(raw);
    const cleaned = text.replace(/^.*?(?:新增|添加|新建|录入)(?:一个)?(?:商品|产品|物料)[：:，,]?/, '');
    const segment = (key) => {
      const m = cleaned.match(new RegExp(`${key}\\s*[:：]?\\s*([^，,；;\\s]+)`));
      return m ? m[1] : '';
    };
    let name = segment('名称');
    if (!name) {
      const first = cleaned.split(/[，,；;]/)[0];
      name = first
        .replace(/(规格|单位|进价|售价|分类|安全库存|期初).*$/, '')
        .trim();
    }
    if (!name) {
      return {
        text: '请告诉我要新增的商品名称，例如：「新增商品：星型把手，规格 H-100，单位 个，进价 20，售价 35」。',
        cards: [],
        entries: [dataEntry('item', '打开商品录入表单', {}, '也可以直接在这里填，资料会保存到商品与库存')],
      };
    }
    let spec = segment('规格');
    if (!spec) {
      const split = name.match(/^([\u4e00-\u9fa5][\u4e00-\u9fa5（）()·]*)([A-Za-z0-9].*)$/);
      if (split) {
        name = split[1].trim();
        spec = split[2].trim();
      }
    }
    const payload = {
      name,
      spec,
      unit: segment('单位') || '个',
      category: segment('分类') || '未分类',
      purchasePrice: Number(segment('进价') || segment('采购价')) || 0,
      salePrice: Number(segment('售价') || segment('销售价')) || 0,
      safetyStock: Number(segment('安全库存')) || 0,
      openingStock: Number(segment('期初') || segment('(?<!安全)库存')) || 0,
    };
    const id = remember('create_item', payload, `新增商品 ${payload.name}`);
    return {
      text: `准备新增商品「${payload.name}」，请确认资料后执行。`,
      cards: [
        {
          type: 'doc',
          title: '新增商品',
          subtitle: '确认后写入商品资料',
          fields: [
            ['商品名称', payload.name],
            ['规格', payload.spec || '—'],
            ['单位', payload.unit],
            ['分类', payload.category],
            ['进价 / 售价', `${money(payload.purchasePrice)} / ${money(payload.salePrice)}`],
            ['期初库存', `${qty(payload.openingStock)} ${payload.unit}`],
          ],
          lines: [],
          totalLabel: '',
          total: null,
        },
      ],
      pendingId: id,
      entries: [dataEntry('item', '打开商品录入表单', payload, '识别到的资料已带入，可修改后保存')],
      suggestions: ['商品资料', '库存预警'],
    };
  }

  function addPartnerAnswer(raw) {
    const text = compact(raw);
    const isSupplier = /供应商/.test(text);
    const cleaned = text.replace(/^.*?(?:新增|添加|新建|录入)(?:一个)?(?:客户|供应商|往来单位)[：:，,]?/, '');
    const segment = (key) => {
      const m = cleaned.match(new RegExp(`${key}\\s*[:：]?\\s*([^，,；;\\s]+)`));
      return m ? m[1] : '';
    };
    let name = segment('名称');
    if (!name) {
      const first = cleaned.split(/[，,；;]/)[0];
      name = first.replace(/(联系人|电话|地址|税号|信用).*$/, '').trim();
    }
    if (!name) {
      return {
        text: '请告诉我要新增的客户或供应商名称，例如：「新增客户：宁波启明智能有限公司，联系人 王工，电话 13800001111」。',
        cards: [],
        entries: [dataEntry('partner', '打开往来单位录入表单', { type: 'customer' }, '联系人、电话、地址和税号可在这里一次填好')],
      };
    }
    const payload = {
      name,
      type: isSupplier ? 'supplier' : 'customer',
      contact: segment('联系人'),
      phone: segment('电话') || segment('手机'),
      address: segment('地址'),
      taxNo: segment('税号'),
    };
    const id = remember('create_partner', payload, `新增${isSupplier ? '供应商' : '客户'} ${name}`);
    return {
      text: `准备新增${isSupplier ? '供应商' : '客户'}「${name}」，请确认。`,
      cards: [
        {
          type: 'doc',
          title: `新增${isSupplier ? '供应商' : '客户'}`,
          subtitle: '确认后写入往来单位资料',
          fields: [
            ['名称', payload.name],
            ['联系人', payload.contact || '—'],
            ['电话', payload.phone || '—'],
            ['地址', payload.address || '—'],
          ],
          lines: [],
          totalLabel: '',
          total: null,
        },
      ],
      pendingId: id,
      entries: [dataEntry('partner', '打开往来单位录入表单', payload, '识别到的资料已带入；联系人、电话、地址和税号需补齐')],
      suggestions: ['客户列表', '供应商列表'],
    };
  }

  function createDocAnswer(text, kind) {
    const isPurchase = kind === 'purchase';
    const partner = findPartner(text, isPurchase ? 'supplier' : 'customer');
    const lines = extractLines(text, kind);
    if (!partner) {
      return {
        text: isPurchase
          ? '没有识别到供应商。请先说「新增供应商：名称，联系人 王工」建立档案，再说「向供应商名称进货 商品 10 台 单价 680」。'
          : '没有识别到客户。请先说「新增客户：名称，联系人 王工」建立档案，再说「给客户名称出货 商品 5 台 单价 980」。',
        cards: [],
        entries: [
          dataEntry(
            'partner',
            isPurchase ? '新增供应商' : '新增客户',
            { type: isPurchase ? 'supplier' : 'customer' },
            '建好档案后回来的这句开单指令还能继续用'
          ),
        ],
        suggestions: isBlank() ? quickSuggestions() : suggestions.default,
      };
    }
    if (!lines.length) {
      return {
        text: `已识别到${isPurchase ? '供应商' : '客户'}「${partner.name}」，但没有识别到商品和数量。请在消息中带上商品名称与数量，例如：「${
          isPurchase ? '向' : '给'
        }${partner.name.slice(0, 6)}${isPurchase ? '进货' : '出货'} 智能网关 10 台 单价 ${
          isPurchase ? '680' : '980'
        } 元」。`,
        cards: [],
        entries: [dataEntry('item', '新增商品', {}, '先把商品建起来，再开单就能识别到')],
        suggestions: suggestions.default,
      };
    }
    const dateMatch = text.match(/(\d{4}-\d{1,2}-\d{1,2})/);
    const date = dateMatch ? dateMatch[1] : today();
    const rateMatch = text.match(/(?:税率|税点)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%?/);
    const taxRate = rateMatch ? Number(rateMatch[1]) : Number(store.get().settings.taxRate) || 13;
    const priceMode = /不含税|未税/.test(text) ? 'taxExclusive' : 'taxInclusive';
    if (priceMode === 'taxExclusive') {
      for (const line of lines) {
        if (!line.priceDefault) continue;
        line.price = round(line.price / (1 + taxRate / 100));
        line.amount = round(line.qty * line.price);
      }
    }
    const payload = {
      supplierId: isPurchase ? partner.id : undefined,
      customerId: isPurchase ? undefined : partner.id,
      date,
      taxRate,
      priceMode,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, price: l.price })),
    };
    const entered = round(sum(lines, (l) => l.amount));
    const total = priceMode === 'taxExclusive' ? round(entered * (1 + taxRate / 100)) : entered;
    const net = priceMode === 'taxExclusive' ? entered : round(entered / (1 + taxRate / 100));
    const tax = round(total - net);
    const id = remember(isPurchase ? 'create_purchase' : 'create_sale', payload, `${typeText(kind)} ${partner.name} ${money(total)}`);
    return {
      text: `已为你整理好这张${typeText(kind)}：${partner.name}，${lines
        .map((l) => `${l.name} ${qty(l.qty)}${l.unit}`)
        .join('、')}，不含税金额 ${money(net)}，税额 ${money(tax)}，价税合计 ${money(total)}。确认后生成<b>待审核草稿</b>，需到${
        isPurchase ? '进货单' : '出货单'
      }页面人工审核后${isPurchase ? '入库' : '出库'}。`,
      cards: [previewCard(kind, payload, partner, lines)],
      pendingId: id,
      suggestions: [isPurchase ? '本月采购情况' : '本月销售情况', '库存预警', '最近单据'],
    };
  }

  function receiptAnswer(text, kind) {
    const isReceipt = kind === 'receipt';
    const partner = findPartner(text, isReceipt ? 'customer' : 'supplier');
    if (!partner) {
      return {
        text: `没有识别到${isReceipt ? '客户' : '供应商'}。请先新增${isReceipt ? '客户' : '供应商'}档案，再说「${
          isReceipt ? '收客户名称货款 12000 元，银行转账' : '付供应商名称货款 8000 元，银行转账'
        }」。`,
        cards: [],
        suggestions: isBlank() ? quickSuggestions() : suggestions.default,
      };
    }
    const amount = extractAmount(text);
    if (!amount || amount <= 0) {
      return {
        text: `已识别到${isReceipt ? '客户' : '供应商'}「${partner.name}」，请补充${isReceipt ? '收款' : '付款'}金额，例如：「${
          isReceipt ? `收${partner.name.slice(0, 6)}货款 12000 元` : `付${partner.name.slice(0, 6)}货款 8000 元`
        }」。`,
        cards: [],
      };
    }
    const dateMatch = text.match(/(\d{4}-\d{1,2}-\d{1,2})/);
    const payload = {
      partnerId: partner.id,
      amount: round(amount),
      method: extractMethod(text),
      date: dateMatch ? dateMatch[1] : today(),
      remark: isReceipt ? '销售货款' : '采购货款',
    };
    const openBills = (isReceipt ? store.get().sales : store.get().purchases)
      .filter(
        (d) =>
          (isReceipt ? d.customerId === partner.id : d.supplierId === partner.id) &&
          d.status === 'approved' &&
          d.total - (isReceipt ? d.receivedAmount || 0 : d.paidAmount || 0) > 0.009
      )
      .sort((a, b) => a.date.localeCompare(b.date));
    const openTotal = round(
      sum(openBills, (d) => Math.max(0, d.total - (isReceipt ? d.receivedAmount || 0 : d.paidAmount || 0)))
    );
    const alloc = Math.min(amount, openTotal);
    const id = remember(isReceipt ? 'create_receipt' : 'create_payment', payload, `${isReceipt ? '收款' : '付款'} ${money(amount)}`);
    return {
      text: `准备登记${isReceipt ? '收款' : '付款'}：${partner.name}，金额 ${money(amount)}，方式 ${payload.method}。系统将按单据日期自动核销，剩余 ${money(
        amount - alloc
      )} 计入${isReceipt ? '预收' : '预付'}。`,
      cards: [
        {
          type: 'doc',
          title: `${isReceipt ? '收款单' : '付款单'}预览`,
          subtitle: '确认后立即生成并核销',
          fields: [
            [isReceipt ? '客户' : '供应商', partner.name],
            ['金额', money(amount)],
            ['结算方式', payload.method],
            ['日期', payload.date],
            ['待核销单据', `${openBills.length} 张 / ${money(openTotal)}`],
          ],
          lines: openBills.slice(0, 5).map((d) => ({
            name: d.no,
            spec: '',
            qty: 1,
            unit: '张',
            price: d.total - (isReceipt ? d.receivedAmount || 0 : d.paidAmount || 0),
            amount: d.total - (isReceipt ? d.receivedAmount || 0 : d.paidAmount || 0),
          })),
          totalLabel: '本次核销',
          total: round(alloc),
          note: `${isReceipt ? '预收' : '预付'} ${money(amount - alloc)}`,
        },
      ],
      pendingId: id,
      suggestions: suggestions.finance,
    };
  }

  function invoiceCreateAnswer(text) {
    const isPurchase = /进项|采购/.test(text);
    const partner = findPartner(text, isPurchase ? 'supplier' : 'customer');
    if (!partner) {
      return {
        text: `没有识别到${isPurchase ? '供应商' : '客户'}。请先新增${isPurchase ? '供应商' : '客户'}档案，再说「给${
          isPurchase ? '供应商' : '客户'
        }名称开${isPurchase ? '进项' : '销售'}发票 金额 5000 元」。`,
        cards: [],
        entries: [dataEntry('partner', isPurchase ? '新增供应商' : '新增客户', { type: isPurchase ? 'supplier' : 'customer' })],
        suggestions: isBlank() ? quickSuggestions() : suggestions.default,
      };
    }
    const docs = (isPurchase ? store.get().purchases : store.get().sales).filter(
      (d) =>
        (isPurchase ? d.supplierId : d.customerId) === partner.id &&
        d.status === 'approved' &&
        d.total - (d.invoicedAmount || 0) > 0.009
    );
    const openTotal = round(sum(docs, (d) => d.total - (d.invoicedAmount || 0)));
    if (!docs.length) {
      return {
        text: `${partner.name} 目前没有待开票的已审核${isPurchase ? '进货' : '出货'}单。`,
        cards: [],
        suggestions: suggestions.invoice,
      };
    }
    const amount = extractAmount(text) || openTotal;
    if (amount > openTotal + 0.01) {
      return { text: `开票金额 ${money(amount)} 超过待开票金额 ${money(openTotal)}，请调整金额。`, cards: [] };
    }
    const rateMatch = text.match(/(\d{1,2})\s*%/);
    const taxRate = rateMatch ? Number(rateMatch[1]) : 13;
    const dateMatch = text.match(/(\d{4}-\d{1,2}-\d{1,2})/);
    const payload = {
      type: isPurchase ? 'purchase' : 'sales',
      partnerId: partner.id,
      amount: round(amount),
      taxRate,
      date: dateMatch ? dateMatch[1] : today(),
    };
    const tax = round(amount - amount / (1 + taxRate / 100));
    const id = remember('create_invoice', payload, `${isPurchase ? '进项' : '销项'}发票 ${money(amount)}`);
    return {
      text: `准备为 ${partner.name} 开具${isPurchase ? '进项' : '销项'}发票，价税合计 ${money(amount)}，税率 ${taxRate}%，税额约 ${money(tax)}。`,
      cards: [
        {
          type: 'doc',
          title: `${isPurchase ? '进项' : '销项'}发票预览`,
          subtitle: '确认后立即开票',
          fields: [
            ['往来单位', partner.name],
            ['发票类型', isPurchase ? '进项发票' : '销项发票'],
            ['开票金额', money(amount)],
            ['税率 / 税额', `${taxRate}% / ${money(tax)}`],
            ['关联单据', `${docs.length} 张`],
          ],
          lines: docs.slice(0, 5).map((d) => ({
            name: d.no,
            spec: '',
            qty: 1,
            unit: '张',
            price: d.total - (d.invoicedAmount || 0),
            amount: d.total - (d.invoicedAmount || 0),
          })),
          totalLabel: '价税合计',
          total: round(amount),
        },
      ],
      pendingId: id,
      suggestions: suggestions.invoice,
    };
  }

  /* ---------------- v2.0 / v2.1 大模型解析（OpenAI 兼容） ---------------- */

  /** 给模型一段简短经营摘要，让它能顺着业务语境说话，但数字仍以系统为准 */
  function contextSummary() {
    try {
      const m = service.computeMetrics();
      return [
        `本月销售 ${money(m.monthSales)}`,
        `本月采购 ${money(m.monthPurchase)}`,
        `毛利 ${money(m.grossProfit)}（毛利率 ${m.grossMargin}%）`,
        `应收 ${money(m.receivable)}`,
        `应付 ${money(m.payable)}`,
        `待审核单据 ${m.draftCount} 张`,
        `库存预警 ${m.lowStockCount} 个`,
      ].join('；');
    } catch (_) {
      return '';
    }
  }

  function resolvePartnerByName(name, role) {
    const state = store.get();
    const target = String(name || '').trim();
    if (!target) return null;
    const list = state.partners.filter((p) => partnerHasRole(p, role));
    const exact = list.find((p) => p.name === target);
    if (exact) return exact;
    const byAlias = findPartner(target, role);
    if (byAlias) return byAlias;
    // 宽松包含匹配：模型可能补全或省略了公司后缀
    return list.find((p) => (p.name || '').includes(target) || target.includes(p.name || '')) || null;
  }

  function resolveItemByName(name) {
    const state = store.get();
    const target = String(name || '').trim();
    if (!target) return null;
    const exact = state.items.find((i) => i.name === target);
    if (exact) return exact;
    const byAlias = findItemByText(target);
    if (byAlias) return byAlias;
    return state.items.find((i) => (i.name || '').includes(target) || target.includes(i.name || '')) || null;
  }

  function aiDocAnswer(intent, kind) {
    const isPurchase = kind === 'purchase';
    const role = isPurchase ? 'supplier' : 'customer';
    const partner = resolvePartnerByName(intent.partner, role);
    if (!partner) {
      const guess = intent.partner || intent.entity || '这家单位';
      return {
        text: `${intent.reply ? `${intent.reply}\n` : ''}不过账套里没有找到「${guess}」这家${
          isPurchase ? '供应商' : '客户'
        }。先去「往来单位」把它建起来，我就能接着开单。`,
        cards: [],
        entries: [dataEntry('partner', isPurchase ? '新增供应商' : '新增客户', { name: guess, type: role })],
        suggestions: isBlank() ? quickSuggestions() : suggestions.default,
      };
    }
    const rawLines = Array.isArray(intent.lines) ? intent.lines : [];
    const lines = [];
    const missing = [];
    for (const l of rawLines) {
      const item = resolveItemByName(l && l.name);
      if (!item) {
        if (l && l.name) missing.push(String(l.name));
        continue;
      }
      const q = Number(l.qty);
      const quantity = Number.isFinite(q) && q > 0 ? round(q, 3) : 1;
      const p = Number(l.price);
      const priceDefault = !(Number.isFinite(p) && p > 0);
      const price = priceDefault ? round(isPurchase ? item.purchasePrice : item.salePrice) : round(p);
      lines.push({
        itemId: item.id,
        name: item.name,
        spec: item.spec,
        unit: item.unit,
        qty: quantity,
        price,
        amount: round(quantity * price),
        priceDefault,
      });
    }
    if (!lines.length) {
      return {
        text: `${intent.reply ? `${intent.reply}\n` : ''}${partner.name} 对上了，但商品没匹配到${
          missing.length ? `「${missing.join('、')}」` : ''
        }。把商品全名或规格说细一点，我先在「商品与库存」里确认一下。`,
        cards: [],
        entries: [dataEntry('item', '新增商品', { name: missing[0] || '' }, '建好商品后说一句「给客户名称出货 商品名 数量」即可')],
        suggestions: isBlank() ? quickSuggestions() : suggestions.default,
      };
    }
    const dateStr = String(intent.date || '');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : today();
    const rateInput = Number(intent.taxRate);
    const taxRate =
      Number.isFinite(rateInput) && rateInput > 0 ? rateInput : Number(store.get().settings.taxRate) || 13;
    const priceMode = intent.priceMode === 'taxExclusive' ? 'taxExclusive' : 'taxInclusive';
    const payload = {
      supplierId: isPurchase ? partner.id : undefined,
      customerId: isPurchase ? undefined : partner.id,
      date,
      taxRate,
      priceMode,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, price: l.price })),
    };
    const entered = round(sum(lines, (l) => l.amount));
    const total = priceMode === 'taxExclusive' ? round(entered * (1 + taxRate / 100)) : entered;
    const net = priceMode === 'taxExclusive' ? entered : round(entered / (1 + taxRate / 100));
    const tax = round(total - net);
    const id = remember(
      isPurchase ? 'create_purchase' : 'create_sale',
      payload,
      `${typeText(kind)} ${partner.name} ${money(total)}`
    );
    const lead = intent.reply ? `${String(intent.reply).slice(0, 120)}\n` : '';
    return {
      text: `${lead}已整理成${typeText(kind)}草稿：${partner.name}，${lines
        .map((l) => `${l.name} ${qty(l.qty)}${l.unit}`)
        .join('、')}，不含税 ${money(net)}，税额 ${money(tax)}，价税合计 ${money(total)}。确认后存为<b>待审核</b>，到${
        isPurchase ? '进货单' : '出货单'
      }页面点「审核」才${isPurchase ? '入库' : '出库'}。${missing.length ? `\n没认出来的商品：${missing.join('、')}` : ''}`,
      cards: [previewCard(kind, payload, partner, lines)],
      pendingId: id,
      suggestions: [isPurchase ? '本月采购情况' : '本月销售情况', '库存预警', '最近单据'],
    };
  }

  function aiFundAnswer(intent, kind) {
    const isReceipt = kind === 'receipt';
    const amount = Number(intent.amount);
    const partnerName = String(intent.partner || '').trim();
    if (!partnerName || !(Number.isFinite(amount) && amount > 0)) {
      return {
        text: `${
          intent.reply ? `${intent.reply}\n` : ''
        }这笔${isReceipt ? '收款' : '付款'}还差${partnerName ? '金额' : '对方单位和金额'}，补一句就行，比如「${
          isReceipt ? '收' : '付'
        }某某公司货款 12000，银行转账」。`,
        cards: [],
        suggestions: suggestions.finance,
      };
    }
    const method = String(intent.method || '').trim();
    // 复用本地收付款逻辑（自动核销、预收预付），只把结构化结果还原成一句标准描述
    const normalized = `${isReceipt ? '收' : '付'}${partnerName}货款 ${amount} 元${method ? `，${method}` : ''}`;
    const base = receiptAnswer(normalized, kind);
    if (intent.reply && base && base.text) {
      return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
    }
    return base;
  }

  function aiInvoiceAnswer(intent) {
    const amount = Number(intent.amount);
    const partnerName = String(intent.partner || intent.entity || '').trim();
    const isPurchase = /进项|采购/.test(String(intent.invoiceType || ''));
    if (!partnerName) {
      return {
        text: `${intent.reply ? `${intent.reply}\n` : ''}开票要先定单位，告诉我是给哪家开${
          isPurchase ? '进项' : '销项'
        }发票？`,
        cards: [],
        suggestions: suggestions.invoice,
      };
    }
    const txt = `给${partnerName}开${isPurchase ? '进项' : '销售'}发票 金额 ${amount}`;
    const base = invoiceCreateAnswer(txt);
    if (intent.reply && base && base.text) {
      return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
    }
    return base;
  }

  /* AI 只决定「查什么」，数据仍由本地实时计算，避免模型编数字 */
  function aiQueryAnswer(intent, text) {
    const topic = String(intent.query || 'stock').toLowerCase();
    const entity = String(intent.entity || '').trim();
    const payable = /付|应付|欠供应商/.test(`${text}${entity}`);
    const hint = [text, entity, topic === 'finance' ? (payable ? '应付' : '应收') : ''].filter(Boolean).join(' ');

    // 本地护栏：模型偶尔会把「查税号」误判成库存。这些特征词优先级高于模型给的 topic。
    if (/(税号|联系人|联系电话|电话号码|开户行|信用额度|档案资料)/.test(text) && entity) {
      const base = partnerInfoAnswer(`${entity} ${text}`);
      if (base && intent.reply) return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
      return base;
    }
    if (/(卖得最好|销量排行|最畅销|热销|卖得最多)/.test(text)) {
      const base = rankAnswer(hint, intent.period);
      if (base && intent.reply) return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
      return base;
    }
    if (/(赚了|赚多少|毛利|利润|盈利|净赚)/.test(text)) {
      const base = profitAnswer(hint, intent.period, 'profit');
      if (base && intent.reply) return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
      return base;
    }

    // 「赚了多少 / 利润 / 毛利率」以及带月份的销售问题，统一落到月度毛利
    if (topic === 'rank') {
      const base = rankAnswer(hint, intent.period);
      if (base && intent.reply) return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
      return base;
    }
    if (topic === 'profit' || topic === 'margin' || topic === 'profit_margin') {
      const base = profitAnswer(hint, intent.period, 'profit');
      if (base && intent.reply) return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
      return base;
    }
    if (topic === 'sales' && intent.period && intent.period !== 'thisMonth') {
      const base = profitAnswer(hint, intent.period, 'sales');
      if (base && intent.reply) return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
      return base;
    }

    const runners = {
      stock: () => stockAnswer(hint),
      item: () => stockAnswer(hint),
      sales: () => salesAnswer(hint),
      purchase: () => purchaseAnswer(),
      finance: () => financeAnswer(hint),
      invoice: () => invoiceAnswer(hint),
      recent: () => recentAnswer(hint),
      partner: () => (entity ? partnerInfoAnswer(hint) : partnerAnswer(hint)),
    };
    const run = runners[topic] || runners.stock;
    let base = null;
    try {
      base = run();
    } catch (_) {
      base = null;
    }
    if (!base) return null;
    const opener = intent.reply ? String(intent.reply).trim() : '';
    if (opener && base.text) return { ...base, text: `${opener}\n${base.text}` };
    return base;
  }

  function aiChatAnswer(intent) {
    return {
      text: intent.reply || '我在，想查经营数据，还是要开单？直接说就行。',
      cards: [],
      suggestions: isBlank() ? quickSuggestions() : suggestions.default,
    };
  }

  function aiUnknownAnswer(intent) {
    return {
      text:
        intent.reply ||
        '这句我还没完全接住。把公司、商品和数量说一句，或者问我要库存、销售、应收应付都行。',
      cards: [],
      options: ['本月毛利', '上个月毛利', '本月销售情况', '库存预警'],
    };
  }

  function aiItemAnswer(intent) {
    const info = intent.item || {};
    const firstLine = (Array.isArray(intent.lines) && intent.lines[0]) || {};
    const name = String(info.name || intent.entity || firstLine.name || '').trim();
    if (!name) {
      return {
        text: `${intent.reply ? `${intent.reply}\n` : ''}新商品叫什么名字？规格、单位、售价一起说更好。`,
        cards: [],
        entries: [dataEntry('item', '打开商品录入表单', {})],
        suggestions: ['商品资料', '库存预警'],
      };
    }
    const payload = {
      name,
      spec: String(info.spec || '').trim(),
      unit: String(info.unit || '个').trim() || '个',
      category: String(info.category || '未分类').trim() || '未分类',
      purchasePrice: Number(info.purchasePrice) || Number(firstLine.price) || 0,
      salePrice: Number(info.salePrice) || 0,
      safetyStock: Number(info.safetyStock) || 0,
      openingStock: Number(info.openingStock) || 0,
    };
    const id = remember('create_item', payload, `新增商品 ${payload.name}`);
    return {
      text: `${intent.reply ? `${String(intent.reply).slice(0, 100)}\n` : ''}我按「${payload.name}」建了份商品资料，确认后写入。`,
      cards: [
        {
          type: 'doc',
          title: '新增商品',
          subtitle: '确认后写入商品资料',
          fields: [
            ['商品名称', payload.name],
            ['规格', payload.spec || '—'],
            ['单位', payload.unit],
            ['分类', payload.category],
            ['进价 / 售价', `${money(payload.purchasePrice)} / ${money(payload.salePrice)}`],
            ['期初库存', `${qty(payload.openingStock)} ${payload.unit}`],
          ],
          lines: [],
          totalLabel: '',
          total: null,
        },
      ],
      pendingId: id,
      entries: [dataEntry('item', '打开商品录入表单', payload, '识别到的资料已带入，可修改后保存')],
      suggestions: ['商品资料', '库存预警'],
    };
  }

  function aiPartnerAnswer(intent) {
    const info = intent.partnerInfo || {};
    const name = String(info.name || intent.partner || intent.entity || '').trim();
    if (!name) {
      return {
        text: `${intent.reply ? `${intent.reply}\n` : ''}这家单位叫什么？联系人、电话一起给我，我一次建好。`,
        cards: [],
        entries: [dataEntry('partner', '打开往来单位录入表单', {})],
        suggestions: ['客户列表', '供应商列表'],
      };
    }
    const typeText2 = String(info.type || '').toLowerCase();
    const isSupplier = typeText2 === 'supplier' || /供应商|厂家|供货/.test(`${intent.reply || ''}${intent.entity || ''}`);
    const payload = {
      name,
      type: isSupplier ? 'supplier' : 'customer',
      contact: String(info.contact || '').trim(),
      phone: String(info.phone || '').trim(),
      address: String(info.address || '').trim(),
      taxNo: String(info.taxNo || '').trim(),
    };
    const id = remember('create_partner', payload, `新增${isSupplier ? '供应商' : '客户'} ${name}`);
    return {
      text: `${intent.reply ? `${String(intent.reply).slice(0, 100)}\n` : ''}档案已经备好：「${name}」，确认后写入。`,
      cards: [
        {
          type: 'doc',
          title: `新增${isSupplier ? '供应商' : '客户'}`,
          subtitle: '确认后写入往来单位资料',
          fields: [
            ['名称', payload.name],
            ['联系人', payload.contact || '—'],
            ['电话', payload.phone || '—'],
            ['地址', payload.address || '—'],
          ],
          lines: [],
          totalLabel: '',
          total: null,
        },
      ],
      pendingId: id,
      entries: [dataEntry('partner', '打开往来单位录入表单', payload, '识别到的资料已带入；联系人、电话、地址和税号需补齐')],
      suggestions: ['客户列表', '供应商列表'],
    };
  }

  function buildFromIntent(intent, text) {
    const action = String((intent && intent.action) || '');
    if (action === '__fallback__') return null;
    if (action === 'create_sale') return aiDocAnswer(intent, 'sale');
    if (action === 'create_purchase') return aiDocAnswer(intent, 'purchase');
    if (action === 'create_receipt') return aiFundAnswer(intent, 'receipt');
    if (action === 'create_payment') return aiFundAnswer(intent, 'payment');
    if (action === 'create_invoice') return aiInvoiceAnswer(intent);
    if (action === 'create_item') return aiItemAnswer(intent);
    if (action === 'create_partner') return aiPartnerAnswer(intent);
    if (action === 'query_price') {
      const base = itemPriceAnswer(`${intent.entity || ''} ${text}`, intent.priceType);
      if (base && intent.reply) return { ...base, text: `${String(intent.reply).slice(0, 120)}\n${base.text}` };
      return base;
    }
    if (action === 'query') return aiQueryAnswer(intent, text);
    if (action === 'chat') return aiChatAnswer(intent);
    if (action === 'unknown') return aiUnknownAnswer(intent);
    return null;
  }

  // 模型连续失败时短暂熔断，避免每句话都等一次超时
  let aiCooldownUntil = 0;
  const AI_COOLDOWN_MS = 15 * 1000;

  async function tryAiAnswer(text, opts, engineCtx) {
    let cfg = null;
    try {
      cfg = ai.getConfig();
    } catch (_) {
      return null;
    }
    if (!cfg || !cfg.enabled || !cfg.apiKey) return null;
    // 「帮助/能做什么」走本地，因为功能清单写得更准，也省额度
    if (/(帮助|能做什么|怎么用|使用说明|功能列表|你会什么)/.test(compact(text))) return null;
    engineCtx.model = cfg.model || '';
    if (Date.now() < aiCooldownUntil) {
      engineCtx.reason = '模型刚调用失败，暂用本地规则（15 秒后自动重试）';
      return null;
    }
    let intent = null;
    try {
      intent = await ai.parseIntent(cfg, text, store.get(), {
        history: opts && opts.history,
        summary: contextSummary(),
      });
      engineCtx.reason = '';
      aiCooldownUntil = 0;
    } catch (err) {
      engineCtx.reason = err && err.message ? err.message : '模型调用失败';
      aiCooldownUntil = Date.now() + AI_COOLDOWN_MS;
      return null; // 回退本地规则，不阻断对话
    }
    const reply = buildFromIntent(intent, text);
    if (!reply) {
      engineCtx.reason =
        intent && intent.action === '__fallback__'
          ? '模型没有按格式输出，已改用本地规则'
          : '模型没有给出可执行的意图';
      return null;
    }
    engineCtx.engine = 'ai';
    engineCtx.confidence = intent.confidence;
    return reply;
  }

  // v2.0：对话助手不再执行审核，一律引导到单据页面人工审核
  function approveAnswer(text) {
    const state = store.get();
    const no = (text.match(/(?:CG|XS)\d{6,}/i) || [])[0];
    const isPurchase = /进货|采购|CG/i.test(text);
    const kind = isPurchase ? 'purchase' : 'sale';
    const kindText = isPurchase ? '进货单' : '出货单';
    if (no) {
      const upper = String(no).toUpperCase();
      const doc = isPurchase
        ? state.purchases.find((p) => String(p.no).toUpperCase() === upper)
        : state.sales.find((s) => String(s.no).toUpperCase() === upper);
      if (doc) {
        const stateText = doc.status === 'approved' ? '已审核' : doc.status === 'draft' ? '待审核' : '已作废';
        return {
          text: `对话助手不执行审核操作。${kindText} <b>${doc.no}</b> 当前为「${stateText}」，请到${kindText}页面点击「审核」完成${isPurchase ? '入库' : '出库'}。`,
          cards: [docCard(doc, kind)],
          suggestions: ['最近单据', '库存预警'],
        };
      }
    }
    return {
      text: '对话助手不执行单据审核。为保证库存与账目准确，AI 生成的单据一律保存为「待审核」草稿，请在对应单据页面核对明细后手动点击「审核」。',
      cards: [],
      suggestions: ['最近单据', '库存预警'],
    };
  }

  /* ------------------------- 主入口 ------------------------- */

  /** 每条回复都带上来源：本地规则 or 大模型，前端据此显示标记 */
  function finalize(reply, ctx) {
    if (!reply) return reply;
    const isAi = ctx.engine === 'ai';
    const out = { ...reply };
    out.engine = isAi ? 'ai' : 'local';
    out.model = isAi ? ctx.model || '' : '';
    out.engineLabel = isAi
      ? `AI 模型 · ${ctx.model || '大模型'}`
      : ctx.reason
        ? '本地规则 · AI 未生效'
        : '本地规则';
    if (ctx.reason) out.fallbackReason = String(ctx.reason).slice(0, 200);
    if (isAi && ctx.confidence != null) out.confidence = ctx.confidence;
    if (out.pendingId) {
      const p = pending.get(out.pendingId);
      if (p && (p.type === 'create_sale' || p.type === 'create_purchase')) {
        out.edit = docEditData(p.type === 'create_sale' ? 'sale' : 'purchase', p.payload);
      }
    }
    return out;
  }

  async function handle(raw, opts = {}) {
    const ctx = { engine: 'local', model: '', reason: '', confidence: null };
    const text = String(raw || '').trim();
    if (!text) {
      return finalize({ text: '请输入你想查询或操作的内容。', cards: [], suggestions: suggestions.default }, ctx);
    }

    // v2.1：启用大模型后优先让模型理解（失败自动回退本地，不阻断对话）
    const aiReply = await tryAiAnswer(text, opts, ctx);
    const reply = aiReply || (await localRoute(text, ctx));
    return finalize(reply, ctx);
  }

  async function localRoute(text, ctx) {
    const t = compact(text);
    const state = store.get();
    const empty = isBlank();
    const quick = quickSuggestions();

    if (/^(你好|您好|hi|hello|嗨|在吗|早上好|下午好|晚上好)/i.test(t)) {
      return {
        text: empty
          ? `你好，我是钉我 AI 助手。当前账套还没有商品和往来单位，可以先新增资料，再开进货单/出货单。现在是 ${today()}，需要我带你开始吗？`
          : `你好，我是钉我 AI 助手。你可以直接用自然语言查库存、开进货单/出货单、登记收付款、开发票。现在是 ${today()}，今天想处理什么？`,
        cards: [],
        suggestions: empty
          ? quick
          : [
              '本月销售情况',
              '库存预警',
              '向华强电子进货 智能网关 20 台 单价 680',
              '给浙江中控出货 智能网关 5 台 单价 980',
              '收浙江中控货款 10000',
              '给浙江中控开销售发票',
            ],
      };
    }
    if (/(帮助|能做什么|怎么用|使用说明|功能列表|你会什么)/.test(t)) {
      return {
        text: empty
          ? '当前账套是空的，建议按三步开始：\n1. 新增商品：说「新增商品：智能网关 XG-200，单位 台，售价 980」；\n2. 新增客户/供应商：说「新增客户：宁波启明智能，联系人 王工」；\n3. 开进货单：说「向宁波启明智能进货 智能网关 2 台 单价 700」。\n也可以查询库存、销售、应收应付，或让我帮你开票、登记收付款。所有写操作都会先预览，确认后才执行（单据为待审核草稿）。'
          : '我可以完成这些操作：\n1. 查询：库存、库存预警、本月销售/采购、应收应付、最近单据、客户/供应商资料；\n2. 开单：说「向华强电子进货 智能网关 20 台 单价 680」或「给浙江中控出货 智能网关 5 台 单价 980」；\n3. 资金：说「收浙江中控货款 10000 元，银行转账」或「付华强电子货款 8000 元」；\n4. 发票：说「给浙江中控开销售发票 金额 5000」；\n5. 审核：为保证库存与账目准确，审核请到单据页面手动操作，对话不执行审核；\n6. 资料：说「新增商品：…」「新增客户：宁波启明智能，联系人 王工」。\n所有写操作都会先给你预览，确认后才执行；生成的进货/出货单均为「待审核草稿」。',
        cards: [],
        suggestions: quick,
      };
    }

    // 新增资料
    if (/(新增|添加|新建|录入)(一个)?(商品|产品|物料)/.test(t)) return addItemAnswer(text);
    if (/(新增|添加|新建|录入)(一个)?(客户|供应商|往来单位)/.test(t)) return addPartnerAnswer(text);

    // 价格查询：问某个商品的历史进价/售价。必须排在开单判断之前，否则「进货价」会被当成进货单。
    if (/(进货价|采购价|进价|售价|卖价|销售价|成交价|价格|报价|多少钱|什么价)/.test(t)) {
      const looksLikeDoc =
        /(单价|开单|下单|录单|记一笔|帮我开|开个|开张)/.test(t) ||
        /(进货|采购|出货|销售|发货).{0,10}(\d+|[一两二三四五六七八九十])\s*(台|个|件|套|只|箱|包|米|卷|张|对|组)/.test(t);
      if (!looksLikeDoc && findAllItems(text).length) return itemPriceAnswer(text);
    }

    // 发票
    if (/(开票|开发票)/.test(t) || (/发票/.test(t) && /(开|申请|给)/.test(t) && !/(查询|多少|统计|列表|管理|查看)/.test(t))) {
      return invoiceCreateAnswer(text);
    }
    // 收付款
    const isQueryWords = /(多少|查询|统计|列表|情况|明细|报表|账龄|余额)/.test(t);
    const receiptIntent =
      /(收款|回款)/.test(t) || /^收(?!入|益)/.test(t) || /收到.*(款|钱)/.test(t) || /收.*货款/.test(t);
    if (receiptIntent && !/(应收|收款单|收款多少|收款额|回款情况)/.test(t) && !isQueryWords) {
      return receiptAnswer(text, 'receipt');
    }
    const paymentIntent = /(付款|支付|付给)/.test(t) || /^付(?!出|费)/.test(t) || /付.*货款/.test(t);
    if (paymentIntent && !/(应付|付款单|付款多少|付款额|付款情况)/.test(t) && !isQueryWords) {
      return receiptAnswer(text, 'payment');
    }

    // 审核
    if (/(审核|过账|入库|出库)/.test(t) && /((CG|XS)\d{6,}|进货单|出货单|最近|刚才|上一张)/i.test(t)) {
      return approveAnswer(text);
    }

    // 查询类
    // 开放性问题先落地：赚了多少钱 / 利润 / 毛利 / 上个月卖了多少
    if (/(卖得最好|销量|最畅销|热销|排行|排名|top|卖得最多)/i.test(t)) return rankAnswer(text);
    if (/(赚了|赚多少|挣了|挣多少|毛利|利润率|利润|盈利|净赚|赚不赚|亏了)/.test(t)) {
      return profitAnswer(text);
    }
    if (/(上个月|上月|上上个月|去年).{0,8}(卖|销售|营业额|业绩|做了多少)/.test(t)) {
      return profitAnswer(text, '', 'sales');
    }
    // 往来单位资料（联系人/电话/地址/税号），简称或错名也能对上
    if (
      /(联系人|联系电话|电话|手机号|地址|税号|信用代码|开户行|信用额度|档案|资料)/.test(t) &&
      !/(新增|添加|新建|修改|录入|编辑)/.test(t)
    ) {
      if (findPartnerLoose(text, 'customer') || findPartnerLoose(text, 'supplier')) return partnerInfoAnswer(text);
    }
    if (/(预警|缺货|安全库存|库存不足)/.test(t) || /(库存|存货|仓库|剩多少|还有多少)/.test(t)) {
      if (!/(销售|出货|卖)/.test(t)) return stockAnswer(text);
    }
    if (/(应收|欠款|未收|回款情况)/.test(t)) return financeAnswer(text);
    if (/(应付|欠供应商)/.test(t)) return financeAnswer(text);
    if (/(销售|出货|卖了|营业额)/.test(t) && /(多少|额|统计|情况|报表|趋势|排行|top|本月|今天|这个月|最近|分析)/i.test(t)) {
      return salesAnswer(text);
    }
    if (/(采购|进货)/.test(t) && /(多少|额|统计|情况|报表|趋势|本月|今天|这个月|最近|分析)/.test(t)) {
      return purchaseAnswer(text);
    }
    if (/(最近|最新).*(单|单据)|单据列表|订单列表/.test(t)) return recentAnswer(text);
    if (/(发票)/.test(t) && /(查询|多少|统计|列表|查看|情况)/.test(t)) return invoiceAnswer(text);
    if (/(客户|供应商|往来单位)/.test(t) && /(查|列表|多少|资料|哪些|哪些客户|哪些供应商)/.test(t)) {
      return partnerAnswer(text);
    }

    // 开单
    if (/(进货|采购入库|采购)/.test(t)) return createDocAnswer(text, 'purchase');
    if (/(出货|销售|发货|开单)/.test(t)) return createDocAnswer(text, 'sale');

    // 兜底：再尝试库存关键词
    if (state.items.some((i) => itemAliases(i).some((a) => t.includes(a)))) return stockAnswer(text);

    const fallback = empty
      ? '我暂时没理解这句话。当前账套是空的，可以先说「新增客户：宁波启明智能，联系人 王工」或「新增商品：智能网关 XG-200，单位 台，售价 980」，也可以问我「你能做什么」。'
      : '我暂时没理解这句话。你可以试试：查询「本月销售情况」「库存预警」「应收款情况」，开单「向华强电子进货 智能网关 20 台 单价 680」，或问我「你能做什么」。';
    return {
      text: fallback,
      cards: [],
      options: empty
        ? ['新增客户', '新增商品', '本月销售情况', '库存预警']
        : ['本月毛利', '上个月毛利', '本月销售情况', '库存预警'],
      suggestions: quick,
    };
  }

  function confirm(pendingId, ok) {
    const out = doConfirm(pendingId, ok);
    // 确认执行由本机账套完成，来源统一标注为「本地执行」
    return { ...out, engine: 'local', engineLabel: '本地执行' };
  }

  function update(pendingId, patch) {
    const item = pending.get(String(pendingId || ''));
    if (!item) return { error: true, text: '这个操作已失效，请重新发起。', cards: [] };
    if (item.type !== 'create_sale' && item.type !== 'create_purchase') {
      return { error: true, text: '这个操作暂不支持修改。', cards: [] };
    }
    try {
      const docType = item.type === 'create_sale' ? 'sale' : 'purchase';
      const applied = applyDocPatch(docType, item.payload, patch);
      item.payload = applied.payload;
      item.summary = applied.summary;
      item.createdAt = Date.now();
      const isPurchase = docType === 'purchase';
      const partner = store.get().partners.find(
        (p) => p.id === (isPurchase ? applied.payload.supplierId : applied.payload.customerId)
      );
      return {
        ok: true,
        pendingId: item.id,
        text: '已按你的修改更新预览，请核对后再点「确认执行」。',
        cards: [previewCard(docType, applied.payload, partner, editLinesFromPayload(applied.payload))],
        edit: applied.edit,
        suggestions: isPurchase ? suggestions.purchase : suggestions.sale,
      };
    } catch (err) {
      return { error: true, text: `修改失败：${err.message}`, cards: [] };
    }
  }

  function doConfirm(pendingId, ok) {
    const item = pending.get(pendingId);
    if (!item) return { text: '这个操作已失效，请重新发起。', cards: [] };
    pending.delete(pendingId);
    if (!ok) return { text: '好的，已取消本次操作。', cards: [] };
    try {
      switch (item.type) {
        case 'create_purchase': {
          // v2.0：对话生成的单据一律为待审核草稿，不自动审核、不动库存
          const doc = service.createPurchase({ ...item.payload, approve: false });
          return {
            text: `进货单 ${doc.no} 已生成（待审核草稿），请到进货单页面核对明细后点击「审核」入库。`,
            cards: [docCard(doc, 'purchase')],
            refresh: true,
            suggestions: suggestions.purchase,
          };
        }
        case 'create_sale': {
          // v2.0：对话生成的单据一律为待审核草稿，不自动审核、不动库存
          const doc = service.createSale({ ...item.payload, approve: false });
          return {
            text: `出货单 ${doc.no} 已生成（待审核草稿），请到出货单页面核对明细后点击「审核」出库。`,
            cards: [docCard(doc, 'sale')],
            refresh: true,
            suggestions: suggestions.sale,
          };
        }
        case 'approve_purchase':
        case 'approve_sale': {
          return {
            text: '对话助手不执行审核操作，请到单据页面人工审核。',
            cards: [],
            refresh: true,
          };
        }
        case 'create_receipt': {
          const doc = service.createReceipt(item.payload);
          return {
            text: `收款单 ${doc.no} 已登记，本次核销 ${money(doc.allocated)}，${
              doc.unallocated > 0 ? `预收 ${money(doc.unallocated)}` : '已全额核销'
            }。`,
            cards: [
              {
                type: 'doc',
                title: `收款单 · ${doc.no}`,
                subtitle: '资金已入账',
                fields: [
                  ['客户', doc.partnerName],
                  ['收款金额', money(doc.amount)],
                  ['结算方式', doc.method],
                  ['核销金额', money(doc.allocated)],
                  ['预收金额', money(doc.unallocated)],
                ],
                lines: [],
                totalLabel: '收款金额',
                total: doc.amount,
              },
            ],
            refresh: true,
            suggestions: suggestions.finance,
          };
        }
        case 'create_payment': {
          const doc = service.createPayment(item.payload);
          return {
            text: `付款单 ${doc.no} 已登记，本次核销 ${money(doc.allocated)}，${
              doc.unallocated > 0 ? `预付 ${money(doc.unallocated)}` : '已全额核销'
            }。`,
            cards: [
              {
                type: 'doc',
                title: `付款单 · ${doc.no}`,
                subtitle: '资金已支付',
                fields: [
                  ['供应商', doc.partnerName],
                  ['付款金额', money(doc.amount)],
                  ['结算方式', doc.method],
                  ['核销金额', money(doc.allocated)],
                  ['预付金额', money(doc.unallocated)],
                ],
                lines: [],
                totalLabel: '付款金额',
                total: doc.amount,
              },
            ],
            refresh: true,
            suggestions: suggestions.finance,
          };
        }
        case 'create_invoice': {
          const doc = service.createInvoice(item.payload);
          return {
            text: `发票 ${doc.no} 已开具，价税合计 ${money(doc.amount)}，税额 ${money(doc.taxAmount)}。`,
            cards: [
              {
                type: 'doc',
                title: `${doc.typeText} · ${doc.no}`,
                subtitle: '发票已开具',
                fields: [
                  ['往来单位', doc.partnerName],
                  ['发票号码', doc.invoiceNo],
                  ['开票金额', money(doc.amount)],
                  ['税率 / 税额', `${doc.taxRate}% / ${money(doc.taxAmount)}`],
                ],
                lines: [],
                totalLabel: '价税合计',
                total: doc.amount,
              },
            ],
            refresh: true,
            suggestions: suggestions.invoice,
          };
        }
        case 'create_item': {
          const doc = service.createItem(item.payload);
          return {
            text: `商品「${doc.name} ${doc.spec}」已创建，编码 ${doc.code}。`,
            cards: [],
            refresh: true,
            suggestions: ['商品资料', '库存预警'],
          };
        }
        case 'create_partner': {
          const doc = service.createPartner(item.payload);
          return {
            text: `${doc.typeText}「${doc.name}」已创建，编号 ${doc.code}。`,
            cards: [],
            refresh: true,
            suggestions: ['客户列表', '供应商列表'],
          };
        }
        default:
          return { text: '未知操作。', cards: [] };
      }
    } catch (err) {
      return { text: `操作失败：${err.message}`, cards: [], error: true };
    }
  }

  return { handle, confirm, update };
}

module.exports = { createChat, applyDocPatch, docEditData };
