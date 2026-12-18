'use strict';

/* ============================================================
   钉我进销存 · 大模型接入（OpenAI 兼容协议）
   - 支持预设厂商（DeepSeek / 通义 / 智谱 / Kimi / OpenAI）与自定义接口
   - API Key 仅保存在本机账套，前端只拿到掩码，不回传明文
   - 只负责「理解一句话 → 结构化意图」，不直接改账套
   ============================================================ */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { today, round, beijingISO } = require('./util');

const PRESETS = {
  deepseek: {
    label: 'DeepSeek 深度求索',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    hint: '国内直连、性价比高，推荐首选',
  },
  qwen: {
    label: '通义千问（阿里云百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    hint: '使用 DashScope API Key',
  },
  zhipu: {
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    hint: 'glm-4-flash 有免费额度',
  },
  moonshot: {
    label: 'Kimi（月之暗面）',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    hint: '',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: '需要可访问的网络环境',
  },
  custom: {
    label: '自定义（OpenAI 兼容）',
    baseUrl: '',
    model: '',
    hint: '任何兼容 /chat/completions 的服务，含本地 Ollama（如 http://127.0.0.1:11434/v1）',
  },
};

const DEFAULT_CONFIG = {
  enabled: false,
  provider: 'deepseek',
  baseUrl: PRESETS.deepseek.baseUrl,
  model: PRESETS.deepseek.model,
  apiKey: '',
  timeout: 30,
  // v2.1 放开的两个旋钮：理解风格 + 多轮记忆
  freedom: 'loose',
  historyTurns: 6,
};

const FREEDOM = {
  loose: { label: '宽松自然', temperature: 0.3, hint: '像同事一样理解口语、省略与错别字' },
  strict: { label: '严谨精确', temperature: 0.1, hint: '只按字面解析，宁可反问也不猜' },
};

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function maskKey(key) {
  const s = String(key || '');
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

/** 规范化配置：选项缺省时沿用上一次的值；掩码回传时保留原 Key */
function normalize(raw = {}, prev = DEFAULT_CONFIG) {
  const provider = PRESETS[raw.provider] ? raw.provider : prev.provider || 'deepseek';
  const preset = PRESETS[provider] || PRESETS.custom;
  const baseUrl = String(raw.baseUrl == null ? prev.baseUrl || preset.baseUrl || '' : raw.baseUrl)
    .trim()
    .replace(/\/+$/, '');
  const model = String(raw.model == null ? prev.model || preset.model || '' : raw.model).trim();
  let apiKey = raw.apiKey == null ? prev.apiKey || '' : String(raw.apiKey).trim();
  // 前端回传的掩码（含 *）不代表新 Key，保留原值
  if (apiKey && apiKey.includes('*')) apiKey = prev.apiKey || '';
  const timeout = Math.max(5, Math.min(120, Number(raw.timeout) || Number(prev.timeout) || 30));
  const freedom = FREEDOM[raw.freedom] ? raw.freedom : FREEDOM[prev.freedom] ? prev.freedom : 'loose';
  const turnsRaw = raw.historyTurns == null ? prev.historyTurns : Number(raw.historyTurns);
  const historyTurns = Math.max(0, Math.min(20, Number.isFinite(turnsRaw) ? Math.floor(turnsRaw) : 6));
  return {
    enabled: raw.enabled == null ? !!prev.enabled : !!raw.enabled,
    provider,
    baseUrl,
    model,
    apiKey,
    timeout,
    freedom,
    historyTurns,
  };
}

function getConfig() {
  const state = store.get();
  const raw = (state.settings && state.settings.ai) || {};
  return normalize(raw, DEFAULT_CONFIG);
}

function saveConfig(raw = {}) {
  const state = store.get();
  state.settings.ai = normalize(raw, getConfig());
  store.save();
  return state.settings.ai;
}

/** 返回给前端的安全视图（不含明文 Key） */
function publicConfig(cfg) {
  const c = cfg || getConfig();
  return {
    enabled: !!c.enabled,
    provider: c.provider,
    baseUrl: c.baseUrl,
    model: c.model,
    timeout: c.timeout,
    freedom: c.freedom || 'loose',
    freedomLabel: (FREEDOM[c.freedom] || FREEDOM.loose).label,
    historyTurns: c.historyTurns == null ? 6 : c.historyTurns,
    hasKey: !!c.apiKey,
    apiKeyMask: maskKey(c.apiKey),
    presets: Object.entries(PRESETS).map(([key, p]) => ({
      key,
      label: p.label,
      baseUrl: p.baseUrl,
      model: p.model,
      hint: p.hint,
    })),
  };
}

/** 把一次模型调用写入 data/ai-calls.log（JSON Lines，保留最近 300 条） */
const CALL_LOG = path.join(__dirname, '..', 'data', 'ai-calls.log');

function logCall(entry) {
  try {
    const line = JSON.stringify({ time: beijingISO(), ...entry });
    fs.mkdirSync(path.dirname(CALL_LOG), { recursive: true });
    fs.appendFileSync(CALL_LOG, `${line}\n`, 'utf8');
    // 简单滚动，避免长期运行无限增长
    const raw = fs.readFileSync(CALL_LOG, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    if (lines.length > 300) {
      fs.writeFileSync(CALL_LOG, `${lines.slice(-300).join('\n')}\n`, 'utf8');
    }
  } catch (_) {
    /* 日志失败不影响业务 */
  }
}

function recentCalls(limit = 20) {
  try {
    const raw = fs.readFileSync(CALL_LOG, 'utf8');
    return raw
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .reverse()
      .map((s) => {
        try {
          return JSON.parse(s);
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

/** 把 HTTP 状态翻译成用户能看懂的失败原因，便于区分 Key、限流、服务端与网络 */
function describeHttpError(status, msg) {
  const detail = msg ? `：${msg}` : '';
  if (status === 401 || status === 403) return `API Key 无效或无权限（${status}）${detail}`;
  if (status === 402) return `账户余额不足（402）${detail}`;
  if (status === 429) return `调用太频繁被限流（429），稍等几秒再试${detail}`;
  if (status === 404) return `接口地址或模型名不对（404）${detail}`;
  if (status >= 500) return `模型服务端异常（${status}）${detail}`;
  return `模型接口返回错误（${status}）${detail}`;
}

/** 调用 OpenAI 兼容的 /chat/completions（失败自动重试一次：限流/5xx/超时） */
async function chatCompletion(cfg, messages, opts = {}) {
  if (typeof fetch !== 'function') throw fail('当前运行环境不支持网络请求', 500);
  if (!cfg.baseUrl) throw fail('请填写接口地址（Base URL）');
  if (!cfg.model) throw fail('请填写模型名称');
  if (!cfg.apiKey) throw fail('请填写 API Key');
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const timeoutMs = Math.max(5, Number(opts.timeout || cfg.timeout) || 30) * 1000;
  const retries = opts.retries == null ? 1 : Math.max(0, Number(opts.retries) || 0);
  const kind = opts.kind || 'chat';
  const totalStart = Date.now();

  const once = async (attempt) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: opts.temperature == null ? 0.1 : opts.temperature,
          stream: false,
          ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
        }),
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = null;
      }
      if (!res.ok) {
        const detail =
          (data && data.error && (data.error.message || data.error.code)) ||
          (data && data.message) ||
          text.slice(0, 200) ||
          '';
        const err = fail(describeHttpError(res.status, detail), 502);
        err.httpStatus = res.status;
        err.retryable = res.status === 429 || res.status >= 500;
        throw err;
      }
      const content =
        data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!content) throw fail('模型没有返回内容，可能触发了内容过滤或输出上限', 502);
      return {
        content: String(content),
        usage: data && data.usage,
        finish: data && data.choices && data.choices[0] && data.choices[0].finish_reason,
        attempt,
      };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        const e = fail(`模型接口超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络或接口地址`, 504);
        e.retryable = true;
        throw e;
      }
      if (err && err.status) throw err;
      const e = fail(`连接模型接口失败：${err && err.message ? err.message : err}`, 502);
      e.retryable = true;
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  let lastErr = null;
  for (let i = 0; i <= retries; i += 1) {
    try {
      const r = await once(i + 1);
      if (opts.meta) {
        Object.assign(opts.meta, { usage: r.usage, finish: r.finish, attempt: r.attempt, content: r.content });
      }
      if (!opts.silent) {
        logCall({
          kind,
          ok: true,
          ms: Date.now() - totalStart,
          model: cfg.model,
          promptTokens: r.usage && r.usage.prompt_tokens,
          completionTokens: r.usage && r.usage.completion_tokens,
          finish: r.finish,
          attempt: r.attempt,
          chars: r.content.length,
        });
      }
      return r.content;
    } catch (err) {
      lastErr = err;
      const canRetry = i < retries && err && err.retryable;
      if (!canRetry) {
        if (!opts.silent) {
          logCall({
            kind,
            ok: false,
            ms: Date.now() - totalStart,
            model: cfg.model,
            status: err && err.httpStatus,
            attempt: i + 1,
            error: err && err.message ? err.message : String(err),
          });
        }
        throw err;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastErr || fail('模型调用失败', 502);
}

function partnerRoles(p) {
  if (Array.isArray(p.roles) && p.roles.length) return p.roles;
  if (p.type === 'both') return ['customer', 'supplier'];
  return [p.type];
}

/** 从一句话（含历史）里切出可用于匹配的片段，用于只把相关候选发给模型 */
function keywordsOf(texts) {
  const out = new Set();
  const raw = Array.isArray(texts) ? texts.join(' ') : String(texts || '');
  const blocks = raw.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/).filter(Boolean);
  for (const b of blocks) {
    if (b.length >= 2) out.add(b);
    // 英文/型号片段：G40、XG-200、D2
    for (const latin of b.match(/[A-Za-z0-9]{2,}/g) || []) out.add(latin);
    // 中文连续段：做 2~6 字滑窗，覆盖「中控」「二十台」这类切分
    for (const cn of b.match(/[\u4e00-\u9fa5]+/g) || []) {
      if (cn.length >= 2) out.add(cn);
      const max = Math.min(6, cn.length);
      for (let len = max; len >= 2; len -= 1) {
        for (let i = 0; i + len <= cn.length; i += 1) out.add(cn.slice(i, i + len));
      }
    }
  }
  return [...out];
}

function scoreOf(haystack, keywords) {
  let best = 0;
  const s = String(haystack || '');
  for (const k of keywords) {
    if (s.includes(k) && k.length > best) best = k.length;
  }
  return best;
}

/** 只挑和这句话相关的商品/单位，控制上下文体积（直接决定响应速度） */
function pickCandidates(list, keywords, label, limit, fallbackLimit) {
  if (!keywords.length) {
    return { picked: list.slice(0, limit + fallbackLimit), hit: 0 };
  }
  const scored = [];
  for (const x of list) {
    const hay = label(x);
    const sc = scoreOf(hay, keywords);
    if (sc > 0) scored.push({ x, sc });
  }
  scored.sort((a, b) => b.sc - a.sc);
  const picked = [];
  const seen = new Set();
  for (const { x } of scored.slice(0, limit)) {
    picked.push(x);
    seen.add(x.id || x.name);
  }
  // 命中已经足够多时不再补位：候选越聚焦，模型判断越准、响应越快
  const enough = scored.length >= Math.min(8, limit);
  // 命中很少时只补少量常用项，不把整张商品表塞进去
  const cap = scored.length ? Math.max(12, Math.min(limit, scored.length * 3)) : limit;
  if (!enough && picked.length < cap) {
    const rest = list.filter((x) => !seen.has(x.id || x.name));
    rest.sort(
      (a, b) =>
        (Number(b.stock) || 0) + (Number(b.salePrice) || 0) - ((Number(a.stock) || 0) + (Number(a.salePrice) || 0))
    );
    for (const x of rest) {
      if (picked.length >= cap) break;
      const key = x.id || x.name;
      if (seen.has(key)) continue;
      picked.push(x);
      seen.add(key);
    }
  }
  return { picked, hit: Math.min(scored.length, limit) };
}

/** 把账套里的商品与往来单位压缩成模型可读的上下文 */
function buildContext(state, texts) {
  const keywords = keywordsOf(texts || []);
  const allItems = state.items || [];
  const partners = state.partners || [];
  const customersAll = partners.filter((p) => partnerRoles(p).includes('customer'));
  const suppliersAll = partners.filter((p) => partnerRoles(p).includes('supplier'));

  const itemPick = pickCandidates(
    allItems,
    keywords,
    (i) => `${i.name} ${i.spec || ''} ${i.code || ''} ${(i.aliases || []).join(' ')}`,
    keywords.length ? 40 : 60,
    0
  );
  const custPick = pickCandidates(
    customersAll,
    keywords,
    (p) => `${p.name} ${(p.aliases || []).join(' ')}`,
    keywords.length ? 24 : 40,
    0
  );
  const supPick = pickCandidates(
    suppliersAll,
    keywords,
    (p) => `${p.name} ${(p.aliases || []).join(' ')}`,
    16,
    0
  );

  const items = itemPick.picked.map((i) => {
    const spec = i.spec ? `/${i.spec}` : '';
    return `${i.name}${spec}|售${Number(i.salePrice) || 0}|进${Number(i.purchasePrice) || 0}|存${Number(i.stock) || 0}`;
  });
  const nameWithAlias = (p) => {
    const alias = (p.aliases || []).filter((a) => a && a !== p.name).slice(0, 3);
    return alias.length ? `${p.name}（又叫：${alias.join('、')}）` : p.name;
  };
  const customers = custPick.picked.map(nameWithAlias);
  const suppliers = supPick.picked.map(nameWithAlias);

  // 最近单据：让模型能理解「上周那笔」「刚才那张单」
  const recent = []
    .concat((state.purchases || []).map((d) => ({ ...d, _kind: '进货' })))
    .concat((state.sales || []).map((d) => ({ ...d, _kind: '出货' })))
    .sort((a, b) => `${b.date}${b.createdAt || ''}`.localeCompare(`${a.date}${a.createdAt || ''}`))
    .slice(0, 6)
    .map((d) => {
      const partner = d._kind === '进货' ? d.supplierName : d.customerName;
      const status = d.status === 'approved' ? (d._kind === '进货' ? '已入库' : '已出库') : d.status === 'void' ? '已作废' : '待审核';
      return `${d.no}|${d._kind}|${partner || '-'}|${Math.round(Number(d.total) || 0)}|${status}|${d.date}`;
    });
  const lowStock = (state.items || [])
    .filter((i) => Number(i.stock) <= Number(i.safetyStock))
    .slice(0, 8)
    .map((i) => `${i.name} 剩${Number(i.stock) || 0}${i.unit || ''}`);
  return {
    items,
    customers,
    suppliers,
    recent,
    lowStock,
    company: (state.settings && state.settings.companyName) || '',
    defaultTaxRate: Number(state.settings && state.settings.taxRate) || 13,
    itemTotal: allItems.length,
    customerTotal: customersAll.length,
    supplierTotal: suppliersAll.length,
    partnerTotal: partners.length,
    narrowed: keywords.length > 0,
  };
}

/* v2.1：把「死板的解析器」放开成「懂人话的助理」。
   - 允许口语、省略、倒装、错别字、同音字、拼音/英文混写
   - 允许闲聊与追问，但绝不编造数字、不执行审核 */
const SYSTEM_RULES = [
  '你是「钉我进销存」的业务助理，说话像这家公司的老同事：自然、简短、不打官腔，不用模板套话。',
  '把用户这一句话理解清楚，输出一个 JSON 对象。只输出 JSON，不要 markdown 代码块，不要在 JSON 前后加解释。',
  'JSON 字段：',
  '{"action":"create_sale|create_purchase|create_receipt|create_payment|create_invoice|create_item|create_partner|query_price|query|chat|unknown",',
  ' "reply":"用中文自然回应用户，1~3 句，可以口语化",',
  ' "partner":"往来单位名称","entity":"用户提到的对象原话","date":"YYYY-MM-DD","taxRate":13,',
  ' "priceMode":"taxInclusive|taxExclusive","lines":[{"name":"商品名称","qty":1,"price":0}],',
  ' "amount":0,"method":"银行转账|微信收款|支付宝|现金|承兑汇票","invoiceType":"sales|purchase",',
  ' "priceType":"buy|sell",',
  ' "query":"stock|sales|purchase|finance|invoice|recent|partner|item|profit|rank",',
  ' "period":"thisMonth|lastMonth|thisYear|YYYY-MM",',
  ' "item":{"name":"","spec":"","unit":"","purchasePrice":0,"salePrice":0,"safetyStock":0},',
  ' "partnerInfo":{"name":"","contact":"","phone":"","address":"","type":"customer|supplier"},',
  ' "confidence":0.9}',
  '理解要求：',
  '1. 用户是老板或业务员，说话随意，常有口语、省略、倒装、错别字、同音字、地方说法、中英混写、拼音首字母。要结合业务常识猜真实意思，别死抠字面。',
  '   例：「老王那再拿二十台网关，还是老价」→ 给客户老王出货 20 台网关，价格用资料价。',
  '   例：「中控要五个交换机」→ 客户中控要 5 台交换机，create_sale。',
  '   例：「进点货，华强那边二十台」→ create_purchase，供应商华强，20 台。',
  '   例：「上周那笔款收了」→ create_receipt，金额按最近未收单据（amount 可填 0 由系统按未收金额处理）。',
  '2. 商品与单位名称可以是简称、别名、错别字，尽量对齐「商品」「客户」「供应商」清单里的原始名称；对不上就保留用户原话，系统会再模糊匹配。',
  '3. 数量支持中文数字（两/二十/一打/半箱/几台）与省略，换算成数字；没说数量时 qty=1。价格没提时 price=0（表示用资料价）。',
  '4. 没说日期用今天；没说税率用账套默认税率；「不含税/未税/裸价」用 taxExclusive，否则 taxInclusive。',
  '5. 一句话里有多件事，只处理最主要的一件，其余在 reply 里用一句人话提醒分开说。',
  '6. 纯闲聊、问概念、问怎么用、问建议，action=chat，直接用你的知识自然回答，不要硬套单据。',
  '7. 查数据（库存/销售/采购/应收应付/发票/单据/客户资料/经营情况）action=query，并在 query 里选主题；实体名放 entity。',
  '7.0 「赚了多少钱 / 挣了多少 / 利润 / 毛利 / 盈利 / 净赚」这类开放说法，本质是查毛利 → action=query，query=profit。不要当成闲聊，也不要自己报数字。',
  '7.0.1 时间词写进 period：这个月/本月=thisMonth，上个月/上月=lastMonth，今年=thisYear，去年=lastYear，具体月份用 YYYY-MM（如 2026-10）。「上个月赚了多少」→ query=profit，period=lastMonth。',
  '7.0.2 问「上个月卖了多少 / 这个月销售额」也是 query=sales，并把时间词写进 period；系统按 period 汇总。',
  '7.1 问某个商品的历史进货价/采购价/售价/成交价（例如「Y3s 的进货价多少」「这个摄像头最近拿货多少钱」）→ action=query_price，entity 填商品名或型号原话（必须保留用户的写法，如 Y3s）。问进价 priceType=buy，问卖价 priceType=sell。系统会去进货单/出货单明细里查全部成交记录。',
  '7.2 query_price 时 reply 只说一句「我查一下…」，绝对不要在 reply 里报价格数字，价格由系统从单据里取。',
  '8. 严禁编造任何具体金额、库存数、单号、日期。reply 里不要出现你没有把握的数字，需要数字时交给系统查。',
  '9. 你不执行审核，也不能声称已审核、已入库、已出库；生成的单据都是待审核草稿。',
  '10. 实在判断不了，action=unknown，reply 里用一句人话问清楚缺什么，不要输出模板提示语。',
  '11. 系统能查：按月的销售/采购/毛利（支持本月、上月、指定月份、今年）、库存与预警、应收应付账龄、最近单据、发票、客户供应商资料、商品历史进价/售价。超出范围时 reply 里先说明，别假装查到了。',
  '12. 用户催得急或说得含糊时，可以先用一句人话确认你的理解（例如「按 20 台、资料价先记，对吧」），再给 action，不要反复追问。',
  '12.1 问某个单位的联系人/电话/地址/税号/开户行/信用额度/档案资料 → action=query，query=partner，entity 填单位名或简称（如「德广」）。系统会去往来单位档案里查，你不要凭空回答联系人。「德广电子的税号是多少」是查单位资料，绝不是查库存。',
  '12.2 问「哪个商品卖得最好 / 销量排行 / 最畅销 / 卖得最多 / 热销商品」→ action=query，query=rank；按金额排还是按数量排不确定时默认按金额。时间词同样写进 period。',
  '【硬性格式】不管用户问什么，你的回复第一个字符必须是 {，最后一个字符必须是 }。即使你能直接回答，也必须把回答放进 JSON 的 reply 字段，绝对不要输出裸文本句子。',
];

/** 从模型回复里提取 JSON（容忍 ```json 包裹、前后说明文字、嵌套对象） */
function extractJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  for (let start = body.indexOf('{'); start >= 0; start = body.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let i = start; i < body.length; i += 1) {
      const ch = body[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const out = JSON.parse(body.slice(start, i + 1));
            if (out && typeof out === 'object') return out;
          } catch (_) {
            break;
          }
        }
      }
    }
  }
  return null;
}

const ACTION_ALIAS = {
  sale: 'create_sale',
  createsale: 'create_sale',
  purchase: 'create_purchase',
  createpurchase: 'create_purchase',
  receipt: 'create_receipt',
  cretereceipt: 'create_receipt',
  payment: 'create_payment',
  invoice: 'create_invoice',
  createinvoice: 'create_invoice',
  item: 'create_item',
  additem: 'create_item',
  createitem: 'create_item',
  partner: 'create_partner',
  customer: 'create_partner',
  supplier: 'create_partner',
  addpartner: 'create_partner',
  createpartner: 'create_partner',
  query_stock: 'query',
  querystock: 'query',
  query_sales: 'query',
  query_purchase: 'query',
  query_finance: 'query',
  query_invoice: 'query',
  query_recent: 'query',
  price: 'query_price',
  queryprice: 'query_price',
  pricequery: 'query_price',
  query_price: 'query_price',
  pricelist: 'query_price',
  pricehistory: 'query_price',
  purchaseprice: 'query_price',
  querypurchaseprice: 'query_price',
  ask: 'chat',
  talk: 'chat',
  greeting: 'chat',
  help: 'chat',
  unknown: 'unknown',
  none: 'unknown',
};

function num(v) {
  if (typeof v === 'number') return v;
  const m = String(v == null ? '' : v).replace(/[¥￥,，\s]/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

/** 模型输出偶尔不规整：action 变体、lines 是字符串、数量带单位。这里统一兜底 */
function normalizeIntent(raw) {
  const out = raw && typeof raw === 'object' ? { ...raw } : {};
  const key = String(out.action || '').trim();
  out.action = ACTION_ALIAS[key] || ACTION_ALIAS[key.toLowerCase()] || key || 'unknown';

  const rawLines = Array.isArray(out.lines)
    ? out.lines
    : typeof out.lines === 'string'
      ? out.lines.split(/[；;\n、]/).filter(Boolean)
      : [];
  out.lines = rawLines
    .map((l) => {
      if (typeof l === 'string') {
        const m = l.match(/(.+?)\s*[*×xX]?\s*(\d+(?:\.\d+)?)\s*(?:台|个|件|套|只|箱|包|米|卷|张|支|条|片|组|对|批)?\s*(?:单价|价)?\s*[¥￥]?\s*(\d+(?:\.\d+)?)?/);
        return m ? { name: m[1].trim(), qty: num(m[2]) || 1, price: num(m[3]) } : { name: l.trim(), qty: 1, price: 0 };
      }
      if (!l || typeof l !== 'object') return null;
      return {
        name: String(l.name || l.item || l.title || '').trim(),
        qty: num(l.qty || l.quantity || l.count) || 1,
        price: num(l.price || l.unitPrice || l.rate),
      };
    })
    .filter((l) => l && l.name);

  out.amount = num(out.amount);
  if (out.taxRate != null && out.taxRate !== '') out.taxRate = num(out.taxRate);
  out.method = String(out.method || '').trim();
  const pt = String(out.priceType || '');
  out.priceType = /sell|售价|卖价|销售/i.test(pt) ? 'sell' : /buy|进价|采购价/i.test(pt) ? 'buy' : '';
  out.partner = String(out.partner || out.customer || out.supplier || '').trim();
  out.entity = String(out.entity || '').trim();
  out.reply = String(out.reply || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 400);
  // 查询类回复里绝不能出现模型自己编的数字或字段值（金额/库存/税号都可能造假）
  if (/^query/.test(out.action)) {
    const claiming = /(税号|电话|联系人|地址|开户行|金额|库存|毛利|利润|销售额|价格|单价|成本|余额)[是为:：]/;
    out.reply = out.reply
      .split(/(?<=[。！？\n])/)
      .filter((s) => !/\d/.test(s) && !claiming.test(s))
      .join('')
      .trim();
  }
  if (!out.query && out.action === 'query') out.query = 'stock';
  out.query = String(out.query || '').toLowerCase();
  const periodMap = {
    thismonth: 'thisMonth',
    this_month: 'thisMonth',
    '本月': 'thisMonth',
    '这个月': 'thisMonth',
    lastmonth: 'lastMonth',
    last_month: 'lastMonth',
    '上月': 'lastMonth',
    '上个月': 'lastMonth',
    thisyear: 'thisYear',
    this_year: 'thisYear',
    '今年': 'thisYear',
    lastyear: 'lastYear',
    last_year: 'lastYear',
    '去年': 'lastYear',
  };
  const rawPeriod = String(out.period || '').trim();
  if (periodMap[rawPeriod.toLowerCase()]) out.period = periodMap[rawPeriod.toLowerCase()];
  else if (/^\d{4}-\d{2}$/.test(rawPeriod) || /^\d{4}$/.test(rawPeriod)) out.period = rawPeriod;
  else out.period = '';
  const c = Number(out.confidence);
  out.confidence = Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : 0.8;
  return out;
}

async function parseIntent(cfg, message, state, opts = {}) {
  const freedom = cfg.freedom === 'strict' ? FREEDOM.strict : FREEDOM.loose;
  const summary = opts.summary || null;
  const turns = Math.max(0, Number(cfg.historyTurns) || 0);
  const history = (Array.isArray(opts.history) ? opts.history : [])
    .filter((h) => h && h.text && (h.role === 'user' || h.role === 'assistant'))
    .slice(-turns * 2)
    .map((h) => ({ role: h.role, content: String(h.text).slice(0, 300) }));

  // 只把和这句话相关的商品/单位发给模型：上下文从 1.2 万 token 降到 2 千左右，
  // 响应时间从 6~8 秒降到 1~2 秒，判断也更准。
  const ctx = buildContext(state, [String(message || ''), ...history.filter((h) => h.role === 'user').map((h) => h.content)]);

  const system = [
    ...SYSTEM_RULES,
    `今天是 ${today()}。${ctx.company ? `当前账套公司：${ctx.company}。` : ''}默认税率 ${ctx.defaultTaxRate}%。`,
    summary ? `【经营摘要】${summary}` : '',
    `【商品】名称/规格|售价|进价|库存（账套共 ${ctx.itemTotal} 个，以下是和这句话最相关的 ${ctx.items.length} 个）`,
    ctx.items.join('\n') || '（暂无商品）',
    `【客户】共 ${ctx.customerTotal} 家，相关候选：${ctx.customers.join('、') || '（暂无客户）'}`,
    `【供应商】共 ${ctx.supplierTotal} 家，相关候选：${ctx.suppliers.join('、') || '（暂无供应商）'}`,
    ctx.recent.length ? `【最近单据】单号|类型|往来单位|金额|状态|日期\n${ctx.recent.join('\n')}` : '',
    ctx.lowStock.length ? `【库存预警】${ctx.lowStock.join('；')}` : '',
    freedom === 'strict'
      ? '【理解风格】严谨：只按字面解析，信息不足就反问，不要猜测。'
      : '【理解风格】宽松：大胆按业务常识补全，宁可猜一次再让用户确认。',
  ]
    .filter(Boolean)
    .join('\n');

  // 解析失败（模型返回了自然语言或被截断）重试一次，并把原文反馈给它要求改格式
  let json = null;
  let lastSample = '';
  let lastMeta = null;
  const baseMessages = [
    { role: 'system', content: system },
    ...history,
    { role: 'user', content: String(message || '').slice(0, 800) },
  ];
  for (let attempt = 1; attempt <= 2 && !json; attempt += 1) {
    const meta = {};
    const started = Date.now();
    const messages =
      attempt === 2 && lastSample
        ? [
            ...baseMessages.slice(0, -1),
            {
              role: 'user',
              content: `你上一次没有输出 JSON，而是直接说了一段话：${lastSample.slice(0, 120)}\n这次必须只输出 JSON 对象，第一个字符是 {，最后一个字符是 }，回答放进 reply 字段。用户原话：${String(message || '').slice(0, 400)}`,
            },
          ]
        : baseMessages;
    const content = await chatCompletion(cfg, messages, {
      temperature: freedom.temperature,
      maxTokens: 1200,
      retries: 0,
      silent: true,
      kind: 'parse',
      meta,
    });
    json = extractJson(content);
    lastMeta = meta;
    if (!json) {
      lastSample = String(content || '').slice(0, 300);
      logCall({
        kind: 'parse',
        ok: false,
        ms: Date.now() - started,
        model: cfg.model,
        attempt,
        finish: meta.finish,
        error: '模型返回的不是合法 JSON',
        sample: lastSample,
      });
    } else {
      logCall({
        kind: 'parse',
        ok: true,
        ms: Date.now() - started,
        model: cfg.model,
        attempt,
        finish: meta.finish,
        promptTokens: meta.usage && meta.usage.prompt_tokens,
        completionTokens: meta.usage && meta.usage.completion_tokens,
        chars: String(content).length,
      });
    }
  }
  if (!json) {
    // 不再直接报错给用户：退回本地规则引擎，用真实账套数据回答这句问话
    return { action: '__fallback__', reply: lastSample, confidence: 0 };
  }
  return normalizeIntent(json);
}

async function testConnection(cfg) {
  const started = Date.now();
  const content = await chatCompletion(
    cfg,
    [
      { role: 'system', content: '你是连通性测试助手，只回复两个字：可用' },
      { role: 'user', content: '测试' },
    ],
    { timeout: cfg.timeout || 20, maxTokens: 16, retries: 0, kind: 'test' }
  );
  return {
    ok: true,
    latency: Date.now() - started,
    model: cfg.model,
    reply: String(content).slice(0, 60),
  };
}

/** 供外部（如测试）估算上下文规模 */
function contextSize(state) {
  const ctx = buildContext(state);
  return {
    items: ctx.items.length,
    customers: ctx.customers.length,
    suppliers: ctx.suppliers.length,
    chars: ctx.items.join('\n').length + ctx.customers.join('').length + ctx.suppliers.join('').length,
  };
}

module.exports = {
  PRESETS,
  FREEDOM,
  DEFAULT_CONFIG,
  normalize,
  getConfig,
  saveConfig,
  publicConfig,
  maskKey,
  chatCompletion,
  buildContext,
  parseIntent,
  normalizeIntent,
  testConnection,
  contextSize,
  recentCalls,
  logCall,
  describeHttpError,
  extractJson,
  round,
};
