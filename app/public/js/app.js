/* ============================================================
   钉我进销存 · 本地版 — 前端应用
   纯原生 JS，无构建、无依赖
   ============================================================ */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const PAY_METHODS = ['银行转账', '现金', '微信收款', '支付宝', '承兑汇票', '其他'];
  const FUND_TYPES = ['银行', '支付宝', '微信', '现金', '其他'];

  // 与后端 lib/ai.js 的 PRESETS 保持一致；切换服务商时用它回填地址与模型
  const AI_PRESETS = [
    { key: 'deepseek', label: 'DeepSeek 深度求索', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: '国内直连、性价比高，推荐首选' },
    { key: 'qwen', label: '通义千问（阿里云百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '使用 DashScope API Key' },
    { key: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', hint: 'glm-4-flash 有免费额度' },
    { key: 'moonshot', label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', hint: '' },
    { key: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: '需要可访问的网络环境' },
    { key: 'custom', label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', hint: '任意兼容 /chat/completions 的服务，含本地 Ollama' },
  ];

  const VIEW_META = {
    dashboard: ['工作台', '经营概览'],
    chat: ['工作台', 'AI 对话助手'],
    purchases: ['业务单据', '进货单'],
    sales: ['业务单据', '出货单'],
    orders: ['业务单据', '订货单'],
    receipts: ['资金与票据', '收款单'],
    payments: ['资金与票据', '付款单'],
    invoices: ['资金与票据', '发票管理'],
    serviceSettlements: ['资金与票据', '服务费结算'],
    monthSettlements: ['资金与票据', '月度结账'],
    items: ['基础资料', '商品与库存'],
    partners: ['基础资料', '往来单位'],
    settings: ['系统', '系统设置'],
  };

  // 系统设置拆分为侧边栏子项
  const SETTINGS_SECTIONS = {
    company: { label: '公司信息', icon: 'doc', desc: '单据抬头、合同与打印使用的公司资料' },
    funds: { label: '资金账户', icon: 'wallet', desc: '银行、支付宝、微信等收付款账户维护' },
    warehouse: { label: '仓库管理', icon: 'box', desc: '仓库名称、地址与仓库管理员' },
    team: { label: '岗位与权限', icon: 'users', desc: '岗位、成员与数据权限设置' },
    contract: { label: '合同模板', icon: 'doc', desc: '出货单生成合同的版式与占位符' },
    ai: { label: 'AI 模型', icon: 'spark', desc: '接入大模型，让对话助手理解更自由的说法' },
    wecom: { label: '机器人接入', icon: 'spark', desc: '企业微信与飞书接入 AI 对话开单，两步确认' },
    backup: { label: '数据备份与恢复', icon: 'refresh', desc: '本地恢复点的创建与恢复' },
    security: { label: '账号与安全', icon: 'lock', desc: '登录密码与访问安全' },
    contact: { label: '问题与建议', icon: 'qr', desc: '使用反馈、问题上报与功能建议' },
  };

  const TOKEN_KEY = 'dingwo.auth.token';
  const readToken = () => {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; }
  };
  const writeToken = (token) => {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (_) { /* 隐私模式下忽略 */ }
  };

  const PAGE_SIZES = [20, 50, 100];
  const PASSWORD_RULE = '密码至少 8 位，且需同时包含大写字母、小写字母和数字';
  const checkPassword = (pwd) => {
    const s = String(pwd || '');
    if (s.length < 8) return '密码至少 8 位';
    if (!/[a-z]/.test(s)) return '密码需包含小写字母';
    if (!/[A-Z]/.test(s)) return '密码需包含大写字母';
    if (!/\d/.test(s)) return '密码需包含数字';
    return '';
  };

  // 首次引导 / 登录门禁
  const gate = { mode: '', step: 1, terms: false, draft: {}, error: '', busy: false, wechatTicket: '' };

  /** 邮箱形状校验（前端只做粗校验，真实校验在服务端） */
  const emailCodeShape = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());

  const CHAT_DEFAULT = ['新增客户：宁波启明智能，联系人 王工', '新增商品：智能网关 XG-200，单位 台，售价 980', '库存查询', '本月销售情况'];

  const DEFAULT_CONTRACT_TEMPLATE = `<div class="contract-doc">
  <div class="contract-brand"><span class="contract-logo">ding work</span><span>{{company}}<br><small>{{contractVersion}} 版</small></span><span class="contract-brand-phone">{{sellerPhone}}</span></div>
  <h1>购 销 合 同</h1>
  <p class="contract-no">合同编号：{{contractNo}}</p>
  <div class="contract-parties">
    <div><b>买方（甲方）：</b>{{customer}}<br><b>联系人：</b>{{contact}}<br><b>电话：</b>{{phone}}<br><b>地址：</b>{{address}}</div>
    <div><b>卖方（乙方）：</b>{{company}}<br><b>税号：</b>{{sellerTaxNo}}<br><b>地址：</b>{{sellerAddress}}<br><b>联系人：</b>{{operator}}　<b>电话：</b>{{sellerPhone}}</div>
  </div>
  <p>为了保护双方的合法权益，依据《中华人民共和国民法典》及相关法律法规，经甲乙双方友好协商，达成以下销售合同。</p>
  <p class="contract-section">一、合同产品及价格</p>
  <table class="contract-table contract-products">
    <thead><tr><th>序号</th><th>产品名称</th><th>规格型号</th><th>产品描述</th><th>单位</th><th>数量</th><th>单价</th><th>金额</th></tr></thead>
    <tbody>{{lines}}</tbody>
  </table>
  <p class="contract-section">二、支付</p>
  <p>1、支付方式：按双方约定执行。</p>
  <p>2、发票：甲方支付合同款项，乙方向甲方开具合法、有效的等额发票。</p>
  <p class="contract-section">三、交货及质保</p>
  <p>1、预计交货时间：合同生效之日起 1-3 个工作日，具体以实际到货时间为准。</p>
  <p>2、乙方负责通过快递或物流方式将货物运输至甲方指定地址。甲方（含代签、委托收货）收货时需根据合同核对产品信息及数量，“签收”视为对产品数量外观质量确认无误。签收后对产品数量外观有异议的由甲方自行负责。</p>
  <p>3、产品自签收之日起质保 12 个月，乙方质保责任仅限于货物正常使用及维护状况下出现之缺陷。若货物因使用不当造成损坏，则本品质保无效。本品质保不包括货物之正常折旧及损耗。超过 12 个月之后可参考原厂质保条款。质保期内或保外均可拨打原厂售后电话 4000337675。如需延保双方另行签订协议。</p>
  <p>4、设备上的条型码序列号、销售凭证为质保唯一凭证，甲方需要妥善保管，如有遗失、损坏，一律按保外产品处理。</p>
  <p>5、合同一旦签订，即产生法律效力，任何一方违约需向对方根据合同总价的 5% 违约费用。</p>
  <p>6、合同内采购的产品，不得销往中国大陆以外的其他地区（不得销售区域含港、澳、台），产品无三包质量问题不予退货。</p>
  <p>7、如在合同签订期间及合同签订后，增值税税率根据国家政策变化而发生变化的，不含税总价按照合同相应不含增值税总价执行，本合同增值税税率相应调整。合同签订后，不论人工及材料涨跌，不含税价不作调整。供方在向需方请款时，应根据需方确认的付款数额开具合法、有效、完整、准确的增值税专用发票，增值税税率：13%。</p>
  <p class="contract-section">四、合同生效</p>
  <p>本合同一式两份，双方各执一份，双方签章后生效（电子签章、实体印章、扫描件、传真均为有效合同）。</p>
  <p>注：双方签章后 10 个日历天内，甲方需完成合同款项的全额支付和提货。</p>
  <p class="contract-section">五、其他约定</p>
  <p>本合同未尽事宜由双方协商解决，并签订书面补充协议。</p>
  <p>货品送达地址：{{recipientAddress}}</p>
  <p>收货人：{{recipient}}　联系电话：{{recipientPhone}}</p>
  <p>交货日期：{{date}}</p>
  <div class="contract-signatures">
    <div><b>买方：</b>{{customer}}<br><b>代理人：</b>{{contact}}<br><b>电话：</b>{{phone}}<br><br>签字/盖章：<br><br>日期：</div>
    <div><b>卖方：</b>{{company}}<br><b>代理人：</b>{{operator}}<br><b>电话：</b>{{sellerPhone}}<br><br>签字/盖章：<br><br>日期：{{date}}</div>
  </div>
  <p class="contract-footer">签约地点：{{sellerAddress}}　|　{{company}}</p>
</div>`;

  const DEFAULT_DELIVERY_TEMPLATE = `<div class="contract-doc delivery-doc">
  <div class="contract-brand"><span class="contract-logo">ding work</span><span>{{company}}<br><small>出库单</small></span><span class="contract-brand-phone">{{sellerPhone}}</span></div>
  <h1>出 库 单</h1>
  <p class="contract-no">单号：{{no}}　日期：{{date}}</p>
  <div class="contract-parties">
    <div><b>收件公司：</b>{{customer}}<br><b>收件人：</b>{{recipient}}<br><b>联系电话：</b>{{recipientPhone}}</div>
    <div><b>发货公司：</b>{{company}}<br><b>操作人：</b>{{operator}}<br><b>仓库：</b>{{warehouse}}</div>
  </div>
  <p class="contract-section">商品明细</p>
  <table class="contract-table contract-products">
    <thead><tr><th>序号</th><th>商品名称</th><th>规格型号</th><th>产品描述</th><th>单位</th><th>数量</th><th>单价</th><th>金额</th></tr></thead>
    <tbody>{{lines}}</tbody>
  </table>
  <p class="contract-section">收件地址</p>
  <p>{{recipientAddress}}</p>
  <p>价税合计：<b>{{total}}</b></p>
  <p>收货签收：________________　　签收日期：________________</p>
</div>`;

  const DEFAULT_QUOTE_TEMPLATE = `<div class="contract-doc quote-doc">
  <div class="contract-brand"><span class="contract-logo">ding work</span><span>{{company}}<br><small>报价单</small></span><span class="contract-brand-phone">{{sellerPhone}}</span></div>
  <h1>报 价 单</h1>
  <p class="contract-no">报价单号：{{contractNo}}　日期：{{date}}</p>
  <div class="contract-parties">
    <div><b>客户：</b>{{customer}}<br><b>联系人：</b>{{contact}}<br><b>电话：</b>{{phone}}<br><b>地址：</b>{{address}}</div>
    <div><b>报价方：</b>{{company}}<br><b>业务对接：</b>{{operator}}<br><b>电话：</b>{{sellerPhone}}<br><b>适用税率：</b>{{taxLabel}}</div>
  </div>
  <p class="contract-section">产品报价明细</p>
  <table class="contract-table contract-products">
    <thead><tr><th>序号</th><th>商品名称</th><th>规格型号</th><th>产品描述</th><th>单位</th><th>数量</th><th>单价</th><th>金额</th></tr></thead>
    <tbody>{{lines}}</tbody>
  </table>
  <p class="quote-total">价税合计：<b>{{total}}</b>　（未税 {{net}}，税额 {{tax}}）</p>
  <p class="contract-section">报价说明</p>
  <p class="contract-plain">1. 本报价自报价日起 30 天内有效，含 {{taxLabel}} 增值税；<br>
2. 供货周期与付款方式以双方确认为准；<br>
3. 产品型号、数量如有调整，请以最终合同或出货单为准。</p>
  <p>报价方（盖章）：________________　　客户确认：________________</p>
  <p class="contract-footer">{{company}}　|　{{sellerAddress}}</p>
</div>`;

  /* v2.3.23 合同模块化排版：每个模块可独立增删、改内容、调顺序 */
  const CONTRACT_BLOCK_TYPES = {
    brand: { label: '页眉品牌', hint: '公司名、Logo、版本号' },
    title: { label: '大标题', hint: '例如：购 销 合 同' },
    no: { label: '合同编号行', hint: '合同编号与日期' },
    parties: { label: '双方信息', hint: '买方 / 卖方资料' },
    intro: { label: '引言段落', hint: '合同签订依据说明' },
    section: { label: '章节标题', hint: '例如：一、合同产品及价格' },
    products: { label: '商品明细表', hint: '自动带出单据商品与合计' },
    paragraph: { label: '正文段落', hint: '一行一条，支持占位符' },
    invoice: { label: '开票信息', hint: '自动拉取甲乙双方开户行、账号、税号' },
    signatures: { label: '签章区', hint: '双方签字盖章位置' },
    footer: { label: '页脚', hint: '签约地点等' },
  };

  function defaultContractBlocks(kind = 'contract') {
    if (kind === 'delivery') {
      return [
        { type: 'brand', text: '' }, { type: 'title', text: '出 库 单' },
        { type: 'no', text: '单号：{{no}}　日期：{{date}}' },
        { type: 'paragraph', text: '收件公司：{{customer}}\n收件人：{{recipient}}\n联系电话：{{recipientPhone}}\n发货公司：{{company}}\n操作人：{{operator}}\n仓库：{{warehouse}}' },
        { type: 'section', text: '商品明细' }, { type: 'products', text: '' },
        { type: 'section', text: '收件地址' }, { type: 'paragraph', text: '{{recipientAddress}}' },
        { type: 'paragraph', text: '价税合计：{{total}}' },
        { type: 'paragraph', text: '收货签收：________________　　签收日期：________________' },
      ];
    }
    if (kind === 'quote') {
      return [
        { type: 'brand', text: '' }, { type: 'title', text: '报 价 单' },
        { type: 'no', text: '报价单号：{{contractNo}}　日期：{{date}}' },
        { type: 'paragraph', text: '客户：{{customer}}\n联系人：{{contact}}\n电话：{{phone}}\n地址：{{address}}' },
        { type: 'section', text: '产品报价明细' }, { type: 'products', text: '' },
        { type: 'paragraph', text: '报价方（盖章）：________________　　客户确认：________________' },
        { type: 'footer', text: '{{company}}　|　{{sellerAddress}}' },
      ];
    }
    return [
      { type: 'brand', text: '' }, { type: 'title', text: '购 销 合 同' },
      { type: 'no', text: '合同编号：{{contractNo}}' },
      { type: 'parties', text: '' },
      { type: 'intro', text: '为了保护双方的合法权益，依据《中华人民共和国民法典》及相关法律法规，经甲乙双方友好协商，达成以下销售合同。' },
      { type: 'section', text: '一、合同产品及价格' }, { type: 'products', text: '' },
      { type: 'section', text: '二、支付' },
      { type: 'paragraph', text: '1、支付方式：按双方约定执行。' },
      { type: 'invoice', text: '开票信息（甲乙双方）' },
      { type: 'paragraph', text: '2、发票：甲方支付合同款项，乙方向甲方开具合法、有效的等额发票。' },
      { type: 'section', text: '三、交货及质保' },
      { type: 'paragraph', text: '1、预计交货时间：合同生效之日起 1-3 个工作日，具体以实际到货时间为准。\n2、乙方负责通过快递或物流方式将货物运输至甲方指定地址。\n3、产品自签收之日起质保 12 个月。\n4、合同一旦签订，即产生法律效力，任何一方违约需向对方根据合同总价的 5% 违约费用。' },
      { type: 'section', text: '四、合同生效' },
      { type: 'paragraph', text: '本合同一式两份，双方各执一份，双方签章后生效。' },
      { type: 'signatures', text: '' },
      { type: 'footer', text: '签约地点：{{sellerAddress}}　|　{{company}}' },
    ];
  }

  /** 把模块数组渲染成 HTML；{{占位符}} 留给 contractHtml 统一替换 */
  function contractBlocksHtml(blocks, values) {
    const list = Array.isArray(blocks) && blocks.length ? blocks : defaultContractBlocks('contract');
    const v = values || {};
    const escv = (x) => esc(x == null ? '' : String(x));
    const part = (type, content) => `<div class="cb-block cb-${type}">${content}</div>`;
    const parts = list.filter((b) => b && b.type && CONTRACT_BLOCK_TYPES[b.type]).map((b) => {
      const text = String(b.text || '');
      const lines = text.split('\n').filter((x) => x.trim());
      if (b.type === 'brand') {
        const logo = v.__logo || '';
        return part('brand', `<div class="contract-brand"><span class="contract-logo">${logo || 'ding work'}</span><span>${escv(v.company)}<br><small>${escv(v.contractVersion)} 版</small></span><span class="contract-brand-phone">${escv(v.sellerPhone)}</span></div>`);
      }
      if (b.type === 'title') return part('title', `<h1>${escv(text || '购 销 合 同')}</h1>`);
      if (b.type === 'no') return part('no', `<p class="contract-no">${escv(text || '合同编号：{{contractNo}}')}</p>`);
      if (b.type === 'parties') {
        return part('parties', `<div class="contract-parties">
          <div><b>买方（甲方）：</b>{{customer}}<br><b>联系人：</b>{{contact}}<br><b>电话：</b>{{phone}}<br><b>地址：</b>{{address}}</div>
          <div><b>卖方（乙方）：</b>{{company}}<br><b>税号：</b>{{sellerTaxNo}}<br><b>地址：</b>{{sellerAddress}}<br><b>联系人：</b>{{operator}}　<b>电话：</b>{{sellerPhone}}</div>
        </div>`);
      }
      if (b.type === 'intro') return part('intro', `<p>${escv(text)}</p>`);
      if (b.type === 'section') return part('section', `<p class="contract-section">${escv(text)}</p>`);
      if (b.type === 'products') return part('products', '{{lines}}');
      if (b.type === 'paragraph') return part('paragraph', lines.map((x) => `<p>${escv(x)}</p>`).join(''));
      if (b.type === 'invoice') {
        return part('invoice', `<p class="contract-section">${escv(text || '开票信息')}</p>
          <table class="contract-table contract-invoice-table">
            <thead><tr><th>项目</th><th>甲方（买方）</th><th>乙方（卖方）</th></tr></thead>
            <tbody>
              <tr><td>单位名称</td><td>{{customer}}</td><td>{{company}}</td></tr>
              <tr><td>纳税人识别号</td><td>{{customerTaxNo}}</td><td>{{sellerTaxNo}}</td></tr>
              <tr><td>地址、电话</td><td>{{address}}　{{phone}}</td><td>{{sellerAddress}}　{{sellerPhone}}</td></tr>
              <tr><td>开户银行</td><td>{{customerBank}}</td><td>{{sellerBank}}</td></tr>
              <tr><td>银行账号</td><td>{{customerBankAccount}}</td><td>{{sellerBankAccount}}</td></tr>
            </tbody>
          </table>`);
      }
      if (b.type === 'signatures') {
        return part('signatures', `<div class="contract-signatures">
          <div><b>买方：</b>{{customer}}<br><b>代理人：</b>{{contact}}<br><b>电话：</b>{{phone}}<br><br>签字/盖章：<br><br>日期：</div>
          <div><b>卖方：</b>{{company}}<br><b>代理人：</b>{{operator}}<br><b>电话：</b>{{sellerPhone}}<br><br>签字/盖章：<br><br>日期：{{date}}</div>
        </div>`);
      }
      if (b.type === 'footer') return part('footer', `<p class="contract-footer">${escv(text || '{{company}}')}</p>`);
      return '';
    }).join('');
    return `<div class="contract-doc">${parts}</div>`;
  }

  function normalizeContractBlocks(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, 80).filter((b) => b && CONTRACT_BLOCK_TYPES[b.type]).map((b) => ({
      type: b.type,
      text: String(b.text || '').slice(0, 2000),
    }));
  }

  const state = {
    data: null,
    cloudMode: false,
    versionInfo: null,
    releaseChecked: false,
    currentUser: null,
    wechatEnabled: false,
    wechatName: '微信',
    isWechat: false,
    wechatBound: false,
    wechatBindTicket: '',
    qrEnabled: false,
    mailConfigured: false,
    accountEmail: '',
    emailTipShown: false,
    view: 'dashboard',
    settingsSection: 'company',
    settingsNavOpen: null, // null=自动：进入设置展开、离开收起；手动合上后同页内保持
    staff: null,
    staffPerms: null,
    staffFlags: null,
    botConfig: null,
    // v1.9.2 多标签页：每个标签保存视图与各视图状态快照
    tabs: [],
    activeTabId: '',
    tabSeq: 0,
    formDirty: false,
    tabForms: {}, // v1.9.3 每个标签的表单页面状态（保留草稿）
    formOrigin: null, // v2.3.22 打开单据表单前的界面，保存成功后返回此处
    trendRange: 'month',
    sort: {},
    pageSize: 20,
    page: {},
    mergedContract: null,
    contractNo: '',
    contractEditor: null,
    contractBlocksDraft: null,
    contractLogoDraft: null,
    logoCrop: null,
    snDraftSeq: 0,
    snDrafts: {},
    snEditor: null,
    filters: {
      purchases: { status: [], q: '', from: '', to: '', amountMin: '', amountMax: '', payStatus: [], invoiceStatus: [], partner: '' },
      sales: { status: [], q: '', from: '', to: '', amountMin: '', amountMax: '', payStatus: [], invoiceStatus: [], partner: '' },
      receipts: { q: '' },
      payments: { q: '' },
      invoices: {
        type: 'sales',
        view: 'invoices',
        q: '',
        no: '',
        partner: '',
        bill: '',
        from: '',
        to: '',
        amountMin: '',
        amountMax: '',
        taxMin: '',
        taxMax: '',
        openMin: '',
        openMax: '',
        status: 'all',
      },
      items: { q: '', cat: 'all', mode: 'all', stockState: 'all', valueMin: '', valueMax: '' },
      partners: { type: 'customer', q: '' },
    },
    chat: { messages: [], suggestions: CHAT_DEFAULT.slice(), loading: false, open: false, seq: 0 },
    expandedDocs: new Set(),
    bulk: new Set(),
    settlePrompted: '',
    backups: [],
    backupsLoading: false,
    backupUpload: null,
    docItemTarget: null,
  };

  const DEFAULT_FILTERS = JSON.parse(JSON.stringify(state.filters));

  let confirmRoot = null;
  let activeConfirmCancel = null;
  let modalTimer = null;
  let importCtx = null;
  let lockBusy = false;

  /* ------------------------------------------------------------
     基础工具
     ------------------------------------------------------------ */
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  const esc = (v) =>
    String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const money = (v) =>
    '¥' + n(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const qtyText = (v) => n(v).toLocaleString('zh-CN', { maximumFractionDigits: 3 });

  const compactMoney = (v) => {
    const x = n(v);
    if (Math.abs(x) >= 1e8) return (x / 1e8).toFixed(1) + '亿';
    if (Math.abs(x) >= 1e4) return (x / 1e4).toFixed(1) + '万';
    return Math.round(x).toLocaleString('zh-CN');
  };

  const pad = (x) => String(x).padStart(2, '0');

  function localISO(d = new Date()) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // 北京时间（UTC+8），与后台口径一致，不受浏览器所在时区影响
  function beijingNowISO() {
    const b = new Date(Date.now() + 8 * 3600 * 1000);
    return `${b.getUTCFullYear()}-${pad(b.getUTCMonth() + 1)}-${pad(b.getUTCDate())}T${pad(b.getUTCHours())}:${pad(b.getUTCMinutes())}:${pad(b.getUTCSeconds())}`;
  }

  function todayCN() {
    const d = new Date();
    const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${wd}`;
  }

  function timeNow() {
    const d = new Date();
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function monthOf(date) {
    return String(date || '').slice(0, 7);
  }

  const sum = (arr, fn) => arr.reduce((s, x) => s + n(fn ? fn(x) : x), 0);

  /** 搜索命中高亮：原文命中直接标出关键词，拼音/首字母命中则淡色整段标记。
   *  group 取自 state.filters[group].q，无关键词时原样输出（仍做 HTML 转义）。 */
  function hl(text, group) {
    const raw = String(text == null ? '' : text);
    const f = state.filters[group] || {};
    const q = String(f.q || '').trim();
    if (!q || !raw) return esc(raw);
    const lower = raw.toLowerCase();
    const needle = q.toLowerCase();
    const idx = lower.indexOf(needle);
    if (idx >= 0) {
      let out = '';
      let pos = 0;
      let i = lower.indexOf(needle, pos);
      while (i >= 0) {
        out += esc(raw.slice(pos, i));
        out += `<mark class="kw-hit">${esc(raw.slice(i, i + q.length))}</mark>`;
        pos = i + q.length;
        i = lower.indexOf(needle, pos);
      }
      out += esc(raw.slice(pos));
      return out;
    }
    // 拼音/首字母命中：原文不含关键词，整段淡色标记
    const lib = (typeof PinyinLib !== 'undefined') ? PinyinLib : null;
    if (lib && lib.match(raw, q)) return `<mark class="kw-hit kw-hit-loose">${esc(raw)}</mark>`;
    return esc(raw);
  }

  /** 隐藏字段命中提示：型号/SN/备注/地址等不在列表列里，命中时给出「命中：字段」小标签 */
  function hitHint(hits, group) {
    const f = state.filters[group] || {};
    const q = String(f.q || '').trim();
    if (!q || !hits.length) return '';
    const parts = hits.filter((h) => h && h.label && h.value);
    if (!parts.length) return '';
    const shown = parts.slice(0, 3).map((h) => `${esc(h.label)}：${hl(h.value, group)}`).join(' · ');
    return `<span class="kw-hit-note">命中 ${shown}${parts.length > 3 ? ` 等 ${parts.length} 项` : ''}</span>`;
  }

  // v1.8.13 混输搜索：字段数组里任一字段命中查询串即可。
  // 支持原文、拼音全拼、首字母及中文+字母混输（如「智能wg」「金明tony」）。
  function matchText(fields, query) {
    const q = String(query == null ? '' : query).toLowerCase().trim();
    if (!q) return true;
    const lib = (typeof PinyinLib !== 'undefined') ? PinyinLib : null;
    const arr = Array.isArray(fields) ? fields : [fields];
    for (const f of arr) {
      const s = String(f == null ? '' : f);
      if (!s) continue;
      if (s.toLowerCase().indexOf(q) >= 0) return true;
      if (lib && lib.match(s, q)) return true;
    }
    return false;
  }

  function icon(name, cls = 'icon') {
    return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  function badge(text, tone = 'neutral') {
    return `<span class="badge ${tone}">${esc(text)}</span>`;
  }

  // v2.3.19 列表状态单元格：徽标统一在上、小字在下，规格与行高一致
  function docBadgeCellHTML(main, sub = '') {
    return `<span class="doc-badge-line">${main}</span>${sub ? `<span class="sub doc-badge-sub">${sub}</span>` : ''}`;
  }

  function statusTone(text) {
    return {
      待审核: 'warning',
      已审核: 'success',
      已入库: 'success',
      已出库: 'success',
      已开票: 'teal',
      预警: 'danger',
      缺货: 'danger',
      正常: 'success',
      已作废: 'neutral',
      销项发票: 'info',
      进项发票: 'teal',
    }[text];
  }

  function autoBadge(text) {
    const tone = statusTone(text);
    return tone ? badge(text, tone) : esc(text);
  }

  function docBadge(kind, doc) {
    if (doc.status === 'draft') return badge('待审核', 'warning');
    if (doc.status === 'void') return badge('已作废', 'neutral');
    return badge(kind === 'purchase' ? '已入库' : '已出库', 'success');
  }

  /* ------------------------------------------------------------
     API / 提示
     ------------------------------------------------------------ */
  async function api(path, options = {}) {
    const token = readToken();
    const opts = {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'x-auth-token': token } : {}),
        ...(options.headers || {}),
      },
    };
    if (opts.body != null && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && data.code === 'AUTH_REQUIRED') {
        writeToken('');
        showLogin(state.cloudMode ? '登录已过期，请重新登录' : '登录已过期，请重新输入密码');
      }
      throw new Error(data.error || `请求失败（${res.status}）`);
    }
    return data;
  }

  function toast(message, type = 'success') {
    const root = $('#toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'error' : ''}`;
    el.innerHTML = `${icon(type === 'error' ? 'close' : 'check')}<span>${esc(message)}</span>`;
    root.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 240);
    }, 2800);
  }

  function confirmDialog({ title = '确认操作', message = '', confirmText = '确认', danger = false }) {
    return new Promise((resolve) => {
      if (!confirmRoot) return resolve(false);
      confirmRoot.innerHTML = `
        <div class="modal-backdrop" data-cancel="1"></div>
        <div class="modal sm">
          <div class="modal-body">
            <div class="confirm-box">
              <div class="confirm-icon ${danger ? 'danger' : ''}">${icon(danger ? 'trash' : 'bell')}</div>
              <h3>${esc(title)}</h3>
              <p>${esc(message)}</p>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" data-cancel="1">取消</button>
            <button class="btn ${danger ? 'danger' : 'primary'}" data-ok="1">${esc(confirmText)}</button>
          </div>
        </div>`;
      confirmRoot.classList.add('open');
      const done = (value) => {
        activeConfirmCancel = null;
        confirmRoot.classList.remove('open');
        setTimeout(() => {
          if (!confirmRoot.classList.contains('open')) confirmRoot.innerHTML = '';
        }, 220);
        resolve(value);
      };
      activeConfirmCancel = () => done(false);
      confirmRoot.querySelectorAll('[data-cancel]').forEach((el) => (el.onclick = () => done(false)));
      confirmRoot.querySelector('[data-ok]').onclick = () => done(true);
    });
  }

  /** 敏感操作（如恢复备份）二次校验登录密码 */
  function promptPassword({ title = '请输入登录密码', message = '', confirmText = '确认', danger = true }) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(value);
      };
      mountModal(`<div class="modal sm">
        ${modalHead(title, message)}
        <form id="pwdPromptForm">
          <div class="modal-body">
            <div class="field"><label>登录密码</label><input name="password" type="password" autocomplete="current-password" placeholder="请输入登录密码" required></div>
            <p class="import-hint">该操作会影响账套数据，需要验证密码后才能继续。</p>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-pwd-cancel="1">取消</button>
            <button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(confirmText)}</button>
          </div>
        </form>
      </div>`);
      const form = $('#pwdPromptForm');
      const input = form ? form.elements.password : null;
      if (input) setTimeout(() => input.focus(), 60);
      if (form) {
        form.onsubmit = (e) => {
          e.preventDefault();
          const value = input ? input.value : '';
          if (!value) return;
          finish(value);
        };
      }
      $$('[data-pwd-cancel]').forEach((btn) => (btn.onclick = () => finish(null)));
      const backdrop = $('.modal-backdrop');
      if (backdrop) backdrop.onclick = () => finish(null);
    });
  }


  function mountModal(inner, options = {}) {
    const root = $('#modalRoot');
    if (!root) return;
    clearTimeout(modalTimer);
    // 叠加层：保留底层弹窗的 DOM 与已填内容，上层关闭后原样可见
    if (options.nested && root.classList.contains('open') && root.querySelector('.modal')) {
      const layer = document.createElement('div');
      layer.className = 'modal-layer nested';
      layer.innerHTML = `<div class="modal-backdrop" data-action="close-modal"></div>${inner}`;
      root.appendChild(layer);
      requestAnimationFrame(() => layer.classList.add('open'));
      return;
    }
    root.classList.remove('open');
    root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"></div>${inner}`;
    requestAnimationFrame(() => root.classList.add('open'));
  }

  function closeModal() {
    const root = $('#modalRoot');
    const modalOpen = root && root.classList.contains('open');
    // v1.9.3：没有浮窗打开时，closeModal 实际是关闭标签页内表单
    // （有浮窗时只关浮窗，避免关掉浮窗下方的单据表单，如地址粘贴辅助窗）
    if (!modalOpen && document.body.classList.contains('tab-form-open')) {
      closeTabForm();
      return;
    }
    if (!modalOpen) return;
    const layers = root.querySelectorAll('.modal-layer.nested');
    if (layers.length) {
      layers[layers.length - 1].remove();
      if (layers.length === 1) state.docItemTarget = null;
      return;
    }
    state.docItemTarget = null;
    state.contractEditor = null;
    state.formDirty = false;
    root.classList.remove('open');
    clearTimeout(modalTimer);
    modalTimer = setTimeout(() => {
      if (!root.classList.contains('open')) root.innerHTML = '';
    }, 230);
  }

  function modalHead(title, subtitle) {
    return `<div class="modal-head">
      <div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>
      <button class="icon-btn" data-action="close-modal" title="关闭">${icon('close')}</button>
    </div>`;
  }

  function openContentModal({ title, subtitle = '', body, footer = '', size = '' }, options = {}) {
    mountModal(`<div class="modal ${size}">
      ${modalHead(title, subtitle)}
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`, options);
  }

  // v2.3.12 单据详情底部操作区：按用途分组框定，按钮自动换行，不再挤成一行
  function docFootHTML(groups) {
    const list = groups.filter((g) => g && g.buttons && g.buttons.some(Boolean));
    return `<div class="doc-foot">${list
      .map(
        (g, i) => `<div class="doc-foot-group${i === list.length - 1 ? ' doc-foot-main' : ''}">
          <span class="doc-foot-label">${esc(g.label)}</span>
          <div class="doc-foot-btns">${g.buttons.filter(Boolean).join('')}</div>
        </div>`
      )
      .join('')}</div>`;
  }

  function openFormModal({ title, subtitle = '', body, footer, size = 'lg', formAttrs = '', nested = false }) {
    mountModal(`<div class="modal ${size}">
      ${modalHead(title, subtitle)}
      <form ${formAttrs} style="display:flex;flex-direction:column;min-height:0">
        <div class="modal-body">${body}</div>
        <div class="modal-foot">${footer}</div>
      </form>
    </div>`, { nested });
  }

  /* ------------------------------------------------------------
     v1.9.3 标签页内表单：所有业务录入不再用浮窗，而在当前标签页内以页面呈现。
     每个标签独立保存表单 HTML，切走再切回草稿仍在。
     ------------------------------------------------------------ */
  function openFormInTab({ title, subtitle = '', body, footer, size = 'lg', formAttrs = '' }) {
    // v2.3.22 记录打开表单前的界面：仅首个表单记录，避免「保存后再新增」时覆盖来源
    if (!state.formOrigin && !document.body.classList.contains('tab-form-open')) {
      state.formOrigin = { tabId: state.activeTabId, view: state.view, section: state.settingsSection, scrollTop: ($('#app') || {}).scrollTop || 0 };
    }
    const backBtn = /data-action="close-tab-form"/.test(String(footer || ''))
      ? ''
      : `<button type="button" class="btn" data-action="close-tab-form">返回</button>`;
    const html = `<div class="tab-form-wrap">
      <div class="tab-form-head">
        <button class="icon-btn" data-action="close-tab-form" title="返回"><svg class="icon"><use href="#i-arrow-right" style="transform:rotate(180deg)"/></svg></button>
        <div><h2>${esc(title)}</h2>${subtitle ? `<div class="sub">${esc(subtitle)}</div>` : ''}</div>
      </div>
      <div class="tab-form-panel">
        <form ${formAttrs} style="display:flex;flex-direction:column;min-height:0">
          <div class="modal-body">${body}</div>
          <div class="modal-foot">${backBtn}${footer}</div>
        </form>
      </div>
    </div>`;
    // 打开新表单：清掉该标签可能存在的旧草稿缓存
    const oldBox = tabFormDomCache[state.activeTabId];
    if (oldBox && oldBox.parentNode) oldBox.parentNode.removeChild(oldBox);
    delete tabFormDomCache[state.activeTabId];
    state.tabForms[state.activeTabId] = { html };
    renderTabForm();
  }

  function renderTabForm() {
    const host = $('#tabFormHost');
    if (!host) return;
    const tf = state.tabForms[state.activeTabId];
    if (tf && tf.html) {
      host.innerHTML = tf.html;
      document.body.classList.add('tab-form-open');
    } else {
      host.innerHTML = '';
      document.body.classList.remove('tab-form-open');
    }
  }

  // 暂存当前标签表单：把整个表单节点移到该标签专属的离屏容器（保留用户输入值与事件），切回时原样移回
  let tabFormDomCache = {}; // id -> 离屏 div（保存真实 DOM 节点）
  function stashTabForm(id) {
    const host = $('#tabFormHost');
    if (!host || !document.body.classList.contains('tab-form-open')) return;
    if (!tabFormDomCache[id]) {
      const box = document.createElement('div');
      box.style.display = 'none';
      document.body.appendChild(box);
      tabFormDomCache[id] = box;
    }
    const box = tabFormDomCache[id];
    while (host.firstChild) box.appendChild(host.firstChild); // 移动节点，保留值/事件
    host.innerHTML = '';
    document.body.classList.remove('tab-form-open');
  }
  function restoreTabForm(id) {
    const host = $('#tabFormHost');
    if (!host) return;
    host.innerHTML = '';
    const box = tabFormDomCache[id];
    if (box && box.firstChild) {
      while (box.firstChild) host.appendChild(box.firstChild);
      document.body.classList.add('tab-form-open');
    } else if (state.tabForms[id]) {
      host.innerHTML = state.tabForms[id].html;
      document.body.classList.add('tab-form-open');
    } else {
      document.body.classList.remove('tab-form-open');
    }
  }

  function closeTabForm() {
    if (!state.activeTabId) return;
    delete state.tabForms[state.activeTabId];
    const box = tabFormDomCache[state.activeTabId];
    if (box && box.parentNode) box.parentNode.removeChild(box);
    delete tabFormDomCache[state.activeTabId];
    state.formOrigin = null;
    state.formDirty = false;
    renderTabForm();
  }

  /**
   * v2.3.22 保存成功后：无条件关闭单据表单并回到打开前的界面。
   * 原 closeModal() 只在「没有浮窗」时才关闭标签页表单，浮窗残留/嵌套层/状态不同步时
   * 会漏关，导致保存后仍停留在编辑页。这里直接按状态强制清理，再切回来源标签。
   */
  function forceCloseTabForm() {
    const id = state.activeTabId;
    if (id) {
      delete state.tabForms[id];
      const box = tabFormDomCache[id];
      if (box && box.parentNode) box.parentNode.removeChild(box);
      delete tabFormDomCache[id];
    }
    const host = $('#tabFormHost');
    if (host) host.innerHTML = '';
    document.body.classList.remove('tab-form-open');
    state.formDirty = false;
  }

  async function closeFormAndReturn() {
    // 先关掉所有浮窗层（含嵌套）与确认弹层，避免遮住返回后的列表
    const root = $('#modalRoot');
    if (root) {
      clearTimeout(modalTimer);
      root.classList.remove('open');
      root.innerHTML = '';
    }
    if (confirmRoot) { confirmRoot.classList.remove('open'); confirmRoot.innerHTML = ''; }
    activeConfirmCancel = null;
    state.docItemTarget = null;
    state.contractEditor = null;
    forceCloseTabForm();
    // 回到打开表单前的标签；来源标签被关掉时退回当前标签
    const origin = state.formOrigin;
    state.formOrigin = null;
    if (origin && origin.tabId && origin.tabId !== state.activeTabId) {
      const tab = state.tabs.find((t) => t.id === origin.tabId);
      if (tab) { await switchTab(tab.id); return; }
    }
    if (origin && origin.view && origin.view !== state.view) {
      await syncTabFromHashTo(origin.view, origin.section);
      return;
    }
    render();
  }

  // 当前活动表单：标签页内表单优先，其次浮窗表单
  function activeForm() {
    const host = $('#tabFormHost');
    if (host && document.body.classList.contains('tab-form-open')) {
      const f = host.querySelector('form');
      if (f) return f;
    }
    return $('#modalRoot form') || $('.modal form');
  }

  function findFormByFormName(name) {
    const host = $('#tabFormHost');
    if (host && document.body.classList.contains('tab-form-open')) {
      const f = host.querySelector(`form[data-form="${name}"]`);
      if (f) return f;
    }
    return $(`#modalRoot form[data-form="${name}"]`);
  }

  /* ------------------------------------------------------------
     路由与整体渲染
     ------------------------------------------------------------ */
  // v1.9.4 修复：支持 #/service-settlements（连字符）与 #/serviceSettlements（驼峰）两种写法，
  // 之前连字符导航因无法命中 VIEW_META 而一律回退到工作台，导致页面进不去。
  function normalizeViewKey(head) {
    if (VIEW_META[head]) return head;
    const camel = String(head || '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return VIEW_META[camel] ? camel : 'dashboard';
  }

  function currentView() {
    const head = location.hash.replace(/^#\/?/, '').trim().split('/')[0];
    if (head === 'settings') return 'settings';
    return normalizeViewKey(head);
  }

  function currentSettingsSection() {
    const parts = location.hash.replace(/^#\/?/, '').trim().split('/');
    if (parts[0] !== 'settings') return 'company';
    return SETTINGS_SECTIONS[parts[1]] ? parts[1] : 'company';
  }

  async function loadData() {
    state.data = await api('/api/bootstrap');
    state.staffPerms = state.data.staffPermissions || null;
    state.staffFlags = state.data.staffFlags || null;
    maybePromptMonthSettlement();
  }

  // 进入系统时，若上月未结账则一次性提示（每个会话对同一月份只提示一次）
  function maybePromptMonthSettlement() {
    const pend = state.data && state.data.pendingSettlementMonth;
    if (!pend) { state.settlePrompted = ''; return; }
    if (state.settlePrompted === pend) return;
    state.settlePrompted = pend;
    setTimeout(async () => {
      try {
        const ok = await confirmDialog({
          title: '月度结账提醒',
          message: `${fmtMonthKey(pend)} 尚未月度结账。现在重算该月毛利与税费并归档吗？（也可稍后在「月度结账」页面补算任意历史月份）`,
          confirmText: '立即结账',
        });
        if (ok) openMonthSettlementForm(pend);
      } catch (_) { /* 提醒失败不影响使用 */ }
    }, 600);
  }

  async function refreshData() {
    await loadData();
    render();
  }

  let lastFilterSig = null;

  /* ------------------------------------------------------------
     v1.9.2 多标签页：每个标签独立保存视图与筛选/分页状态
     ------------------------------------------------------------ */
  function tabTitle(view, section) {
    if (view === 'settings') {
      const s = SETTINGS_SECTIONS[section] || SETTINGS_SECTIONS.company;
      return s.label;
    }
    const meta = VIEW_META[view] || VIEW_META.dashboard;
    return meta[1];
  }

  function snapshotActiveTab() {
    const t = state.tabs.find((x) => x.id === state.activeTabId);
    if (!t) return;
    t.view = state.view;
    t.settingsSection = state.settingsSection;
    t.state = {
      filters: JSON.parse(JSON.stringify(state.filters)),
      page: { ...state.page },
      sort: { ...state.sort },
      expandedDocs: [...state.expandedDocs],
      trendRange: state.trendRange,
    };
    const content = $('#app');
    if (content) t.scrollTop = content.scrollTop;
  }

  function applyTab(tab) {
    if (!tab || !tab.state) return;
    state.view = tab.view;
    state.settingsSection = tab.settingsSection || 'company';
    // v2.4.3：切换/重进标签时筛选恢复默认（含日期），未筛选即显示全部数据。
    // 不再沿用 tab.state.filters 里保存的旧筛选；KPI 跳转的预设由 openMetricList 在 applyTab 之后补设。
    state.filters = JSON.parse(JSON.stringify(DEFAULT_FILTERS));
    state.page = { ...(tab.state.page || {}) };
    state.sort = { ...(tab.state.sort || {}) };
    state.expandedDocs = new Set(tab.state.expandedDocs || []);
    state.trendRange = tab.state.trendRange || 'month';
  }

  function hashFor(view, section) {
    if (view === 'settings') return `#/settings/${section || 'company'}`;
    return `#/${view}`;
  }

  function findTab(view, section) {
    return state.tabs.find((t) => t.view === view && (view !== 'settings' || t.settingsSection === section));
  }

  function newTab(view, section, hash) {
    state.tabSeq += 1;
    const tab = {
      id: `tab_${state.tabSeq}`,
      view,
      settingsSection: section || 'company',
      hash: hash || hashFor(view, section),
      title: tabTitle(view, section),
      state: {
        // v2.4.3：新标签一律用默认筛选，不继承当前标签的筛选/日期范围
        filters: JSON.parse(JSON.stringify(DEFAULT_FILTERS)),
        page: {}, sort: {}, expandedDocs: [], trendRange: state.trendRange,
      },
      scrollTop: 0,
    };
    state.tabs.push(tab);
    return tab;
  }

  // hashchange 入口：根据当前 hash 找或建标签并激活
  function syncTabFromHash() {
    const prevId = state.activeTabId;
    const view = currentView();
    const section = currentSettingsSection();
    stashTabForm(prevId);
    snapshotActiveTab();
    let tab = findTab(view, section);
    if (!tab) tab = newTab(view, section);
    tab.hash = location.hash || hashFor(view, section);
    state.activeTabId = tab.id;
    applyTab(tab);
    restoreTabForm(tab.id);
    const content = $('#app');
    if (content) content.scrollTop = tab.scrollTop || 0;
  }

  function renderTabs() {
    const bar = $('#tabbar');
    if (!bar) return;
    bar.innerHTML = state.tabs.map((t) => {
      const active = t.id === state.activeTabId;
      return `<div class="tab-item ${active ? 'active' : ''}" role="tab" aria-selected="${active}" data-action="tab-switch" data-id="${t.id}" title="${esc(t.title)}">
        <span class="tab-dot"></span><span>${esc(t.title)}</span>
        <span class="tab-close" data-action="tab-close" data-id="${t.id}" title="关闭标签"><svg class="icon"><use href="#i-close"/></svg></span>
      </div>`;
    }).join('') + `<button class="tab-new" data-action="tab-home" title="回到经营概览"><svg class="icon"><use href="#i-grid"/></svg></button>`;
    const active = bar.querySelector('.tab-item.active');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // 导航到指定视图：已有标签则激活，否则新建（用于「回到经营概览」等按钮）
  async function syncTabFromHashTo(view, section) {
    let tab = findTab(view, section);
    if (!tab) tab = newTab(view, section);
    // v2.4.3：进入列表（含跳转到的就是当前标签）时筛选恢复默认，全部数据显示
    state.filters = JSON.parse(JSON.stringify(DEFAULT_FILTERS));
    await switchTab(tab.id);
  }

  // 未保存检测：有打开的表单弹窗，或表单内已发生输入
  function hasUnsavedForm() {
    if (state.formDirty) return true;
    const root = $('#modalRoot');
    if (root && root.classList.contains('open') && root.querySelector('form[data-form]')) return true;
    return false;
  }

  let suppressHashSync = false;

  async function switchTab(id) {
    const tab = state.tabs.find((t) => t.id === id);
    if (!tab || id === state.activeTabId) return;
    // v1.9.3：标签表单的草稿随标签保留，切换不丢失——暂存当前表单 DOM
    stashTabForm(state.activeTabId);
    snapshotActiveTab();
    state.activeTabId = tab.id;
    applyTab(tab);
    suppressHashSync = true;
    location.hash = tab.hash || hashFor(tab.view, tab.settingsSection);
    render();
    restoreTabForm(tab.id); // 切回时还原该标签的表单草稿
    const content = $('#app');
    if (content) content.scrollTop = tab.scrollTop || 0;
    setTimeout(() => { suppressHashSync = false; }, 100);
  }

  async function closeTab(id) {
    const idx = state.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const tab = state.tabs[idx];
    if (id === state.activeTabId && hasUnsavedForm() && !(await confirmDialog({
      title: '关闭页面',
      message: '当前有未保存的表单内容，关闭后修改将丢失。确定关闭吗？',
      confirmText: '放弃并关闭',
    }))) return;
    state.tabs.splice(idx, 1);
    // v1.9.3 清理被关闭标签的表单草稿
    delete state.tabForms[id];
    const box0 = tabFormDomCache[id];
    if (box0 && box0.parentNode) box0.parentNode.removeChild(box0);
    delete tabFormDomCache[id];
    if (id === state.activeTabId) {
      const next = state.tabs[Math.min(idx, state.tabs.length - 1)];
      if (next) {
        state.activeTabId = next.id;
        applyTab(next);
        suppressHashSync = true;
        location.hash = next.hash || hashFor(next.view, next.settingsSection);
        render();
        restoreTabForm(next.id);
        const content = $('#app');
        if (content) content.scrollTop = next.scrollTop || 0;
        setTimeout(() => { suppressHashSync = false; }, 100);
      }
    }
    renderTabs();
  }

  function render() {
    const app = $('#app');
    if (!app) return;
    hideChartFloatTip();
    closeColFilterMenu();
    // v1.9.4 最后防线：表单容器若有残留状态会让主内容区被隐藏（白屏），此处按当前标签校正
    const formHost = $('#tabFormHost');
    if (formHost) {
      const tf = state.tabForms && state.tabForms[state.activeTabId];
      const hasForm = (tf && tf.html) || formHost.firstChild;
      if (!hasForm) {
        formHost.innerHTML = '';
        document.body.classList.remove('tab-form-open');
      }
    }
    if (!state.data) {
      app.innerHTML = `<div class="empty"><div class="empty-orb">${icon('spark')}</div><h3>正在加载经营数据</h3><p>本地数据读取中，请稍候…</p></div>`;
      return;
    }
    // 任意筛选条件变化后回到第 1 页，避免停留在超出范围的页码
    const sig = JSON.stringify(state.filters);
    if (lastFilterSig !== null && sig !== lastFilterSig) state.page = {};
    lastFilterSig = sig;
    setActiveNav();
    // 订货单列表默认使用更宽布局；离开该页自动退出全屏
    Object.keys(VIEW_META).forEach((v) => document.body.classList.toggle('view-' + v, state.view === v));
    if (state.view !== 'orders') document.body.classList.remove('orders-fullscreen');
    updateShell();
    renderTabs();
    const meta = state.view === 'settings'
      ? ['系统设置', (SETTINGS_SECTIONS[state.settingsSection] || SETTINGS_SECTIONS.company).label]
      : VIEW_META[state.view] || VIEW_META.dashboard;
    const crumbRoot = $('#crumbRoot');
    const crumbPage = $('#crumbPage');
    if (crumbRoot) crumbRoot.textContent = meta[0];
    if (crumbPage) crumbPage.textContent = meta[1];
    const company = state.data.settings.companyName || '钉我进销存';
    document.title = `${meta[1]} · ${company}`;
    app.innerHTML = viewHTML();
    applyStaffGating();
    injectToolbarPageSize();
    injectTableConfigButtons();
    applyTableConfigs();
    applyActionConfigs();
    bindSearch();
    renderChat(state.view === 'chat');
    if (state.view === 'settings' && state.settingsSection === 'backup') loadBackups();
  }

  // v2.3.14 系统设置子菜单：进入设置自动展开、离开自动收起，期间可手动合上
  function settingsNavIsOpen() {
    return state.settingsNavOpen == null ? state.view === 'settings' : !!state.settingsNavOpen;
  }
  function applySettingsNav() {
    const group = $('#settingsGroup');
    if (group) group.classList.toggle('open', settingsNavIsOpen());
  }
  function toggleSettingsNav(force) {
    state.settingsNavOpen = force == null ? !settingsNavIsOpen() : !!force;
    applySettingsNav();
  }

  function setActiveNav() {
    $$('#nav .nav-item').forEach((el) => el.classList.toggle('active', el.dataset.view === state.view));
    const inSettings = state.view === 'settings';
    $$('#navSub .nav-sub-item').forEach((el) => {
      el.classList.toggle('active', inSettings && el.dataset.sub === state.settingsSection);
    });
    // 只在视图切换时重置为自动，避免每次重绘都把用户手动合上的子菜单强行打开
    if (state._lastNavView !== state.view) {
      state.settingsNavOpen = null;
      state._lastNavView = state.view;
    }
    applySettingsNav();
    if (inSettings) {
      const activeSub = $('#navSub .nav-sub-item.active');
      if (activeSub && activeSub.scrollIntoView) activeSub.scrollIntoView({ block: 'nearest' });
    }
  }

  function viewHTML() {
    switch (state.view) {
      case 'chat':
        return chatPageHTML();
      case 'purchases':
        return purchasesHTML();
      case 'sales':
        return salesHTML();
      case 'orders':
        return ordersHTML();
      case 'receipts':
        return receiptsHTML();
      case 'payments':
        return paymentsHTML();
      case 'invoices':
        return invoicesHTML();
      case 'serviceSettlements':
        return serviceSettlementsHTML();
      case 'monthSettlements':
        return monthSettlementsHTML();
      case 'items':
        return itemsHTML();
      case 'partners':
        return partnersHTML();
      case 'settings':
        return settingsHTML();
      default:
        return dashboardHTML();
    }
  }
  function updateShell() {
    const d = state.data;
    if (!d) return;
    const todayEl = $('#todayText');
    if (todayEl) todayEl.textContent = todayCN();
    const settings = d.settings || {};
    const team = settings.team || {};
    const user = settings.currentUser || {};
    const displayName = user.name || team.operator || '';
    const un = $('#userName');
    const ur = $('#userRole');
    if (un) un.textContent = displayName || '未设置';
    if (ur) ur.textContent = user.role || '操作人';
    const menuName = $('#userMenuName');
    if (menuName) menuName.textContent = displayName || '操作人';
    const avatar = $('.user-chip .avatar');
    if (avatar) avatar.textContent = displayName ? String(displayName).charAt(0) : '·';

    const company = settings.companyName || '';
    const companyEl = $('#companyName');
    if (companyEl) {
      companyEl.textContent = company || '未设置公司名称';
      if (companyEl.parentElement) companyEl.parentElement.title = company || '未设置公司名称';
    }
    const companyMark = $('.company-chip .company-mark');
    if (companyMark) companyMark.textContent = company ? String(company).charAt(0) : '企';

    // v2.3.14 岗位人员改为「岗位与权限」独立管理，侧边栏不再展示固定三类署名
    const teamStrip = $('#teamStrip');
    if (teamStrip) {
      teamStrip.innerHTML = '';
      teamStrip.style.display = 'none';
    }

    const purchases = d.purchases.filter((p) => p.status === 'draft').length;
    const sales = d.sales.filter((s) => s.status === 'draft').length;
    const low = d.metrics.lowStockCount;
    const setCount = (name, value, danger) => {
      const el = $(`#nav [data-count="${name}"]`);
      if (!el) return;
      el.textContent = value;
      el.classList.toggle('show', value > 0);
      el.classList.toggle('danger', !!danger);
    };
    setCount('purchases', purchases);
    setCount('sales', sales);
    setCount('lowstock', low, true);
    // 待结账提示：上月未结账时侧边栏显示红点 1
    setCount('pendingSettle', d.pendingSettlementMonth ? 1 : 0, true);

    const dot = $('#todoDot');
    if (dot) dot.classList.toggle('show', (d.todos || []).length > 0);
  }

  function bindContractLayoutInput() {
    document.addEventListener('focusin', (e) => {
      const t = e.target;
      if (t && t.classList && t.classList.contains('cb-text')) cbLastInput = t;
    });
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (t && t.classList && t.classList.contains('cb-text')) refreshContractLayoutPreview();
    });
  }

  function bindSearch() {
    $$('[data-search]').forEach((input) => {
      const group = input.dataset.search;
      let timer = null;
      let composing = false;
      const apply = () => {
        if (composing || input.isComposing) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (composing) return;
          const pos = input.value.length;
          state.filters[group].q = input.value.trim();
          render();
          const next = $(`[data-search="${group}"]`);
          if (next) {
            next.focus();
            try { next.setSelectionRange(pos, pos); } catch (_) { /* ignore */ }
          }
        }, 220);
      };
      input.addEventListener('compositionstart', () => {
        composing = true;
        clearTimeout(timer);
      });
      input.addEventListener('input', apply);
      input.addEventListener('compositionend', () => {
        composing = false;
        apply();
      });
    });
  }

  let invoiceTimer = null;
  function applyInvoiceFilter(input) {
    const key = input.dataset.invFilter;
    if (!key) return;
    if (input.dataset.composing === '1' || input.isComposing) return;
    state.filters.invoices[key] = input.value;
    clearTimeout(invoiceTimer);
    const pos = input.value.length;
    invoiceTimer = setTimeout(() => {
      render();
      const next = $(`[data-inv-filter="${key}"]`);
      if (next) {
        next.focus();
        if (next.setSelectionRange && next.type !== 'date' && next.type !== 'number') {
          try { next.setSelectionRange(pos, pos); } catch (_) { /* ignore */ }
        }
      }
    }, input.tagName === 'SELECT' || input.type === 'date' ? 0 : 220);
  }

  function pageHead(title, desc, actions = '') {
    return `<div class="page-head"><div><h1>${title}</h1><p>${desc}</p></div><div class="page-actions">${actions}</div></div>`;
  }

  function metricMonthRange() {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const d = now.getDate();
    return {
      start: localISO(new Date(y, m, 1)),
      end: localISO(new Date(y, m + 1, 0)),
      overdueEnd: localISO(new Date(y, m, d - 30)),
      key: `${y}-${pad(m + 1)}`,
    };
  }

  function metricRow(no, date, partner, amount, note, kind, id) {
    return { no, date, partner, amount, note, kind, id };
  }

  function outstandingOfDoc(d) {
    return round2(Math.max(0, n(d.total) - n(d.receivedAmount != null ? d.receivedAmount : d.paidAmount)));
  }

  function metricDetail(key, tabKey) {
    const m = state.data.metrics || {};
    const range = metricMonthRange();
    const sales = (state.data.sales || []).filter((s) => s.status === 'approved');
    const purchases = (state.data.purchases || []).filter((p) => p.status === 'approved');
    const issued = (state.data.invoices || []).filter((i) => i.status === 'issued');
    const noDeductIds = new Set((state.data.purchases || []).filter((p) => p.noTaxDeduct).map((p) => p.id));
    const invoiceTax = (i) => (i.outputTax != null ? n(i.outputTax) : n(i.taxAmount));
    const invoiceInputTax = (i) => (i.inputTax != null ? n(i.inputTax) : n(i.taxAmount));
    const netOf = (d) => (d.netAmount != null ? n(d.netAmount) : round2(n(d.total) / (1 + (n(d.taxRate) || 13) / 100)));
    const costOf = (d) => (d.costAmount != null ? n(d.costAmount) : n(d.total));
    const monthSalesDocs = sales.filter((s) => s.date >= range.start && s.date <= range.end);
    const monthPurchaseDocs = purchases.filter((p) => p.date >= range.start && p.date <= range.end);
    const saleRow = (s, amount, note) => metricRow(s.no, s.date, s.customerName || '—', amount, note || `${s.itemSummary || ''}`, 'sale', s.id);
    const purchaseRow = (p, amount, note) => metricRow(p.no, p.date, p.supplierName || '—', amount, note || `${p.itemSummary || ''}`, 'purchase', p.id);
    const invoiceRow = (i, amount, note) => metricRow(i.invoiceNo || i.no, i.date, i.partnerName || '—', amount, note || (i.type === 'sales' ? '销项发票' : '进项发票'), 'invoice', i.id);
    const out = { title: '', hint: '', value: 0, tabs: [], view: '', preset: {} };
    const salePreset = (extra = {}) => ({ status: ['approved'], q: '', from: '', to: '', amountMin: '', amountMax: '', payStatus: [], invoiceStatus: [], partner: '', ...extra });

    if (key === 'monthSales') {
      out.title = '本月销售额';
      out.hint = '已审核出货单 · 日期在本月内';
      out.value = m.monthSales || 0;
      out.view = 'sales';
      out.preset = salePreset({ from: range.start, to: range.end });
      out.tabs = [{ key: 'all', label: '本月订单', rows: monthSalesDocs.map((s) => saleRow(s, n(s.total))) }];
    } else if (key === 'receivable') {
      const open = sales.filter((s) => outstandingOfDoc(s) > 0.009);
      const monthRows = open.filter((s) => s.date >= range.start && s.date <= range.end).map((s) => saleRow(s, outstandingOfDoc(s), `未收 ${money(outstandingOfDoc(s))}`));
      const overdueRows = open.filter((s) => s.date <= range.overdueEnd).map((s) => saleRow(s, outstandingOfDoc(s), `超期 ${money(outstandingOfDoc(s))}`));
      const allRows = open.map((s) => saleRow(s, outstandingOfDoc(s), `未收 ${money(outstandingOfDoc(s))}`));
      out.title = '应收账款';
      out.hint = '已审核出货单中尚未收回的金额（含未收款、部分收款）';
      out.value = m.receivable || 0;
      out.view = 'sales';
      out.tabs = [
        { key: 'month', label: '本月应收', rows: monthRows, preset: salePreset({ from: range.start, to: range.end, payStatus: ['unpaid', 'partial'] }) },
        { key: 'overdue', label: '超期应收', rows: overdueRows, preset: salePreset({ to: range.overdueEnd, payStatus: ['unpaid', 'partial'] }) },
        { key: 'all', label: '全部未收', rows: allRows, preset: salePreset({ payStatus: ['unpaid', 'partial'] }) },
      ];
    } else if (key === 'stockValue') {
      out.title = '库存金额';
      out.hint = '参与库存管理的商品 · 库存数量 × 进货价';
      out.value = m.stockValue || 0;
      out.view = 'items';
      out.preset = { q: '', cat: 'all', mode: 'all', stockState: 'all', valueMin: '', valueMax: '' };
      out.tabs = [{ key: 'all', label: '库存商品', rows: (state.data.items || []).filter((i) => i.manageStock !== false).map((i) => metricRow(i.code || '—', '—', i.name, round2(n(i.stock) * n(i.purchasePrice)), `库存 ${qtyText(i.stock)} ${i.unit || ''}`, 'item', i.id)) }];
    } else if (key === 'monthPurchase') {
      out.title = '本月采购额';
      out.hint = '已审核进货单 · 日期在本月内';
      out.value = m.monthPurchase || 0;
      out.view = 'purchases';
      out.preset = { status: ['approved'], q: '', from: range.start, to: range.end, amountMin: '', amountMax: '', payStatus: [], invoiceStatus: [], partner: '' };
      out.tabs = [{ key: 'all', label: '本月进货', rows: monthPurchaseDocs.map((p) => purchaseRow(p, n(p.total))) }];
    } else if (key === 'monthOutputTax') {
      const rows = issued.filter((i) => i.type === 'sales' && i.date >= range.start && i.date <= range.end);
      out.title = '本月销项税额';
      out.hint = '本月已开具的销项发票税额，按发票日期独立计算，不累计上月';
      out.value = m.monthOutputTax != null ? m.monthOutputTax : round2(sum(rows, invoiceTax));
      out.view = 'invoices';
      out.preset = { type: 'sales', view: 'invoices', q: '', no: '', partner: '', bill: '', from: range.start, to: range.end, amountMin: '', amountMax: '', taxMin: '', taxMax: '', openMin: '', openMax: '', status: 'issued' };
      out.tabs = [{ key: 'all', label: '本月销项发票', rows: rows.map((i) => invoiceRow(i, invoiceTax(i))) }];
    } else if (key === 'monthInputTax') {
      const rows = issued.filter((i) => i.type === 'purchase' && i.date >= range.start && i.date <= range.end && !(i.billIds || []).some((id) => noDeductIds.has(id)));
      out.title = '本月进项税额';
      out.hint = '本月已收到的进项发票税额，服务费普票不计入抵扣';
      out.value = m.monthInputTax != null ? m.monthInputTax : round2(sum(rows, invoiceInputTax));
      out.view = 'invoices';
      out.preset = { type: 'purchase', view: 'invoices', q: '', no: '', partner: '', bill: '', from: range.start, to: range.end, amountMin: '', amountMax: '', taxMin: '', taxMax: '', openMin: '', openMax: '', status: 'issued' };
      out.tabs = [{ key: 'all', label: '本月进项发票', rows: rows.map((i) => invoiceRow(i, invoiceInputTax(i))) }];
    } else if (key === 'monthTaxDiff') {
      const rows = issued.filter((i) => i.date >= range.start && i.date <= range.end).map((i) => {
        const amount = i.type === 'sales' ? -invoiceTax(i) : (i.billIds || []).some((id) => noDeductIds.has(id)) ? 0 : invoiceInputTax(i);
        return invoiceRow(i, round2(amount), i.type === 'sales' ? '销项（扣减）' : '进项（增加）');
      }).filter((r) => Math.abs(r.amount) > 0.009);
      out.title = '本月税额差';
      out.hint = '本月进项税额 − 本月销项税额，仅统计本月已开票';
      out.value = m.monthTaxDiff != null ? m.monthTaxDiff : round2(sum(rows, (r) => r.amount));
      out.view = 'invoices';
      out.preset = { type: 'sales', view: 'invoices', q: '', no: '', partner: '', bill: '', from: range.start, to: range.end, amountMin: '', amountMax: '', taxMin: '', taxMax: '', openMin: '', openMax: '', status: 'issued' };
      out.tabs = [{ key: 'all', label: '本月税额构成', rows }];
    } else if (key === 'totalOutputTax') {
      out.title = '累计销项税额';
      out.hint = '已开具的销项发票税额';
      out.value = m.totalOutputTax != null ? m.totalOutputTax : invoiceTaxSummary().output;
      out.view = 'invoices';
      out.preset = { type: 'sales', view: 'invoices', q: '', no: '', partner: '', bill: '', from: '', to: '', amountMin: '', amountMax: '', taxMin: '', taxMax: '', openMin: '', openMax: '', status: 'issued' };
      out.tabs = [{ key: 'all', label: '销项发票', rows: issued.filter((i) => i.type === 'sales').map((i) => invoiceRow(i, invoiceTax(i))) }];
    } else if (key === 'totalInputTax') {
      const rows = issued.filter((i) => i.type === 'purchase' && !(i.billIds || []).some((id) => noDeductIds.has(id)));
      out.title = '累计进项税额';
      out.hint = '已收到的进项发票税额，服务费普票不计入抵扣';
      out.value = m.totalInputTax != null ? m.totalInputTax : invoiceTaxSummary().input;
      out.view = 'invoices';
      out.preset = { type: 'purchase', view: 'invoices', q: '', no: '', partner: '', bill: '', from: '', to: '', amountMin: '', amountMax: '', taxMin: '', taxMax: '', openMin: '', openMax: '', status: 'issued' };
      out.tabs = [{ key: 'all', label: '进项发票', rows: rows.map((i) => invoiceRow(i, invoiceInputTax(i))) }];
    } else if (key === 'totalTaxDiff') {
      const rows = issued.map((i) => {
        const amount = i.type === 'sales' ? -invoiceTax(i) : (i.billIds || []).some((id) => noDeductIds.has(id)) ? 0 : invoiceInputTax(i);
        return invoiceRow(i, round2(amount), i.type === 'sales' ? '销项（扣减）' : '进项（增加）');
      }).filter((r) => Math.abs(r.amount) > 0.009);
      out.title = '累计税额差';
      out.hint = '进项税额 − 销项税额，仅统计已开票';
      out.value = m.totalTaxDiff != null ? m.totalTaxDiff : invoiceTaxSummary().diff;
      out.view = 'invoices';
      out.preset = { type: 'sales', view: 'invoices', q: '', no: '', partner: '', bill: '', from: '', to: '', amountMin: '', amountMax: '', taxMin: '', taxMax: '', openMin: '', openMax: '', status: 'issued' };
      out.tabs = [{ key: 'all', label: '税额构成', rows }];
    } else if (key === 'grossProfit' || key === 'goodsGrossProfit' || key === 'serviceGrossProfit' || key === 'comprehensiveGrossProfit') {
      const amountOf = (s) => {
        const goods = round2(netOf(s) - costOf(s));
        const service = n(s.serviceNet || 0);
        if (key === 'goodsGrossProfit') return goods;
        if (key === 'serviceGrossProfit') return service;
        return round2(goods + service);
      };
      const rows = monthSalesDocs.filter((s) => Math.abs(amountOf(s)) > 0.009).map((s) => saleRow(s, amountOf(s), key === 'serviceGrossProfit' ? '技术服务毛利' : '本月毛利'));
      if (key === 'comprehensiveGrossProfit') {
        const fee = round2(m.settledServiceFee || 0);
        if (fee > 0.009) rows.push(metricRow('服务费结算', range.key, '已结算服务费', -fee, '扣除服务费后', 'settlement', ''));
      }
      out.title = ({ grossProfit: '本月毛利（结算前）', goodsGrossProfit: '商品毛利', serviceGrossProfit: '技术服务毛利', comprehensiveGrossProfit: '综合毛利' })[key];
      out.hint = key === 'comprehensiveGrossProfit' ? '商品毛利 + 技术服务毛利 − 已结算服务费' : '已审核出货单 · 本月';
      out.value = m[key] != null ? m[key] : 0;
      out.view = 'sales';
      out.preset = salePreset({ from: range.start, to: range.end });
      out.tabs = [{ key: 'all', label: '毛利明细', rows }];
    } else if (key === 'settledServiceFee') {
      const rows = (state.data.serviceSettlements || []).filter((x) => String(x.month) === range.key).map((x) => metricRow(x.month, x.date || '', x.partnerName || '—', n(x.amount), x.note || '服务费结算', 'settlement', x.id));
      out.title = '已结算服务费';
      out.hint = `${range.key} 已登记的服务费结算`;
      out.value = m.settledServiceFee || 0;
      out.view = 'serviceSettlements';
      out.preset = {};
      out.tabs = [{ key: 'all', label: '本月结算', rows }];
    } else {
      out.title = '指标明细';
      out.hint = '暂无明细口径';
      out.tabs = [{ key: 'all', label: '明细', rows: [] }];
    }
    const tab = out.tabs.find((t) => t.key === tabKey) || out.tabs.find((t) => t.key === 'all') || out.tabs[0];
    out.tab = tab.key;
    out.rows = tab.rows || [];
    out.preset = tab.preset || out.preset;
    return out;
  }

  function metricPivotGroups(rows) {
    const map = new Map();
    for (const row of rows) {
      const key = row.partner || '未分类';
      const cur = map.get(key) || { name: key, count: 0, amount: 0 };
      cur.count += 1;
      cur.amount = round2(cur.amount + n(row.amount));
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 8);
  }

  function openMetricDetail(key, tabKey) {
    const cfg = metricDetail(key, tabKey);
    const rows = cfg.rows || [];
    const total = round2(sum(rows, (r) => r.amount));
    const groups = metricPivotGroups(rows);
    const activeTab = cfg.tab;
    const body = `
      <div class="pivot-summary">
        <div><span>指标金额</span><strong>${money(cfg.value)}</strong></div>
        <div><span>明细合计</span><strong>${money(total)}</strong></div>
        <div><span>单据笔数</span><strong>${rows.length}</strong><small>笔</small></div>
      </div>
      <div class="metric-tabs">${cfg.tabs.map((t) => `<button class="btn sm ${t.key === activeTab ? 'primary' : ''}" data-action="metric-tab" data-metric="${esc(key)}" data-tab="${esc(t.key)}">${esc(t.label)}</button>`).join('')}</div>
      <div class="notice">${icon('spark')}<span>${esc(cfg.hint)}</span></div>
      <div class="card-head" style="margin-top:12px"><h4>按往来单位 / 商品汇总</h4><div class="sub">前 ${groups.length} 项</div></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>名称</th><th class="right">笔数</th><th class="right">金额</th></tr></thead><tbody>${groups.map((g) => `<tr><td>${esc(g.name)}</td><td class="right">${g.count}</td><td class="right amount">${money(g.amount)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">暂无数据</td></tr>'}</tbody></table></div>
      <div class="card-head" style="margin-top:14px"><h4>明细列表</h4><div class="sub">点击单号可直接打开单据</div></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>单号 / 编码</th><th>日期</th><th>往来单位 / 商品</th><th class="right">金额</th><th>说明</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${r.kind && r.id ? `<button class="link-btn" data-action="metric-doc" data-kind="${esc(r.kind)}" data-id="${esc(r.id)}">${esc(r.no)}</button>` : esc(r.no)}</td><td>${esc(r.date)}</td><td>${esc(r.partner)}</td><td class="right amount">${money(r.amount)}</td><td class="muted">${esc(r.note || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">暂无符合条件的单据</td></tr>'}</tbody></table></div>`;
    openContentModal({
      title: cfg.title,
      subtitle: `${cfg.hint} · 共 ${rows.length} 笔`,
      body,
      footer: `${cfg.view ? `<button class="btn primary" data-action="metric-open-list" data-metric="${esc(key)}" data-tab="${esc(activeTab)}">查看全部</button>` : ''}<button class="btn" data-action="close-modal">关闭</button>`,
      size: 'lg',
    });
  }

  function openMetricList(metric, tabKey) {
    const cfg = metricDetail(metric, tabKey);
    if (!cfg.view) return toast('暂不支持跳转该列表', 'error');
    closeModal();
    state.page[cfg.view] = 1;
    // v2.4.3：applyTab / syncTabFromHashTo 会把筛选重置为默认，KPI 预设需在跳转完成后再应用
    syncTabFromHashTo(cfg.view, cfg.section).then(() => {
      if (state.filters[cfg.view] && cfg.preset) Object.assign(state.filters[cfg.view], cfg.preset);
      render();
    });
  }

  function openMetricDoc(kind, id) {
    if (!id) return;
    closeModal();
    if (kind === 'sale' || kind === 'purchase') openDoc(kind, id);
    else if (kind === 'invoice') openInvoice(id);
  }

  function statStrip(items) {
    return `<div class="stat-strip">${items
      .map(([label, value, sub, action]) => {
        const attrs = action ? ` class="stat-clickable" data-action="${action[0]}" ${Object.entries(action[1] || {}).map(([k, v]) => `data-${k}="${esc(v)}"`).join('')} title="点击进入"` : '';
        return `<div${attrs}><span>${label}</span><strong>${value}${sub ? `<small>${sub}</small>` : ''}</strong></div>`;
      })
      .join('')}</div>`;
  }

  function seg(group, key, options, current) {
    return `<div class="seg">${options
      .map(([value, label]) => `<button class="${value === current ? 'on' : ''}" data-action="filter" data-group="${group}" data-key="${key}" data-value="${value}">${label}</button>`)
      .join('')}</div>`;
  }

  function searchBox(group, placeholder) {
    return `<div class="field-search">${icon('search')}<input data-search="${group}" value="${esc(state.filters[group].q)}" placeholder="${placeholder}"></div>`;
  }

  function emptyTable(colspan, text) {
    return `<tr><td colspan="${colspan}"><div class="table-empty">${icon('search')}<div>${esc(text)}</div></div></td></tr>`;
  }

  /* 列表分页：每页 20 / 50 / 100 条，每个页面独立记住当前页码 */
  function paginate(list, view) {
    const size = PAGE_SIZES.includes(Number(state.pageSize)) ? Number(state.pageSize) : PAGE_SIZES[0];
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / size));
    let page = Number(state.page[view]) || 1;
    if (page > pages) page = pages;
    if (page < 1) page = 1;
    state.page[view] = page;
    const start = (page - 1) * size;
    return {
      rows: list.slice(start, start + size),
      page, pages, total, size,
      from: total ? start + 1 : 0,
      to: Math.min(start + size, total),
    };
  }

  function pageSizeSelectHTML() {
    const options = PAGE_SIZES.map((s) => `<option value="${s}" ${s === Number(state.pageSize) ? 'selected' : ''}>${s}</option>`).join('');
    return `<label class="pager-size">每页 <select data-page-size aria-label="每页显示条数">${options}</select> 条</label>`;
  }

  // 数据量大时不必滚到表格底部，工具栏右侧也可直接切换每页条数
  function injectToolbarPageSize() {
    const card = $$('#app .card').find((c) => c.querySelector('.pager'));
    if (!card) return;
    const toolbar = card.querySelector('.toolbar');
    if (toolbar) {
      toolbar.classList.add('has-page-size');
      toolbar.insertAdjacentHTML('beforeend', `<span class="toolbar-page-size">${pageSizeSelectHTML()}</span>`);
      return;
    }
    const wrap = card.querySelector('.table-wrap');
    if (wrap) wrap.insertAdjacentHTML('beforebegin', `<div class="toolbar toolbar-pager-only"><span class="toolbar-page-size">${pageSizeSelectHTML()}</span></div>`);
  }

  function pagerHTML(view, p) {
    const btn = (page, label, disabled) => `<button type="button" class="pager-btn" data-action="page-go" data-view="${view}" data-page="${page}" ${disabled ? 'disabled' : ''}>${label}</button>`;
    return `<div class="pager">
      <span class="pager-info">共 <b>${p.total}</b> 条${p.total ? ` · 当前显示 ${p.from}–${p.to} 条` : ''}</span>
      ${pageSizeSelectHTML()}
      <div class="pager-nav">
        ${btn(1, '首页', p.page <= 1)}
        ${btn(p.page - 1, '上一页', p.page <= 1)}
        <span class="pager-current">第 ${p.page} / ${p.pages} 页</span>
        ${btn(p.page + 1, '下一页', p.page >= p.pages)}
        ${btn(p.pages, '末页', p.page >= p.pages)}
      </div>
    </div>`;
  }

  /* ------------------------------------------------------------
     仪表盘
     ------------------------------------------------------------ */
  function dashboardHTML() {
    const d = state.data;
    const m = d.metrics;
    const hour = new Date().getHours();
    const greet = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
    const trend = d.trends || [];
    const todos = (d.todos || []).slice(0, 4);
    const low = (d.lowStock || []).slice(0, 4);
    const top = (d.topItems || []).slice(0, 4);
    const maxTop = Math.max(...top.map((t) => n(t.amount)), 1);

    return `
      <div class="hero">
        <div class="hero-main">
          <div class="hero-eyebrow">${esc(todayCN())} · 实时经营看板</div>
          <h1>${greet}${esc((d.settings.currentUser || {}).name || (d.settings.team || {}).operator || '') ? `，${esc((d.settings.currentUser || {}).name || (d.settings.team || {}).operator)}` : ''}</h1>
          <p>${
            m.itemCount === 0 && m.customerCount === 0 && m.supplierCount === 0
              ? '账套已清空。先建立商品和往来单位，或直接对我说「新增客户：宁波启明智能，联系人 王工」。'
              : `今天有 <strong>${m.draftCount}</strong> 张单据待审核，<strong>${m.lowStockCount}</strong> 个商品库存低于安全线${
                  m.overdueReceivable ? `，应收逾期 <strong>${money(m.overdueReceivable)}</strong>` : ''
                }。可以直接告诉我业务意图，写操作会先预览再确认。`
          }</p>
        </div>
        <div class="hero-actions">
          <button class="hero-btn" data-action="open-chat">${icon('spark')} 对话开单</button>
          <button class="hero-btn solid" data-action="new-doc" data-kind="sale">${icon('plus')} 新建出货单</button>
        </div>
      </div>

      ${
        m.itemCount === 0
          ? `<section class="card onboard-card">
              <div class="card-head">
                <div><h3>账套已就绪</h3><div class="sub">当前没有商品和往来单位，先完成基础资料，再开第一张单</div></div>
                <span class="badge info">3 步开始</span>
              </div>
              <div class="onboard-steps">
                <button class="onboard-step" data-action="new-item"><b>01</b><span><strong>新增商品</strong><small>名称、单位、进价与售价</small></span>${icon('arrow-right')}</button>
                <button class="onboard-step" data-action="new-partner"><b>02</b><span><strong>新增客户 / 供应商</strong><small>建立往来单位与联系人</small></span>${icon('arrow-right')}</button>
                <button class="onboard-step" data-action="new-doc" data-kind="purchase"><b>03</b><span><strong>开第一张进货单</strong><small>审核后自动增加库存</small></span>${icon('arrow-right')}</button>
              </div>
            </section>`
          : ''
      }

      <div class="kpi-grid">
        <div class="kpi" data-action="metric-detail" data-metric="monthSales" title="点击查看明细">
          <div class="kpi-top"><span>本月销售额</span><span class="kicon">${icon('truck')}</span></div>
          <div class="kpi-value">${money(m.monthSales)}</div>
          <div class="kpi-foot">${deltaHTML(m.monthSalesPct)}<span>较上月</span>${spark(trend.map((t) => t.sales))}</div>
        </div>
        <div class="kpi amber" data-action="metric-detail" data-metric="receivable" title="点击查看明细">
          <div class="kpi-top"><span>应收账款</span><span class="kicon">${icon('wallet')}</span></div>
          <div class="kpi-value">${money(m.receivable)}</div>
          <div class="kpi-foot">逾期 <b style="color:var(--red)">${money(m.overdueReceivable)}</b><span class="muted">· 毛利率 ${m.grossMargin}%</span></div>
        </div>
        <div class="kpi green" data-action="metric-detail" data-metric="stockValue" title="点击查看明细">
          <div class="kpi-top"><span>库存金额</span><span class="kicon">${icon('box')}</span></div>
          <div class="kpi-value">${money(m.stockValue)}</div>
          <div class="kpi-foot"><span>${m.itemCount} 个商品 · 库存 ${qtyText(m.totalStockQty)} 件</span></div>
        </div>
        <div class="kpi violet" data-action="metric-detail" data-metric="monthPurchase" title="点击查看明细">
          <div class="kpi-top"><span>本月采购额</span><span class="kicon">${icon('cart')}</span></div>
          <div class="kpi-value">${money(m.monthPurchase)}</div>
          <div class="kpi-foot">${deltaHTML(m.monthPurchasePct)}<span>较上月</span></div>
        </div>
      </div>

      <div class="stat-strip tax-strip">
        ${(() => {
          const r = metricMonthRange();
          const thisMonth = (state.data.invoices || []).filter((i) => i.status === 'issued' && i.date >= r.start && i.date <= r.end);
          const outCount = thisMonth.filter((i) => i.type === 'sales').length;
          const inCount = thisMonth.filter((i) => i.type === 'purchase').length;
          return `<div data-action="metric-detail" data-metric="monthOutputTax" title="点击查看本月明细"><span>本月销项税额</span><strong>${money(m.monthOutputTax || 0)}</strong><small>本月销项发票 ${outCount} 张</small></div>
        <div data-action="metric-detail" data-metric="monthInputTax" title="点击查看本月明细"><span>本月进项税额</span><strong>${money(m.monthInputTax || 0)}</strong><small>本月进项发票 ${inCount} 张</small></div>
        <div class="${n(m.monthTaxDiff) >= 0 ? 'tax-positive' : 'tax-negative'}" data-action="metric-detail" data-metric="monthTaxDiff" title="点击查看本月明细">
          <span>本月税额差</span><strong>${n(m.monthTaxDiff) > 0 ? '+' : ''}${money(m.monthTaxDiff || 0)}</strong><small>进项 − 销项 · 本月独立计算</small>
        </div>`;
        })()}
        <div data-action="metric-detail" data-metric="grossProfit" title="点击查看明细"><span>本月毛利（结算前）</span><strong>${money(m.grossProfit)}</strong><small>毛利率 ${n(m.grossMargin).toFixed(1)}%</small></div>
      </div>

      <div class="stat-strip profit-strip">
        <div data-action="metric-detail" data-metric="goodsGrossProfit" title="点击查看明细"><span>商品毛利</span><strong>${money(m.goodsGrossProfit || 0)}</strong><small>进销差价</small></div>
        <div data-action="metric-detail" data-metric="serviceGrossProfit" title="点击查看明细"><span>技术服务毛利</span><strong style="color:var(--primary)">${money(m.serviceGrossProfit || 0)}</strong><small>待月底结算</small></div>
        <div data-action="metric-detail" data-metric="settledServiceFee" title="点击查看明细"><span>已结算服务费</span><strong style="color:var(--red)">−${money(m.settledServiceFee || 0)}</strong><small>${esc(m.serviceMonth || '')}</small></div>
        <div class="${n(m.comprehensiveGrossProfit) >= 0 ? '' : 'tax-negative'}" data-action="metric-detail" data-metric="comprehensiveGrossProfit" title="点击查看明细"><span>综合毛利</span><strong>${money(m.comprehensiveGrossProfit != null ? m.comprehensiveGrossProfit : m.grossProfit)}</strong><small>扣除服务费后</small></div>
      </div>

      <div class="dash-grid">
        <div class="dash-col">
          <section class="card">
            <div class="card-head">
              <div><h3>销售与采购趋势</h3><div class="sub">${state.trendRange === 'year' ? '近 12 个月' : state.trendRange === 'week' ? '近 7 天' : '本月按日'}，含税金额 · 鼠标悬停查看金额</div></div>
              <div class="chart-tools">
                <div class="seg chart-range">
                  <button class="${state.trendRange === 'week' ? 'on' : ''}" data-action="trend-range" data-value="week">近7天</button>
                  <button class="${state.trendRange === 'month' ? 'on' : ''}" data-action="trend-range" data-value="month">月</button>
                  <button class="${state.trendRange === 'year' ? 'on' : ''}" data-action="trend-range" data-value="year">年</button>
                </div>
                <div class="chart-legend">
                  <span><i style="background:#2f5bea"></i>销售额</span>
                  <span><i style="background:#aebdf7"></i>采购额</span>
                </div>
              </div>
            </div>
            <div class="chart-wrap">${chartSVG(trendSeries(state.trendRange), state.trendRange)}</div>
            <div class="chart-tip" id="chartTip">将鼠标移到柱形上即可查看该日期的销售额与采购额</div>
          </section>

          <section class="card">
            <div class="card-head">
              <div><h3>最近单据</h3><div class="sub">跨进货、出货的最新业务</div></div>
              <a class="card-link" href="#/purchases">全部单据 ${icon('arrow-right')}</a>
            </div>
            <div class="table-wrap" style="margin-top:12px">
              <table class="data">
                <thead><tr><th>单据编号</th><th>类型</th><th>往来单位</th><th>金额</th><th>状态</th><th>日期</th></tr></thead>
                <tbody>${(d.recentDocs || []).slice(0, 6).map(recentRow).join('') || emptyTable(6, '暂无单据')}</tbody>
              </table>
            </div>
          </section>
        </div>

        <div class="dash-col">
          <section class="card">
            <div class="card-head">
              <div><h3>待办事项</h3><div class="sub">${(d.todos || []).length} 项需要处理</div></div>
              <span class="card-link" data-action="show-todos">全部 ${icon('arrow-right')}</span>
            </div>
            <div class="todo-list" style="margin-top:10px">
              ${todos.map(todoHTML).join('') || `<div class="table-empty">今天没有待办，喝杯茶吧</div>`}
            </div>
          </section>

          <section class="card">
            <div class="card-head">
              <div><h3>库存预警</h3><div class="sub">低于安全库存的商品</div></div>
              <a class="card-link" href="#/items">去补货 ${icon('arrow-right')}</a>
            </div>
            <div class="card-body" style="padding-top:12px">
              ${low
                .map(
                  (i) => `<div class="progress-row">
                    <span class="progress-name" title="${esc(i.name)}">${esc(i.name)} <span class="muted tiny">${esc(i.spec || '')}</span></span>
                    <span class="progress-track"><i style="width:${Math.max(4, Math.min(100, n(i.ratio)))}%;background:linear-gradient(90deg,#f6b45a,#dd4650)"></i></span>
                    <span class="progress-val" style="color:var(--red)">${qtyText(i.stock)}/${qtyText(i.safetyStock)}</span>
                  </div>`
                )
                .join('') || `<div class="muted tiny">库存状态良好，暂无预警商品。</div>`}
            </div>
          </section>

          <section class="card">
            <div class="card-head">
              <div><h3>本月热销商品</h3><div class="sub">按销售金额排序</div></div>
            </div>
            <div class="card-body" style="padding-top:12px">
              ${top
                .map(
                  (t) => `<div class="progress-row">
                    <span class="progress-name" title="${esc(t.name)}">${esc(t.name)} <span class="muted tiny">${esc(t.spec || '')}</span></span>
                    <span class="progress-track"><i style="width:${Math.max(6, (n(t.amount) / maxTop) * 100)}%"></i></span>
                    <span class="progress-val">${compactMoney(t.amount)}</span>
                  </div>`
                )
                .join('') || `<div class="muted tiny">本月还没有销售数据。</div>`}
            </div>
          </section>
        </div>
      </div>`;
  }

  function deltaHTML(pct) {
    const v = n(pct);
    const up = v >= 0;
    return `<span class="delta ${up ? 'up' : 'down'}">${icon(up ? 'arrow-up' : 'arrow-down')}${Math.abs(v).toFixed(1)}%</span>`;
  }

  function spark(values) {
    const max = Math.max(...values.map(n), 1);
    return `<span class="spark">${values
      .map((v, i) => `<i class="${i === values.length - 1 ? 'on' : ''}" style="height:${Math.max(3, Math.round((n(v) / max) * 22))}px"></i>`)
      .join('')}</span>`;
  }

  function trendSeries(range) {
    const today = new Date();
    const pad = (v) => String(v).padStart(2, '0');
    const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const map = new Map();
    const add = (key, type, amount) => {
      if (!map.has(key)) map.set(key, { sales: 0, purchases: 0 });
      map.get(key)[type] += n(amount);
    };
    for (const d of state.data.sales || []) {
      if (d.status !== 'approved') continue;
      add(d.date, 'sales', d.total);
    }
    for (const d of state.data.purchases || []) {
      if (d.status !== 'approved') continue;
      add(d.date, 'purchases', d.total);
    }
    if (range === 'week') {
      const out = [];
      for (let i = 6; i >= 0; i -= 1) {
        const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
        const key = iso(d);
        const v = map.get(key) || { sales: 0, purchases: 0 };
        out.push({ key, label: `${d.getMonth() + 1}/${d.getDate()}`, fullLabel: `${d.getMonth() + 1}月${d.getDate()}日`, sales: v.sales, purchases: v.purchases, showLabel: true });
      }
      return out;
    }
    if (range === 'year') {
      const out = [];
      for (let i = 11; i >= 0; i -= 1) {
        const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
        const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
        let sales = 0; let purchases = 0;
        for (const [k, v] of map) {
          if (k.slice(0, 7) === key) { sales += v.sales; purchases += v.purchases; }
        }
        out.push({ key, label: `${d.getMonth() + 1}月`, fullLabel: `${d.getFullYear()}年${d.getMonth() + 1}月`, sales, purchases, showLabel: true });
      }
      return out;
    }
    const year = today.getFullYear();
    const month = today.getMonth();
    const days = new Date(year, month + 1, 0).getDate();
    const out = [];
    for (let day = 1; day <= days; day += 1) {
      const key = `${year}-${pad(month + 1)}-${pad(day)}`;
      const v = map.get(key) || { sales: 0, purchases: 0 };
      out.push({ key, label: `${day}`, fullLabel: `${month + 1}月${day}日`, sales: v.sales, purchases: v.purchases, showLabel: day === 1 || day % 5 === 0 || day === days });
    }
    return out;
  }

  function chartSVG(trend, range) {
    if (!trend.length) return `<div class="table-empty">暂无趋势数据</div>`;
    const W = 720;
    const H = 218;
    const L = 48;
    const R = 12;
    const T = 14;
    const B = 30;
    const plotW = W - L - R;
    const plotH = H - T - B;
    const blank = trend.every((t) => !n(t.sales) && !n(t.purchases));
    const max = Math.max(...trend.map((t) => Math.max(n(t.sales), n(t.purchases))), 1);
    const mag = Math.pow(10, Math.floor(Math.log10(max)));
    const step = mag / 2 || 1;
    const nice = Math.ceil(max / step) * step;
    const y = (v) => T + plotH - (n(v) / nice) * plotH;
    const gw = plotW / trend.length;
    const bw = Math.min(15, Math.max(4, gw * 0.24));

    let grid = '';
    for (let i = 0; i <= 4; i += 1) {
      const value = (nice / 4) * i;
      const yy = y(value);
      if (!(blank && i === 2)) {
        grid += `<line x1="${L}" y1="${yy}" x2="${W - R}" y2="${yy}" stroke="#eef1f7" stroke-width="1"/>`;
      }
      if (!blank) {
        grid += `<text x="${L - 8}" y="${yy + 3.5}" text-anchor="end" font-size="9.5" fill="#949bb0">${compactMoney(value)}</text>`;
      }
    }
    if (blank) {
      grid += `<text x="${L + plotW / 2}" y="${T + plotH / 2 - 4}" text-anchor="middle" font-size="13" fill="#9aa2b6">暂无业务数据</text>`;
      grid += `<text x="${L + plotW / 2}" y="${T + plotH / 2 + 16}" text-anchor="middle" font-size="10" fill="#b3bac9">开单后这里会自动生成销售与采购趋势</text>`;
    }

    const bars = trend
      .map((t, i) => {
        const cx = L + gw * i + gw / 2;
        const hs = Math.max(0, T + plotH - y(t.sales));
        const hp = Math.max(0, T + plotH - y(t.purchases));
        const ys = T + plotH - hs;
        const yp = T + plotH - hp;
        return `
          <g class="chart-bar" data-action="trend-bar" data-label="${esc(t.fullLabel || t.label)}" data-sales="${n(t.sales)}" data-purchases="${n(t.purchases)}">
            <rect x="${cx - bw - 1}" y="${ys}" width="${bw}" height="${hs}" rx="2" fill="#2f5bea"/>
            <rect x="${cx + 1}" y="${yp}" width="${bw}" height="${hp}" rx="2" fill="#aebdf7"/>
            <rect x="${cx - gw / 2}" y="${T}" width="${gw}" height="${plotH}" fill="transparent"/>
          </g>
          <text x="${cx}" y="${H - 9}" text-anchor="middle" font-size="9" fill="#6b748d">${t.showLabel === false ? '' : esc(t.label)}</text>`;
      })
      .join('');

    return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="销售与采购趋势">${grid}${bars}</svg>`;
  }

  /* 柱形图悬浮提示：跟随鼠标指针显示，内容为该时间点的销售 / 采购金额 */
  let chartFloatTip = null;

  function chartTipEl() {
    if (!chartFloatTip || !document.body.contains(chartFloatTip)) {
      chartFloatTip = document.createElement('div');
      chartFloatTip.className = 'chart-float-tip';
      chartFloatTip.id = 'chartFloatTip';
      document.body.appendChild(chartFloatTip);
    }
    return chartFloatTip;
  }

  function hideChartFloatTip() {
    if (chartFloatTip) chartFloatTip.classList.remove('show');
  }

  function showChartFloatTip(bar, event) {
    const tip = chartTipEl();
    const sales = n(bar.dataset.sales);
    const purchases = n(bar.dataset.purchases);
    tip.innerHTML = `<div class="cft-title">${esc(bar.dataset.label || '')}</div>
      <div class="cft-row"><i class="cft-dot sales"></i><span>销售额</span><b>${money(sales)}</b></div>
      <div class="cft-row"><i class="cft-dot purchase"></i><span>采购额</span><b>${money(purchases)}</b></div>`;
    tip.classList.add('show');
    const box = tip.getBoundingClientRect();
    const x = Math.min(event.clientX + 16, window.innerWidth - box.width - 10);
    const y = Math.min(event.clientY + 16, window.innerHeight - box.height - 10);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function todoHTML(t) {
    const isRed = t.kind === 'overdue' || t.kind === 'settle';
    const isInvoice = t.kind === 'invoice';
    const label = t.kind === 'purchase' ? '进货' : t.kind === 'sale' ? '出货' : isInvoice ? '开票' : '应收';
    const action = t.kind === 'purchase' || t.kind === 'sale' ? 'todo-approve' : isInvoice ? 'todo-invoice' : 'todo-settle';
    const actionLabel = t.kind === 'purchase' ? '审核入库' : t.kind === 'sale' ? '审核出库' : isInvoice ? '开票' : '收款结算';
    return `<div class="todo" data-action="todo-open" data-kind="${esc(t.kind)}" data-id="${esc(t.id)}">
      <div class="todo-icon ${isRed ? 'red' : ''}">${icon(isRed ? 'bell' : t.kind === 'purchase' ? 'cart' : isInvoice ? 'receipt' : 'truck')}</div>
      <div class="todo-main"><strong>${esc(t.title)}</strong><span>${esc(t.no)} · ${esc(t.date)} · ${label}</span></div>
      <div class="todo-amount">${money(t.amount)}</div>
      <button class="btn sm ${isRed ? 'danger' : 'subtle'}" data-action="${action}" data-kind="${esc(t.kind)}" data-id="${esc(t.id)}">${actionLabel}</button>
    </div>`;
  }

  function recentRow(r) {
    const kind = r.type === 'purchase' ? 'purchase' : r.type === 'sale' ? 'sale' : '';
    return `<tr class="clickable" data-open-kind="${kind}" data-open-id="${esc(r.id)}">
      <td><span class="doc-no">${esc(r.no)}</span></td>
      <td>${badge(r.typeText, r.type === 'purchase' ? 'violet' : 'info')}</td>
      <td class="strong">${esc(r.partner)}</td>
      <td class="amount">${money(r.amount)}</td>
      <td>${autoBadge(r.statusText)}</td>
      <td class="muted">${esc(r.date)}</td>
    </tr>`;
  }

  /* ------------------------------------------------------------
     进货 / 出货列表
     ------------------------------------------------------------ */
  function invoiceCell(d, kind = 'sale') {
    const tone =
      d.invoiceStatus === 'full' ? 'success' : d.invoiceStatus === 'partial' ? 'info' : d.invoiceStatus === 'untaxed' ? 'neutral' : 'warning';
    const canInvoice = d.status === 'approved' && d.invoiceable !== false && n(d.invoiceOpenAmount) > 0.009;
    const text = d.invoiceStatusText || '未开票';
    const badgeHTML = canInvoice
      ? `<button class="link-btn status-link" data-action="invoice-doc" data-kind="${kind}" data-id="${d.id}" title="点击直接开具发票">${badge(text, tone)}</button>`
      : badge(text, tone);
    return docBadgeCellHTML(badgeHTML, `已开 ${money(d.invoicedAmount || 0)}`);
  }

  /* 表头筛选：点击图标展开下拉菜单，选择即生效，不再弹出独立窗口 */
  /* 多选筛选：空数组代表全部；兼容历史字符串值 */
  const filterArr = (v) => (Array.isArray(v) ? v.map(String) : (v && v !== 'all' ? [String(v)] : []));
  function multiCheckHTML(group, field, options, values, cls = '') {
    const picked = filterArr(values);
    return `<div class="multi-check ${cls}" data-multi-check data-group="${group}" data-field="${field}">
      ${options.map(([v, label]) => `<label><input type="checkbox" data-multi-value value="${esc(v)}" ${picked.includes(String(v)) ? 'checked' : ''}>${esc(label)}</label>`).join('')}
    </div>`;
  }
  function multiLabel(options, values) {
    const picked = filterArr(values);
    if (!picked.length) return '全部';
    return picked.map((v) => {
      const hit = options.find((o) => String(o[0]) === v);
      return hit ? hit[1] : v;
    }).join('、');
  }
  const inFilter = (f, key, value) => {
    const arr = filterArr(f[key]);
    return !arr.length || arr.includes(String(value));
  };

  function colFilterSpec(group, key) {
    const f = state.filters[group] || {};
    const isP = group === 'purchases';
    if (group === 'items' && key === 'cat') {
      const cats = Array.from(new Set(state.data.items.map((i) => i.category).filter(Boolean))).sort();
      return { label: '商品分类', type: 'select', field: 'cat', value: f.cat || 'all', options: [['all', '全部分类'], ...cats.map((c) => [c, c])] };
    }
    if (group === 'items' && key === 'stock') {
      return { label: '库存状态', type: 'select', field: 'stockState', value: f.stockState || 'all', options: [['all', '全部'], ['low', '低于安全库存'], ['out', '零库存'], ['normal', '库存正常'], ['none', '不管理库存']] };
    }
    if (group === 'items' && key === 'value') {
      return { label: '库存金额', type: 'range', inputType: 'number', step: '0.01', fields: ['valueMin', 'valueMax'], values: [f.valueMin || '', f.valueMax || ''], placeholders: ['最低', '最高'] };
    }
    if (key === 'date') return { label: '日期', type: 'range', inputType: 'date', fields: ['from', 'to'], values: [f.from || '', f.to || ''], placeholders: ['开始日期', '结束日期'] };
    if (key === 'amount') return { label: '金额', type: 'range', inputType: 'number', step: '0.01', fields: ['amountMin', 'amountMax'], values: [f.amountMin || '', f.amountMax || ''], placeholders: ['最低', '最高'] };
    if (key === 'pay') {
      return { label: isP ? '付款状态' : '收款状态', type: 'multi', field: 'payStatus', values: f.payStatus || [], options: [['unpaid', `未${isP ? '付' : '收'}款`], ['partial', `部分${isP ? '付款' : '收款'}`], ['paid', '已结清']] };
    }
    if (key === 'invoice') {
      return { label: '开票状态', type: 'multi', field: 'invoiceStatus', values: f.invoiceStatus || [], options: [['none', '未开票'], ['partial', '部分开票'], ['full', '已开票'], ['untaxed', '未税不开票']] };
    }
    return { label: isP ? '入库状态' : '出库状态', type: 'multi', field: 'status', values: f.status || [], options: [['draft', '待审核'], ['approved', isP ? '已入库' : '已出库']] };
  }

  function colFilterControlHTML(group, key) {
    const spec = colFilterSpec(group, key);
    const control = spec.type === 'select'
      ? `<select class="cfm-select" data-cfm-select data-group="${group}" data-field="${spec.field}">${spec.options.map(([v, label]) => `<option value="${esc(v)}" ${String(spec.value) === String(v) ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`
      : spec.type === 'multi'
        ? multiCheckHTML(group, spec.field, spec.options, spec.values, 'cfm-multi')
        : `<div class="cfm-range">${spec.fields.map((field, i) => `<input class="cfm-input" type="${spec.inputType}" ${spec.step ? `min="0" step="${spec.step}"` : ''} data-cfm-input data-group="${group}" data-field="${field}" value="${esc(spec.values[i])}" placeholder="${esc(spec.placeholders[i])}">`).join('<span class="cfm-dash">—</span>')}</div>`;
    return `${control}
      ${spec.type === 'range' ? `<div class="cfm-actions"><button type="button" class="btn sm primary" data-action="apply-col-filter-range" data-group="${group}" data-key="${key}">应用</button></div>` : ''}
      <div class="cfm-tip">${spec.type === 'range' ? '填写范围后点击应用' : spec.type === 'multi' ? '勾选后立即生效，未勾选为全部' : '选择后立即生效'}</div>`;
  }

  function colFilterMenuHTML(group, key) {
    const spec = colFilterSpec(group, key);
    return `<div class="col-filter-menu" data-cfm data-group="${group}" data-key="${key}">
      <div class="cfm-head"><span>${esc(spec.label)}</span><button type="button" data-action="clear-col-filter" data-group="${group}" data-key="${key}">清除</button></div>
      ${colFilterControlHTML(group, key)}
    </div>`;
  }

  function closeColFilterMenu() {
    $$('.col-filter-menu').forEach((m) => m.remove());
    $$('.th-filter[data-open="1"]').forEach((b) => { delete b.dataset.open; });
  }

  function toggleColFilterMenu(el) {
    const wasOpen = el.dataset.open === '1';
    closeColFilterMenu();
    if (wasOpen) return;
    el.dataset.open = '1';
    const holder = document.createElement('div');
    holder.innerHTML = colFilterMenuHTML(el.dataset.group, el.dataset.filterKey);
    const menu = holder.firstElementChild;
    const rect = el.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 244))}px`;
    menu.style.top = `${rect.bottom + 6}px`;
    document.body.appendChild(menu);
  }

  function closeHeadMenu() {
    $$('.head-menu').forEach((m) => m.remove());
  }

  function openHeadMenu(th) {
    closeHeadMenu();
    closeColFilterMenu();
    const table = th.closest('table');
    const view = table && table.dataset.table ? table.dataset.table : '';
    const key = th.dataset.headKey || '';
    const filterKey = th.dataset.headFilter || '';
    const label = String((th.textContent || '').trim() || '此列');
    const idx = Number(th.dataset.tcol || 0);
    const sort = state.sort[view] || {};
    let html = `<div class="cfm-head"><span>${esc(label)}</span><button type="button" data-action="close-head-menu">关闭</button></div>`;
    if (key) {
      html += `<div class="hm-sec"><div class="cfm-label">排序</div>
        <button type="button" class="hm-btn ${sort.key === key && sort.dir > 0 ? 'on' : ''}" data-action="head-sort" data-dir="1">升序 ↑</button>
        <button type="button" class="hm-btn ${sort.key === key && sort.dir < 0 ? 'on' : ''}" data-action="head-sort" data-dir="-1">降序 ↓</button>
        <button type="button" class="hm-btn" data-action="head-sort-clear">清除排序</button></div>`;
    }
    if (filterKey && view) {
      try {
        html += `<div class="hm-sec"><div class="cfm-label">筛选</div>${colFilterControlHTML(view, filterKey)}
          <button type="button" class="hm-link" data-action="clear-col-filter" data-group="${view}" data-key="${esc(filterKey)}">清除筛选</button></div>`;
      } catch (_) {}
    }
    html += `<div class="hm-sec"><div class="cfm-label">列设置</div>
      <button type="button" class="hm-btn" data-action="head-hide">隐藏此列</button>
      <button type="button" class="hm-btn" data-action="head-reset-width">恢复默认宽度</button>
      <button type="button" class="hm-btn" data-action="table-settings" data-view="${esc(view)}">表格设置</button></div>`;
    const menu = document.createElement('div');
    menu.className = 'col-filter-menu head-menu';
    menu.dataset.headView = view;
    menu.dataset.headKey = key;
    menu.dataset.headIdx = String(idx);
    menu.innerHTML = html;
    const rect = th.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 250))}px`;
    menu.style.top = `${rect.bottom + 6}px`;
    document.body.appendChild(menu);
  }

  function clearColFilter(group, key) {
    const f = state.filters[group];
    if (!f) return;
    const spec = colFilterSpec(group, key);
    if (spec.type === 'select') f[spec.field] = 'all';
    else if (spec.type === 'multi') f[spec.field] = [];
    else spec.fields.forEach((field) => { f[field] = ''; });
    closeColFilterMenu();
    render();
  }

  function docFilterHTML(group) {
    const f = state.filters[group];
    return `<div class="doc-filters">
      <label>日期
        <input type="date" class="filter-input" data-doc-filter data-group="${group}" data-key="from" value="${esc(f.from || '')}">
        <span class="muted">至</span>
        <input type="date" class="filter-input" data-doc-filter data-group="${group}" data-key="to" value="${esc(f.to || '')}">
      </label>
      <label>金额
        <input type="number" min="0" step="0.01" class="filter-input amount-filter" data-doc-filter data-group="${group}" data-key="amountMin" value="${esc(f.amountMin || '')}" placeholder="最低">
        <span class="muted">~</span>
        <input type="number" min="0" step="0.01" class="filter-input amount-filter" data-doc-filter data-group="${group}" data-key="amountMax" value="${esc(f.amountMax || '')}" placeholder="最高">
      </label>
      <label>${group === 'sales' ? '收款' : '付款'}
        ${multiCheckHTML(group, 'payStatus', [
          ['unpaid', `未${group === 'sales' ? '收' : '付'}款`],
          ['partial', `部分${group === 'sales' ? '收款' : '付款'}`],
          ['paid', '已结清'],
        ], f.payStatus, 'doc-multi')}
      </label>
      <button class="btn sm ghost" data-action="reset-doc-filters" data-group="${group}">重置筛选</button>
    </div>`;
  }

  function docHeadFilterHTML(group) {
    const f = state.filters[group];
    const isP = group === 'purchases';
    const payOpts = [['unpaid', `未${isP ? '付' : '收'}款`], ['partial', `部分${isP ? '付款' : '收款'}`], ['paid', '已结清']];
    const invOpts = [['none', '未开票'], ['partial', '部分开票'], ['full', '已开票'], ['untaxed', '未税不开票']];
    const stOpts = [['draft', '待审核'], ['approved', isP ? '已入库' : '已出库']];
    const btn = (key, field, opts) => `<button type="button" class="head-filter multi-filter-btn ${filterArr(f[field]).length ? 'on' : ''}" data-action="col-filter" data-group="${group}" data-filter-key="${key}" title="点击多选">${esc(multiLabel(opts, f[field]))}</button>`;
    return `<tr class="head-filter-row">
      <th colspan="6"></th>
      <th>${btn('pay', 'payStatus', payOpts)}</th>
      <th>${btn('invoice', 'invoiceStatus', invOpts)}</th>
      <th>${btn('status', 'status', stOpts)}</th>
      <th></th>
    </tr>`;
  }

  /** 单据全字段检索：单号、往来单位档案、商品名称/型号/SN、备注、收件信息等，
   *  供列表顶部搜索框一次性匹配（matchText 支持原文/拼音/首字母混输）。 */
  function docSearchFields(doc, role) {
    const out = [];
    const push = (v) => { if (v != null && String(v) !== '') out.push(String(v)); };
    // 单据主字段
    ['no', 'date', 'supplierName', 'customerName', 'warehouseName', 'itemSummary',
      'remark', 'statusText', 'payStatusText', 'invoiceStatusText',
      'recipientName', 'recipientPhone', 'recipientAddress',
      'contactName', 'contactPhone', 'contactAddress'].forEach((k) => push(doc[k]));
    // 明细行：名称、规格型号、SN、备注、单位
    (Array.isArray(doc.lines) ? doc.lines : []).forEach((l) => {
      ['name', 'spec', 'unit', 'remark', 'sn', 'snList'].forEach((k) => push(l[k]));
      if (Array.isArray(l.snList)) l.snList.forEach((sn) => push(sn));
    });
    // 关联往来单位档案：名称、编码、联系人、电话、地址、城市、税号、开户行、账号、备注、收件人
    const partnerId = role === 'customer' ? doc.customerId : doc.supplierId;
    const partner = (state.data.partners || []).find((p) => p.id === partnerId);
    if (partner) {
      ['name', 'code', 'contact', 'phone', 'address', 'city', 'taxNo', 'bank', 'bankAccount', 'note']
        .forEach((k) => push(partner[k]));
      (Array.isArray(partner.recipients) ? partner.recipients : []).forEach((r) => {
        ['name', 'phone', 'address', 'tag'].forEach((k) => push(r[k]));
      });
    }
    // 去重，避免长串重复拖慢匹配
    return Array.from(new Set(out));
  }

  /** 返回单据中命中关键词的隐藏字段明细（用于列表行内提示） */
  function docHitDetails(doc, role) {
    const f = state.filters[role === 'customer' ? 'sales' : 'purchases'] || {};
    const q = String(f.q || '').trim();
    if (!q) return [];
    const hits = [];
    const add = (label, v) => {
      const s = String(v == null ? '' : v);
      if (s && matchText([s], q)) hits.push({ label, value: s });
    };
    add('备注', doc.remark);
    add('收件人', doc.recipientName);
    add('收件电话', doc.recipientPhone);
    add('收件地址', doc.recipientAddress);
    (Array.isArray(doc.lines) ? doc.lines : []).forEach((l, i) => {
      const prefix = doc.lines.length > 1 ? `明细${i + 1} ` : '';
      add(prefix + '型号', l.spec);
      add(prefix + 'SN', Array.isArray(l.snList) ? l.snList.join(' ') : l.sn);
      add(prefix + '行备注', l.remark);
    });
    const partnerId = role === 'customer' ? doc.customerId : doc.supplierId;
    const partner = (state.data.partners || []).find((p) => p.id === partnerId);
    if (partner) {
      add('联系人', partner.contact);
      add('电话', partner.phone);
      add('地址', partner.address);
      add('税号', partner.taxNo);
      add('开户行', partner.bank);
      add('账号', partner.bankAccount);
      (Array.isArray(partner.recipients) ? partner.recipients : []).forEach((r) => {
        add('收件人', r.name); add('收件地址', r.address);
      });
    }
    return hits;
  }

  function matchDocFilters(doc, f, q) {
    if (!inFilter(f, 'status', doc.status)) return false;
    if (f.from && doc.date < f.from) return false;
    if (f.to && doc.date > f.to) return false;
    if (f.amountMin !== '' && n(doc.total) < n(f.amountMin)) return false;
    if (f.amountMax !== '' && n(doc.total) > n(f.amountMax)) return false;
    if (filterArr(f.payStatus).length) {
      const paid = n(doc.receivedAmount != null ? doc.receivedAmount : doc.paidAmount);
      const total = n(doc.total);
      const st = paid <= 0 ? 'unpaid' : paid + 0.009 >= total ? 'paid' : 'partial';
      if (!inFilter(f, 'payStatus', st)) return false;
    }
    if (!inFilter(f, 'invoiceStatus', doc.invoiceStatus || 'none')) return false;
    if (q) {
      const role = (doc.customerId || doc.customerName) && !(doc.supplierId || doc.supplierName) ? 'customer' : 'supplier';
      if (!matchText(docSearchFields(doc, role), q)) return false;
    }
    return true;
  }

  function payStatusOf(d, kind) {
    const paid = n(kind === 'purchase' ? d.paidAmount : d.receivedAmount);
    const total = n(d.total);
    if (paid <= 0) return { key: 'unpaid', text: kind === 'purchase' ? '未付款' : '未收款', tone: 'danger' };
    if (paid + 0.009 >= total) return { key: 'paid', text: '已结清', tone: 'success' };
    return { key: 'partial', text: kind === 'purchase' ? '部分付款' : '部分收款', tone: 'warning' };
  }

  // v1.8.11 付款/收款状态可点击直达操作界面
  function payBadgeHTML(d, kind) {
    const st = payStatusOf(d, kind);
    const canPay = d.status === 'approved' && n(d.outstanding) > 0.009;
    if (!canPay) return badge(st.text, st.tone);
    return `<button class="link-btn status-link" data-action="doc-fund" data-kind="${kind}" data-id="${d.id}" title="点击直接${kind === 'purchase' ? '付款' : '收款'}">${badge(st.text, st.tone)}</button>`;
  }

  function filteredPurchases() {
    const f = state.filters.purchases;
    const q = f.q.toLowerCase();
    return state.data.purchases
      .filter((p) => matchDocFilters(p, f, q))
      .filter((p) => !f.partner || p.supplierId === f.partner)
      .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  }

  function partnerFilterSelectHTML(group, role, placeholder = '') {
    const f = state.filters[group];
    const chosen = (state.data.partners || []).find((p) => p.id === f.partner);
    const roleText = role === 'customer' ? '客户' : '供应商';
    return `<div class="partner-filter" data-partner-filter="${group}">
      <button type="button" class="partner-filter-btn" data-action="partner-filter-toggle" data-group="${group}" title="搜索${roleText}">
        <span class="partner-filter-label">${icon('search')}${chosen ? esc(chosen.name) : '搜索'}</span>${icon('arrow-down')}
      </button>
      <div class="partner-filter-menu" hidden>
        <div class="partner-filter-search">${icon('search')}<input type="search" data-partner-search data-group="${group}" value="" placeholder="${esc(placeholder || `搜索${roleText}名称`)}" autocomplete="off"></div>
        <div class="partner-filter-options">${partnerFilterOptionsHTML(group, role, '')}</div>
      </div>
    </div>`;
  }

  function closePartnerFilterMenus(except) {
    $$('.partner-filter-menu:not([hidden])').forEach((m) => {
      if (!except || m.parentElement !== except) m.hidden = true;
    });
  }

  function partnerFilterOptionsHTML(group, role, keyword = '') {
    const f = state.filters[group];
    const all = (state.data.partners || []).filter((p) =>
      (Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type]).includes(role));
    const q = String(keyword || '').trim().toLowerCase();
    const roleText = role === 'customer' ? '客户' : '供应商';
    const allLabel = `全部${roleText}`;
    const clearBtn = `<button type="button" class="partner-filter-opt${f.partner ? '' : ' on'}" data-action="partner-filter-pick" data-group="${group}" data-id="">${allLabel}</button>`;
    // 未输入关键词时不铺开全部名单，只给清除项（已选时）或一句提示
    if (!q) {
      return f.partner ? clearBtn
        : `<div class="partner-filter-empty">输入名称搜索${roleText}</div>`;
    }
    const list = all.filter((p) => matchText([p.name, p.code, p.contact, p.phone, p.city, p.address], q));
    return clearBtn + (list.length
      ? list.map((p) => `<button type="button" class="partner-filter-opt${f.partner === p.id ? ' on' : ''}" data-action="partner-filter-pick" data-group="${group}" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join('')
      : `<div class="partner-filter-empty">没有匹配的${roleText}</div>`);
  }

  function bulkKey(kind, id) { return kind + ':' + id; }
  function bulkIdsFor(kind) {
    return [...state.bulk].filter((k) => k.indexOf(kind + ':') === 0).map((k) => k.slice(kind.length + 1));
  }

  // v1.8.14 统一批量配置：list=数据集合, partner=公司字段, label=单据称呼, ops=可用操作
  const BULK_CONFIG = {
    purchase: { list: () => state.data.purchases, partner: 'supplierId', partnerName: 'supplierName', label: '进货单', ops: ['audit', 'invoice', 'pay', 'delete'] },
    sale:      { list: () => state.data.sales,      partner: 'customerId', partnerName: 'customerName', label: '出货单', ops: ['audit', 'invoice', 'receipt', 'delete'] },
    order:     { list: () => state.data.orders || [], partner: 'customerId', partnerName: 'customerName', label: '订货单', ops: ['delete'] },
    receipt:   { list: () => state.data.receipts,  partner: 'partnerId', partnerName: 'partnerName', label: '收款单', ops: ['delete'] },
    payment:   { list: () => state.data.payments,  partner: 'partnerId', partnerName: 'partnerName', label: '付款单', ops: ['delete'] },
    invoice:   { list: () => state.data.invoices,  partner: 'partnerId', partnerName: 'partnerName', label: '发票', ops: ['delete'] },
    settlement:{ list: () => state.data.serviceSettlements || [], partner: 'partnerId', partnerName: 'partnerName', label: '结算', ops: ['delete'] },
  };
  const BULK_OP_LABEL = { audit: '批量审核', invoice: '批量开票', pay: '批量付款', receipt: '批量收款', delete: '批量删除' };
  function bulkDocs(kind) {
    const cfg = BULK_CONFIG[kind];
    if (!cfg) return [];
    const ids = new Set(bulkIdsFor(kind));
    return cfg.list().filter((d) => ids.has(d.id));
  }
  function bulkListIds(kind) {
    if (kind === 'sale') return filteredSales().map((d) => d.id);
    if (kind === 'purchase') return filteredPurchases().map((d) => d.id);
    if (kind === 'invoice' && state.filters.invoices.view === 'docs') return [];
    const cfg = BULK_CONFIG[kind];
    return cfg ? cfg.list().map((d) => d.id) : [];
  }
  // 表头全选框的选中状态：列表有数据且每行都被勾选时才为 checked。
  // 这样点全选后重绘，表头框保持勾选，再点即可取消全选。
  function bulkAllChecked(kind) {
    const ids = bulkListIds(kind);
    return ids.length > 0 && ids.every((id) => state.bulk.has(bulkKey(kind, id)));
  }

  // 判断当前 selection 属于哪个 kind（批量条只展示一个 kind，取首个即可）
  function activeBulkKind() {
    for (const kind of Object.keys(BULK_CONFIG)) {
      if (bulkIdsFor(kind).length) return kind;
    }
    return '';
  }

  // 统一的批量操作入口；各操作复用现有单条 API，逐条执行并汇总结果
  async function runBulkOp(op) {
    const kind = activeBulkKind();
    const cfg = BULK_CONFIG[kind];
    const docs = bulkDocs(kind);
    if (!cfg || !docs.length) { toast('请先勾选单据', 'error'); return; }

    // 收付款仍走已有的核销表单（支持一次登记、自动核销多张单据）
    if (op === 'receipt' || op === 'pay') {
      let pid = docs[0] && docs[0][cfg.partner];
      if (!pid) {
        const firstName = docs[0] && docs[0][cfg.partnerName];
        pid = ((state.data.partners || []).find((p) => p.name === firstName) || {}).id || '';
      }
      if (docs.some((d) => (d[cfg.partner] || (state.data.partners || []).find((p) => p.name === d[cfg.partnerName])?.id) !== pid)) {
        toast(`只能对同一${cfg.label === '出货单' ? '客户' : '供应商'}批量操作`, 'error'); return;
      }
      openReceiptForm(op === 'receipt' ? 'receipt' : 'payment', { partnerId: pid, billIds: docs.map((d) => d.id) });
      return;
    }

    // 跨公司校验：开票要求同一往来单位；审核/删除可跨公司
    const pid = docs[0] && docs[0][cfg.partner];
    if (op === 'invoice' && docs.some((d) => d[cfg.partner] !== pid)) {
      toast('批量开票只能对同一往来单位的单据操作', 'error'); return;
    }

    if (op === 'delete') {
      const ok = await confirmDialog({
        title: '批量删除',
        message: `确定删除选中的 ${docs.length} ${cfg.label}吗？存在下游单据的会被跳过，删除后不可恢复。`,
        confirmText: `删除 ${docs.length} 项`, danger: true,
      });
      if (!ok) return;
      const delApi = {
        purchase: (id) => `/api/purchases/${id}`, sale: (id) => `/api/sales/${id}`,
        order: (id) => `/api/orders/${id}`, receipt: (id) => `/api/receipts/${id}`,
        payment: (id) => `/api/payments/${id}`, invoice: (id) => `/api/invoices/${id}`,
        settlement: (id) => `/api/service-settlements/${id}`,
      }[kind];
      let done = 0; const skipped = [];
      for (const d of docs) {
        try { await api(delApi(d.id), { method: 'DELETE' }); done++; }
        catch (e) { skipped.push(`${d.no || d.month || d.id}${e && e.error ? '（' + e.error + '）' : ''}`); }
      }
      state.bulk = new Set();
      await refreshData();
      toast(`已删除 ${done} ${cfg.label}${skipped.length ? `，${skipped.length} 项被跳过：${skipped.slice(0, 3).join('、')}` : ''}`, skipped.length && !done ? 'error' : 'success');
      return;
    }

    if (op === 'audit') {
      if (kind !== 'purchase' && kind !== 'sale') { toast('该类单据无需审核', 'error'); return; }
      const targets = docs.filter((d) => d.status === 'draft' || d.status === 'unapproved');
      const ignored = docs.length - targets.length;
      let done = 0; const failed = [];
      for (const d of targets) {
        try { await api(`/api/${kind === 'purchase' ? 'purchases' : 'sales'}/${d.id}/approve`, { method: 'POST', body: {} }); done++; }
        catch (e) { failed.push(`${d.no}${e && e.error ? '（' + e.error + '）' : ''}`); }
      }
      state.bulk = new Set();
      await refreshData();
      toast(`已审核 ${done} 张${ignored ? `，${ignored} 张非草稿已跳过` : ''}${failed.length ? `，失败 ${failed.length}：${failed.slice(0, 2).join('、')}` : ''}`, failed.length && !done ? 'error' : 'success');
      return;
    }

    if (op === 'invoice') {
      if (kind !== 'purchase' && kind !== 'sale') { toast('该类单据不支持开票', 'error'); return; }
      const isSale = kind === 'sale';
      const targets = docs.filter((d) => d.status === 'approved' && n(d.invoiceOpenAmount) > 0.009);
      if (!targets.length) { toast('所选单据没有可开票的余额', 'error'); return; }
      const ok = await confirmDialog({
        title: '批量开票',
        message: `将为 ${targets.length} 张${isSale ? '出货单' : '进货单'}按各自未开票金额开具${isSale ? '销项' : '进项'}发票（税率取单据税率）。确认继续吗？`,
        confirmText: '确认开票',
      });
      if (!ok) return;
      let done = 0; const failed = [];
      for (const d of targets) {
        try {
          await api('/api/invoices', { method: 'POST', body: {
            type: isSale ? 'sales' : 'purchase',
            partnerId: isSale ? d.customerId : d.supplierId,
            date: state.data.metrics.today || localISO(),
            billIds: [d.id],
            amount: n(d.invoiceOpenAmount),
            taxRate: d.taxRate != null ? d.taxRate : 13,
            taxMode: 'rate',
            remark: '批量开票',
          } });
          done++;
        } catch (e) { failed.push(`${d.no}${e && e.error ? '（' + e.error + '）' : ''}`); }
      }
      state.bulk = new Set();
      await refreshData();
      toast(`已开具 ${done} 张发票${failed.length ? `，失败 ${failed.length}：${failed.slice(0, 2).join('、')}` : ''}`, failed.length && !done ? 'error' : 'success');
      return;
    }
  }
  function bulkBarHTML(kind) {
    const cfg = BULK_CONFIG[kind];
    const docs = bulkDocs(kind);
    if (!docs.length) return '';
    const pid = docs[0] && docs[0][cfg.partner];
    const pname = docs[0] && docs[0][cfg.partnerName];
    const mixed = docs.some((d) => d[cfg.partner] !== pid);
    // 仅「审核 / 删除」允许跨公司；收付款、开票要求同一往来单位
    const sameCompany = !mixed;
    let buttons = '';
    if (sameCompany) {
      for (const op of cfg.ops) {
        if (!BULK_OP_LABEL[op]) continue;
        const cls = op === 'delete' ? 'danger' : (op === 'audit' || op === 'invoice' || op === 'receipt' || op === 'pay' ? 'primary' : '');
        buttons += `<button class="btn sm ${cls}" data-action="bulk-op" data-op="${op}">${icon(op === 'delete' ? 'trash' : 'check')} ${BULK_OP_LABEL[op]}</button>`;
      }
    } else {
      const cross = cfg.ops.filter((o) => o === 'audit' || o === 'delete');
      for (const op of cross) {
        const cls = op === 'delete' ? 'danger' : 'primary';
        buttons += `<button class="btn sm ${cls}" data-action="bulk-op" data-op="${op}">${icon(op === 'delete' ? 'trash' : 'check')} ${BULK_OP_LABEL[op]}</button>`;
      }
    }
    return `<div class="bulk-bar">
      <span class="bulk-count">已选 <b>${docs.length}</b> ${cfg.label}</span>
      <span class="muted tiny">${sameCompany ? `同一${pname || '往来单位'} · 可直接批量操作` : '已跨多家单位 · 仅可批量审核 / 删除'}</span>
      <div class="spacer"></div>
      ${buttons}
      <button class="btn sm ghost" data-action="bulk-clear">取消选择</button>
    </div>`;
  }

  function purchasesHTML() {
    const d = state.data;
    const m = d.metrics;
    const list = sortList(filteredPurchases(), 'purchases', { no: (d) => d.no, partner: (d) => d.supplierName, amount: (d) => n(d.total), paid: (d) => n(d.paidAmount), date: (d) => d.date });
    const pg = paginate(list, 'purchases');
    const drafts = d.purchases.filter((p) => p.status === 'draft').length;
    return `
      ${pageHead(
        '进货单',
        '采购订货、入库审核与应付账款，一条链路完成',
        `<button class="btn primary" data-action="new-doc" data-kind="purchase">${icon('plus')} 新建进货单</button>`
      )}
      ${statStrip([
        ['本月采购额', money(m.monthPurchase), ''],
        ['本月入库', String(state.data.purchases.filter((p) => p.status === 'approved' && String(p.date).slice(0, 7) === String(d.metrics.today || '').slice(0, 7)).length), ' 单'],
        ['应付账款', money(m.payable), '', ['filter', { group: 'purchases', key: 'payStatus', value: 'unpaid' }]],
        ['待审核单据', String(drafts), ' 张', ['filter', { group: 'purchases', key: 'status', value: 'draft' }]],
      ])}
      <section class="card">
        <div class="toolbar">
          ${seg('purchases', 'status', [['all', '全部'], ['draft', '待审核'], ['approved', '已入库']], state.filters.purchases.status)}
          ${searchBox('purchases', '搜索单号、供应商、商品名称、型号、地址等')}
        </div>
        ${bulkBarHTML('purchase')}
        <div class="table-wrap">
          <table class="data doc-list-table tbl-config-table" data-table="purchases">
            <colgroup><col style="width:3.4%"><col style="width:11%"><col style="width:8.5%"><col style="width:13%"><col style="width:19%"><col style="width:9%"><col style="width:10%"><col style="width:9%"><col style="width:7%"><col style="width:10.1%"></colgroup>
            <thead><tr><th class="col-check"><input type="checkbox" data-bulk-all data-kind="purchase" ${bulkAllChecked('purchase') ? 'checked' : ''}></th>${sortHeader('purchases', 'no', '单据编号')}${sortHeader('purchases', 'date', '日期', '', 'date')}${sortHeader('purchases', 'partner', '供应商')}<th>商品明细</th>${sortHeader('purchases', 'amount', '价税合计', 'center', 'amount')}<th class="center" data-head-filter="pay"><span class="th-line">付款状态</span></th><th data-head-filter="invoice"><span class="th-line">开票</span></th><th data-head-filter="status"><span class="th-line">状态</span></th><th class="right">操作</th></tr></thead>
            <tbody>${pg.rows.map(purchaseRow).join('') || emptyTable(10, state.data.purchases.length ? '没有符合条件的进货单' : '还没有进货单，点击右上角「新建进货单」开始')}</tbody>
            <tfoot><tr class="table-total">
              <td colspan="5">筛选合计 <span class="muted">(${list.length} 张 · 全部页)</span></td>
              <td class="amount">${money(list.reduce((s, x) => s + n(x.total), 0))}</td>
              <td class="doc-pay-cell">${money(list.reduce((s, x) => s + n(x.paidAmount), 0))}</td>
              <td colspan="2">未付 ${money(list.reduce((s, x) => s + n(x.outstanding), 0))}</td>
              <td></td>
            </tr></tfoot>
          </table>
        </div>
        ${pagerHTML('purchases', pg)}
      </section>`;
  }

  function docKey(kind, id) {
    return `${kind}:${id}`;
  }

  /* ---------------- v2.3.16 表格列与操作按钮自定义 ---------------- */
  const TABLE_CFG_KEY = 'dingwo.tableConfig.v1';
  const TABLE_ACTION_POOL = {
    purchases: [
      ['view-doc', '详情'], ['doc-fund', '直接付款'], ['convert-purchase', '下推出库单'],
      ['edit-doc', '修改'], ['edit-pricing', '调价'], ['approve-doc', '审核'],
      ['unapprove-doc', '反审核'], ['trace-doc', '上下游'], ['delete-doc', '删除'],
    ],
    sales: [
      ['view-doc', '详情'], ['doc-fund', '直接收款'], ['generate-contract', '生成合同'],
      ['generate-quote', '生成报价单'], ['print-delivery-note-doc', '打印出库单'],
      ['edit-doc', '修改'], ['edit-pricing', '调价'], ['approve-doc', '审核'],
      ['unapprove-doc', '反审核'], ['trace-doc', '上下游'], ['delete-doc', '删除'],
    ],
    orders: [
      ['view-order', '详情'], ['convert-order', '生成出库单'], ['edit-pricing', '调价'],
      ['trace-doc', '上下游'], ['delete-order', '删除'],
    ],
    receipts: [['view-receipt', '详情'], ['trace-doc', '上下游'], ['delete-fund-doc', '删除']],
    payments: [['view-receipt', '详情'], ['trace-doc', '上下游'], ['delete-fund-doc', '删除']],
    invoices: [
      ['view-invoice', '详情'], ['trace-doc', '上下游'], ['edit-invoice', '修改'], ['delete-invoice', '删除'],
    ],
    invoiceDocs: [
      ['view-doc', '查看单据'], ['invoice-doc', '开发票'], ['merge-invoice', '合并开票'],
    ],
    items: [['adjust-stock', '调整库存'], ['edit-item', '编辑']],
    partners: [['edit-partner', '编辑'], ['delete-partner', '删除']],
  };

  function loadTableConfig() {
    try { return JSON.parse(localStorage.getItem(TABLE_CFG_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function saveTableConfig(all) {
    try { localStorage.setItem(TABLE_CFG_KEY, JSON.stringify(all)); } catch (_) {}
  }
  function viewTableConfig(view) {
    const all = loadTableConfig();
    const c = all[view] || {};
    return {
      order: Array.isArray(c.order) ? c.order.slice() : [],
      widths: c.widths && typeof c.widths === 'object' ? { ...c.widths } : {},
      hidden: Array.isArray(c.hidden) ? c.hidden.slice() : [],
      actions: c.actions && typeof c.actions === 'object' ? { ...c.actions } : {},
    };
  }
  function writeViewTableConfig(view, cfg) {
    const all = loadTableConfig();
    all[view] = cfg;
    saveTableConfig(all);
  }
  function defaultActionConfig(view) {
    const out = {};
    const ALWAYS = {
      purchases: ['view-doc', 'doc-fund'],
      sales: ['view-doc', 'doc-fund'],
      orders: ['view-order', 'convert-order'],
      receipts: ['view-receipt', 'trace-doc'],
      payments: ['view-receipt', 'trace-doc'],
      invoices: ['view-invoice', 'trace-doc'],
      invoiceDocs: ['view-doc', 'invoice-doc'],
      items: ['adjust-stock', 'edit-item'],
      partners: ['edit-partner', 'delete-partner'],
    };
    const always = ALWAYS[view] || [];
    (TABLE_ACTION_POOL[view] || []).forEach(([key]) => {
      out[key] = always.includes(key) ? 'show' : 'more';
    });
    return out;
  }

  /** 取表格的列信息（按当前 DOM 顺序） */
  function tableColumns(table) {
    const head = table && table.querySelector('thead tr:first-child');
    if (!head) return [];
    return $$('th', head).map((th, i) => ({
      i,
      key: th.dataset.col || (th.dataset.tcol != null ? `col_${th.dataset.tcol}` : `col_${i}`),
      label: String((th.textContent || '').replace(/[↕↑↓]/g, '').replace(/[‹›⋮⋮]/g, '').trim() || `第${i + 1}列`),
      fixed: th.classList.contains('col-check'),
    }));
  }

  /** 列宽统一归一到 40~600 的整数；空值/非法值返回空串（=自动宽度） */
  function normalizeColWidth(v) {
    if (v === '' || v == null) return '';
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '';
    return String(Math.min(600, Math.max(40, Math.round(n))));
  }

  /** 保存的列顺序：忽略失效/重复项，新增列统一追加到最后 */
  function normalizeTableOrder(saved, cols) {
    const n = cols.length;
    const valid = new Set(cols.map((c) => c.i));
    const seen = new Set();
    const out = (Array.isArray(saved) ? saved : []).map(Number)
      .filter((x) => valid.has(x))
      .filter((x) => { if (seen.has(x)) return false; seen.add(x); return true; });
    cols.forEach((c) => { if (!seen.has(c.i)) out.push(c.i); });
    return out.slice(0, n);
  }

  /** 总宽超出可视区域时，只收窄原本设得较宽的列（>120px，下限 60px），不动窄列 */
  function autoFitColWidths(widths, cols, available) {
    const out = { ...widths };
    const keys = Object.keys(out);
    if (!keys.length || !available || !Number.isFinite(available) || available <= 0) return out;
    const AUTO_W = 110; // 未固定列的估算宽度
    const CHECK_W = 44; // 勾选列
    const base = cols.reduce((sum, c) => sum + (out[c.key] ? 0 : AUTO_W), CHECK_W);
    let over = base + keys.reduce((sum, k) => sum + out[k], 0) - available;
    for (let pass = 0; pass < 12 && over > 0; pass += 1) {
      const wide = cols.filter((c) => out[c.key] > 120).sort((a, b) => out[b.key] - out[a.key]);
      const reducible = wide.reduce((sum, c) => sum + (out[c.key] - 60), 0);
      if (!wide.length || reducible <= 0) break;
      const cut = Math.min(over, reducible);
      wide.forEach((c) => {
        const room = out[c.key] - 60;
        if (room <= 0) return;
        out[c.key] = Math.max(60, Math.round(out[c.key] - cut * (room / reducible)));
      });
      over = base + Object.keys(out).reduce((sum, k) => sum + out[k], 0) - available;
    }
    return out;
  }

  /** 把保存的列顺序 / 宽度 / 显隐应用到表格（每次 render 后调用） */
  function applyTableConfigs() {
    $$('#app table.tbl-config-table[data-table]').forEach((table) => {
      const view = table.dataset.table;
      const cfg = viewTableConfig(view);
      const cols = tableColumns(table);
      if (!cols.length) return;
      const n = cols.length;
      let fullOrder = normalizeTableOrder(cfg.order, cols);
      // 固定列（勾选框）必须留在原始位置；去重补齐，容忍旧版本保存的异常顺序
      const seen = new Set();
      fullOrder = fullOrder.filter((x) => { const k = Number(x); if (seen.has(k)) return false; seen.add(k); return true; });
      cols.forEach((c, i) => {
        if (c.fixed) fullOrder[i] = c.i;
      });
      cols.forEach((c) => { if (!fullOrder.includes(c.i)) fullOrder.push(c.i); });
      fullOrder = fullOrder.slice(0, n);
      const headRows = $$('thead tr', table);
      const bodyRows = $$('tbody tr', table);
      const footRows = $$('tfoot tr', table);

      // 给每行的单元格打上原始列序号，便于重排
      const tagRow = (tr) => {
        const cells = Array.from(tr.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
        cells.forEach((c, i) => { if (c.dataset.tcol == null) c.dataset.tcol = String(i); });
        return cells;
      };
      [...headRows, ...bodyRows, ...footRows].forEach(tagRow);

      // 重排：按保存的顺序 appendChild（colspan 行保持原样）
      [...headRows, ...bodyRows, ...footRows].forEach((tr) => {
        const cells = Array.from(tr.children).filter((c) => c.dataset.tcol != null);
        if (cells.length !== n) return;
        fullOrder.forEach((origIdx) => {
          const cell = cells.find((c) => Number(c.dataset.tcol) === Number(origIdx));
          if (cell) tr.appendChild(cell);
        });
      });

      // 显隐
      [...headRows, ...bodyRows, ...footRows].forEach((tr) => {
        Array.from(tr.children).forEach((c) => {
          if (c.dataset.tcol == null) return;
          const hidden = cfg.hidden.map(Number).includes(Number(c.dataset.tcol));
          c.classList.toggle('tbl-hidden', hidden);
        });
      });

      // 宽度：colgroup 按显示顺序重排 + 写入自定义宽度（无自定义时保留模板原始百分比，不能清空）
      let cg = table.querySelector('colgroup');
      if (!cg) {
        cg = document.createElement('colgroup');
        for (let i = 0; i < n; i += 1) cg.appendChild(document.createElement('col'));
        table.insertBefore(cg, table.firstChild);
      }
      while (cg.children.length < n) cg.appendChild(document.createElement('col'));
      const cgCols = Array.from(cg.children).slice(0, n);
      const origWidths = cgCols.map((c) => c.style.width || '');
      const cgByOrig = {};
      cgCols.forEach((c, i) => { cgByOrig[i] = c; });
      fullOrder.forEach((origIdx, pos) => {
        const col = cgByOrig[origIdx];
        if (!col) return;
        const key = cols[origIdx] ? cols[origIdx].key : `col_${origIdx}`;
        const w = normalizeColWidth(cfg.widths[key]);
        const custom = w ? `${w}px` : '';
        col.style.width = custom || origWidths[origIdx] || '';
        cg.appendChild(col);
      });

      // 表头：勾选列不参与编辑；其它列单击出菜单、按住即可拖动换列、右缘竖线拉宽
      $$('thead tr:first-child th', table).forEach((th) => {
        if (th.classList.contains('col-check')) return;
        if (!th.dataset.action) th.dataset.action = 'head-menu';
        if (!th.dataset.headView) th.dataset.headView = view;
        if (th.querySelector('.tbl-col-resize')) return;
        th.insertAdjacentHTML('beforeend', '<span class="tbl-col-resize" title="拖动此竖线调整列宽"></span>');
      });
    });
  }

  /** 操作列按配置拆分常显 / 更多 */
  function applyActionConfigs() {
    $$('#app table.tbl-config-table[data-table]').forEach((table) => {
      const view = table.dataset.table;
      const pool = TABLE_ACTION_POOL[view] || [];
      if (!pool.length) return;
      const cfg = viewTableConfig(view).actions;
      const effective = { ...defaultActionConfig(view), ...cfg };
      // 普通操作列：先补成 row-actions 结构，让所有列表都能配置
      $$('tbody td > .actions:not(.row-actions)', table).forEach((plain) => {
        const btns = Array.from(plain.children).filter((el) => el.classList && el.classList.contains('btn'));
        if (!btns.length) return;
        const html = btns.map((b) => {
          const act = b.dataset.act || '';
          return act ? String(b.outerHTML).replace(/^<button/, `<button data-act="${act}"`) : b.outerHTML;
        }).join('');
        plain.classList.add('row-actions');
        plain.innerHTML = `<span class="actions-primary"></span><div class="row-more-wrap"><button type="button" class="btn sm ghost row-more-btn" data-action="row-more" title="更多操作">更多 <span>▾</span></button><div class="row-more-menu" hidden>${html}</div></div>`;
      });
      $$('tbody .row-actions', table).forEach((wrap) => {
        const primary = wrap.querySelector(':scope > .actions-primary');
        const moreBox = wrap.querySelector(':scope .row-more-menu');
        if (!primary || !moreBox) return;
        // 收集所有按钮
        const buttons = [
          ...Array.from(primary.children).filter((el) => el.classList && el.classList.contains('btn')),
          ...Array.from(moreBox.children).filter((el) => el.classList && el.classList.contains('btn')),
        ];
        const moved = [];
        buttons.forEach((btn) => {
          const key = btn.dataset.act || btn.dataset.action || '';
          if (!key) { moved.push(btn); return; }
          const place = effective[key] || 'more';
          if (place === 'hide') { btn.remove(); return; }
          moved.push({ btn, place });
        });
        primary.innerHTML = '';
        moreBox.innerHTML = '';
        let shown = 0;
        moved.forEach((item) => {
          if (item instanceof HTMLElement) { primary.appendChild(item); shown += 1; return; }
          if (item.place === 'show') { primary.appendChild(item.btn); shown += 1; }
          else moreBox.appendChild(item.btn);
        });
        const moreWrap = wrap.querySelector('.row-more-wrap');
        if (moreWrap) moreWrap.style.display = moreBox.children.length ? '' : 'none';
        if (!shown && primary.children.length) {
          // 至少保留一个主按钮，避免整列空白
          const first = moreBox.querySelector('.btn');
          if (first && primary.children.length === 0) primary.appendChild(first);
        }
      });
    });
  }

  /** 打开「表格设置」弹窗 */
  function openTableSettings(view) {
    const table = $(`#app table.tbl-config-table[data-table="${view}"]`);
    if (!table) return toast('当前页面没有可设置的表格', 'error');
    const cfg = viewTableConfig(view);
    const allCols = tableColumns(table);
    const n = allCols.length;
    const editableSet = new Set(allCols.filter((c) => !c.fixed).map((c) => c.i));
    const cols = allCols;
    const order = normalizeTableOrder(cfg.order, cols);
    const shownOrder = order.filter((idx) => editableSet.has(Number(idx)));
    const rows = shownOrder.map((idx) => {
      const c = cols[idx];
      if (!c || c.fixed) return '';
      const hidden = cfg.hidden.map(Number).includes(Number(idx));
      return `<div class="table-settings-row" data-idx="${idx}" draggable="true">
        <span class="table-settings-grip" title="拖动排序">⋮⋮</span>
        <label><input type="checkbox" name="col" value="${idx}" ${hidden ? '' : 'checked'}></label>
        <span class="table-settings-name" title="${esc(c.label)}">${esc(c.label)}</span>
        <input type="number" name="width" min="40" max="600" step="1" inputmode="numeric" placeholder="自动" value="${normalizeColWidth(cfg.widths[c.key])}">
        <button type="button" class="btn sm ghost" data-action="table-col-toggle" data-idx="${idx}" title="显示/隐藏">${hidden ? '隐藏' : '显示'}</button>
      </div>`;
    }).join('');
    const pool = TABLE_ACTION_POOL[view] || [];
    const effective = { ...defaultActionConfig(view), ...cfg.actions };
    const actions = pool.length
      ? `<div class="staff-section-title">操作列按钮 <small>勾选=直接显示，不勾=收进「更多」</small></div>
         <div class="table-settings-actions">${pool.map(([key, label]) =>
           `<label class="${effective[key] === 'show' ? 'on' : ''}"><input type="checkbox" name="act" value="${esc(key)}" ${effective[key] === 'show' ? 'checked' : ''}> ${esc(label)}</label>`
         ).join('')}</div>`
      : '';
    openFormModal({
      title: '表格设置',
      subtitle: '拖动行调整列顺序，列宽会自动取整；设置会自动记住',
      size: 'lg',
      formAttrs: 'id="tableConfigForm" novalidate',
      body: `<div class="tbl-hint">勾选框控制该列是否显示；列宽留空=自动，输入数字会自动取整，总宽超出页面时较宽的列会自动收窄。按住表头可拖动换列，拖动列间竖线可改宽度；新增列会排在最后。左侧勾选列只用于选择单据，不参与排序/隐藏/改宽；「操作」列建议保持显示。</div>
        <div class="table-settings-grid" id="tableSettingsRows">${rows}</div>
        ${actions}`,
      footer: `<button type="button" class="btn" data-action="table-config-reset" data-view="${view}">恢复默认</button>
        <button class="btn" data-action="close-modal">取消</button>
        <button class="btn primary" type="submit">${icon('check')} 保存设置</button>`,
    });
    const form = $('#tableConfigForm');
    if (!form) return;
    form.addEventListener('change', (e) => {
      if (e.target && e.target.name === 'width') e.target.value = normalizeColWidth(e.target.value);
    });
    // 拖动排序
    let dragIdx = null;
    const rowBox = $('#tableSettingsRows', form);
    if (rowBox) {
      rowBox.addEventListener('dragstart', (e) => {
        const row = e.target.closest('.table-settings-row');
        if (!row) return;
        dragIdx = Number(row.dataset.idx);
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', String(dragIdx)); } catch (_) {}
      });
      rowBox.addEventListener('dragover', (e) => {
        const row = e.target.closest('.table-settings-row');
        if (!row || dragIdx == null) return;
        e.preventDefault();
        $$('.table-settings-row', rowBox).forEach((r) => r.classList.remove('drag-over'));
        row.classList.add('drag-over');
      });
      rowBox.addEventListener('drop', (e) => {
        const row = e.target.closest('.table-settings-row');
        if (!row || dragIdx == null) return;
        e.preventDefault();
        const target = Number(row.dataset.idx);
        const seq = $$('.table-settings-row', rowBox).map((r) => Number(r.dataset.idx));
        const from = seq.indexOf(dragIdx);
        const to = seq.indexOf(target);
        if (from >= 0 && to >= 0 && from !== to) {
          seq.splice(to, 0, seq.splice(from, 1)[0]);
          seq.forEach((idx) => {
            const r = $$('.table-settings-row', rowBox).find((x) => Number(x.dataset.idx) === idx);
            if (r) rowBox.appendChild(r);
          });
        }
        $$('.table-settings-row', rowBox).forEach((r) => r.classList.remove('drag-over'));
        dragIdx = null;
      });
      rowBox.addEventListener('dragend', () => {
        dragIdx = null;
        $$('.table-settings-row', rowBox).forEach((r) => r.classList.remove('drag-over'));
      });
    }
    form.querySelectorAll('input[name="act"]').forEach((box) => {
      box.onchange = () => box.closest('label').classList.toggle('on', box.checked);
    });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const newShown = $$('.table-settings-row', form).map((r) => Number(r.dataset.idx));
      const newOrder = [];
      let si = 0;
      for (let i = 0; i < n; i += 1) newOrder.push(editableSet.has(i) ? newShown[si++] : i);
      const newWidths = {};
      const newHidden = [];
      $$('.table-settings-row', form).forEach((r) => {
        const idx = Number(r.dataset.idx);
        const col = cols[idx];
        const shown = (r.querySelector('input[name="col"]') || {}).checked;
        if (!shown) newHidden.push(idx);
        const w = normalizeColWidth((r.querySelector('input[name="width"]') || {}).value);
        if (col && w) newWidths[col.key] = Number(w);
      });
      const card = table.closest('.card');
      const available = (card && card.clientWidth ? card.clientWidth : table.parentElement.clientWidth) - 28;
      const fitted = autoFitColWidths(newWidths, cols, available);
      const adjusted = Object.keys(fitted).some((k) => fitted[k] !== newWidths[k]);
      const newActions = {};
      form.querySelectorAll('input[name="act"]').forEach((box) => {
        newActions[box.value] = box.checked ? 'show' : 'more';
      });
      writeViewTableConfig(view, { order: newOrder, widths: fitted, hidden: newHidden, actions: newActions });
      closeModal();
      toast(adjusted ? '表格设置已保存，列宽已自动调整' : '表格设置已保存');
      render();
    };
  }

  /** 表格标题栏注入「表格设置」按钮 */
  function injectTableConfigButtons() {
    $$('#app table.tbl-config-table[data-table]').forEach((table) => {
      const view = table.dataset.table;
      const card = table.closest('.card');
      if (!card) return;
      let toolbar = card.querySelector('.toolbar');
      if (!toolbar) {
        toolbar = document.createElement('div');
        toolbar.className = 'toolbar toolbar-pager-only';
        card.insertBefore(toolbar, table.parentElement);
      }
      if (toolbar.querySelector(`[data-action="table-settings"][data-view="${view}"]`)) return;
      toolbar.insertAdjacentHTML('beforeend', `<button type="button" class="btn sm ghost tbl-config-btn" data-action="table-settings" data-view="${view}" title="长按表头换列、拖动竖线改宽、设置按钮显示">${icon('settings')} 表格设置</button>`);
    });
  }

  /** 单据列表操作列：主操作常显，次要操作收进「更多」下拉，避免窄列堆叠 */
  function rowActionsHTML(kind, id, primary, more, view) {
    const key = (html) => {
      const m = String(html || '').match(/data-action="([^"]+)"/);
      return m ? m[1] : '';
    };
    const cfgView = view || (kind === 'purchase' ? 'purchases' : kind === 'sale' ? 'sales' : kind);
    const all = [...primary, ...more].filter(Boolean);
    const defaultCfg = defaultActionConfig(cfgView);
    const saved = viewTableConfig(cfgView).actions;
    const effective = { ...defaultCfg, ...saved };
    const showBtns = [];
    const moreBtns = [];
    all.forEach((html) => {
      const act = key(html);
      const withKey = act && !/data-act=/.test(html)
        ? String(html).replace(/^<button/, `<button data-act="${act}"`)
        : html;
      const place = effective[act] || (more.includes(html) ? 'more' : 'show');
      if (place === 'hide') return;
      if (place === 'show') showBtns.push(withKey); else moreBtns.push(withKey);
    });
    if (!moreBtns.length) return `<div class="actions">${showBtns.join('')}</div>`;
    return `<div class="actions row-actions">
      <span class="actions-primary">${showBtns.join('')}</span>
      <div class="row-more-wrap">
        <button type="button" class="btn sm ghost row-more-btn" data-action="row-more" title="更多操作">更多 <span>▾</span></button>
        <div class="row-more-menu" hidden>${moreBtns.join('')}</div>
      </div>
    </div>`;
  }

  function docDetailHTML(kind, doc, expanded = false) {
    const lines = doc.lines || [];
    const totals = { qty: 0, net: 0, tax: 0, amount: 0 };
    const rows = lines.map((l) => {
      const lineAmount = n(l.amount);
      const lineRate = n(l.taxRate != null ? l.taxRate : doc.taxRate);
      const lineTax = l.taxAmount != null ? n(l.taxAmount) : lineAmount - lineAmount / (1 + lineRate / 100);
      const lineNet = l.netAmount != null ? n(l.netAmount) : lineAmount - lineTax;
      totals.qty += n(l.qty);
      totals.net += lineNet;
      totals.tax += lineTax;
      totals.amount += lineAmount;
      const snNote = l.useSn && (l.snList || []).length
        ? `<span class="sn-detail">SN：${esc(l.snList.join('、'))}</span>`
        : '';
      const remarkNote = l.remark ? `<span class="line-remark-note">备注：${esc(l.remark)}</span>` : '';
      return `<tr>
        <td class="dd-name"><span class="strong">${esc(l.name)}</span><span class="sub">${esc(l.spec || '—')}</span>${snNote}${remarkNote}</td>
        <td class="right num">${qtyText(l.qty)}<small>${esc(l.unit || '')}</small></td>
        <td class="right num">${money(l.price)}</td>
        <td class="right num">${money(lineNet)}</td>
        <td class="right num">${money(lineTax)}<small>${lineRate}%</small></td>
        <td class="right num strong">${money(lineAmount)}</td>
      </tr>`;
    }).join('');
    return `<tr class="doc-detail-row${expanded ? ' show' : ''}"><td colspan="10"><div class="doc-detail-shell"><div><div class="doc-detail-box">
      <div class="doc-detail-head">
        <span class="doc-detail-count">共 ${doc.lineCount} 项 · ${qtyText(doc.totalQty)} 件</span>
        <span class="doc-detail-total">价税合计 <b>${money(doc.total != null ? doc.total : totals.amount)}</b></span>
      </div>
      <table class="doc-detail-table">
        <thead><tr><th>商品 / 规格</th><th class="right">数量</th><th class="right">单价</th><th class="right">不含税金额</th><th class="right">税额</th><th class="right">价税合计</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="6" class="muted">暂无商品明细</td></tr>`}</tbody>
        <tfoot><tr><td>合计</td><td class="right num">${qtyText(totals.qty)}</td><td></td><td class="right num">${money(totals.net)}</td><td class="right num">${money(totals.tax)}</td><td class="right num strong">${money(totals.amount)}</td></tr></tfoot>
      </table>
    </div></div></div></td></tr>`;
  }

  function purchaseRow(p) {
    const expanded = state.expandedDocs.has(docKey('purchase', p.id));
    const editReason = p.editBlocker || (n(p.paidAmount) > 0 || n(p.invoicedAmount) > 0 ? '已有收付款或开票记录' : '');
    const locked = !!editReason;
    return `<tr class="clickable" data-open-kind="purchase" data-open-id="${p.id}">
      <td class="col-check"><input type="checkbox" data-bulk-toggle data-kind="purchase" data-id="${p.id}" ${state.bulk.has(bulkKey('purchase', p.id)) ? 'checked' : ''}></td>
      <td><span class="doc-no">${hl(p.no, 'purchases')}</span>${p.convertedSaleNo ? `<span class="sub">已下推出库 ${esc(p.convertedSaleNo)}</span>` : ''}${p.invoiceNos && p.invoiceNos.length ? `<span class="sub">已开票 ${p.invoiceNos.length} 张</span>` : ''}</td>
      <td class="muted nowrap">${hl(p.date, 'purchases')}</td>
      <td class="strong">${hl(p.supplierName, 'purchases')}</td>
      <td>${hl(p.itemSummary, 'purchases')}${hitHint(docHitDetails(p, 'supplier'), 'purchases')}<span class="sub">共 ${p.lineCount} 项 / ${qtyText(p.totalQty)} 件</span>
        <button class="doc-lines-toggle" data-action="toggle-doc-lines" data-kind="purchase" data-id="${p.id}">${expanded ? '收起明细' : '查看明细'}</button></td>
      <td class="amount">${money(p.total)}</td>
      <td class="doc-pay-cell doc-badge-cell">${docBadgeCellHTML(payBadgeHTML(p, 'purchase'), n(p.paidAmount) > 0 ? `已付 ${money(p.paidAmount)}` : '')}</td>
      <td class="doc-badge-cell">${invoiceCell(p, 'purchase')}</td>
      <td class="doc-badge-cell">${docBadgeCellHTML(docBadge('purchase', p))}</td>
      <td>${rowActionsHTML('purchase', p.id, [
        `<button class="btn sm ghost" data-action="view-doc" data-kind="purchase" data-id="${p.id}">详情</button>`,
        p.status === 'approved' && n(p.outstanding) > 0.009 ? `<button class="btn sm subtle" data-action="doc-fund" data-kind="purchase" data-id="${p.id}">付款</button>` : '',
      ], [
        `<button class="btn sm ghost" data-action="convert-purchase" data-id="${p.id}" ${p.canConvert === false ? `disabled title="已下推出库单 ${esc(p.convertedSaleNo || '')}"` : ''}>下推出库</button>`,
        locked ? `<button class="btn sm ghost" data-action="edit-pricing" data-kind="purchase" data-id="${p.id}" title="已关联下游，仅可调整单价与税率（数量/库存/下游不变）">调价</button>` : `<button class="btn sm ghost" data-action="edit-doc" data-kind="purchase" data-id="${p.id}">修改</button>`,
        p.status === 'draft' ? `<button class="btn sm subtle" data-action="approve-doc" data-kind="purchase" data-id="${p.id}">审核</button>` : '',
        p.canUnapprove ? `<button class="btn sm ghost" data-action="unapprove-doc" data-kind="purchase" data-id="${p.id}">反审核</button>` : '',
        `<button class="btn sm ghost" data-action="trace-doc" data-kind="purchase" data-id="${p.id}" title="查看上下游关联单据">上下游</button>`,
        `<button class="btn sm ghost" data-action="delete-doc" data-kind="purchase" data-id="${p.id}" ${p.canDelete === false ? `disabled title="该单据${esc(p.deleteReason || '已关联下游单据')}，不能删除"` : ''}>删除</button>`,
      ])}</td>
    </tr>${expanded ? docDetailHTML('purchase', p, true) : ''}`;
  }

  function ordersHTML() {
    const list = (state.data.orders || []).slice().sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
    const pg = paginate(list, 'orders');
    const openCount = list.filter((o) => o.status !== 'converted').length;
    const amount = list.reduce((s, o) => s + n(o.total), 0);
    const fullscreen = document.body.classList.contains('orders-fullscreen');
    return `${pageHead('订货单', '先登记客户订货，再一键生成出库单', `
        <button class="btn" data-action="toggle-order-fullscreen" title="全屏显示，方便查看完整公司名称">${icon(fullscreen ? 'close' : 'grid')} ${fullscreen ? '退出全屏' : '全屏显示'}</button>
        <button class="btn primary" data-action="new-order">${icon('plus')} 新建订货单</button>`)}
      ${statStrip([
        ['订货总额', money(amount), ''],
        ['待出库', String(openCount), ' 张'],
        ['已转出库', String(list.length - openCount), ' 张'],
        ['订货单数', String(list.length), ' 张'],
      ])}
      ${bulkBarHTML('order')}
      <section class="card"><div class="table-wrap"><table class="data orders-table tbl-config-table" data-table="orders">
        <thead><tr><th class="col-check"><input type="checkbox" data-bulk-all data-kind="order" ${bulkAllChecked('order') ? 'checked' : ''}></th><th>订货单号</th><th class="order-customer">客户</th><th>商品明细</th><th>价税合计</th><th>状态</th><th>关联出库单</th><th>日期</th><th class="right">操作</th></tr></thead>
        <tbody>${pg.rows.map(orderRow).join('') || emptyTable(9, '还没有订货单，点击右上角「新建订货单」开始')}</tbody>
      </table></div>${pagerHTML('orders', pg)}</section>`;
  }

  function orderRow(o) {
    const converted = o.status === 'converted';
    return `<tr class="clickable" data-action="view-order" data-id="${o.id}">
      <td class="col-check"><input type="checkbox" data-bulk-toggle data-kind="order" data-id="${o.id}" ${state.bulk.has(bulkKey('order', o.id)) ? 'checked' : ''}></td>
      <td><span class="doc-no">${esc(o.no)}</span></td>
      <td class="strong order-customer" title="${esc(o.customerName)}">${esc(o.customerName)}</td>
      <td>${esc(o.itemSummary)}<span class="sub">共 ${o.lineCount} 项 / ${qtyText(o.totalQty)} 件</span></td>
      <td class="amount">${money(o.total)}</td>
      <td>${badge(converted ? '已转出库单' : '待出库', converted ? 'success' : 'warning')}</td>
      <td>${converted ? `<span class="strong">${esc(o.convertedSaleNo || '—')}</span>` : '<span class="muted">—</span>'}</td>
      <td class="muted nowrap">${esc(o.date)}</td>
      <td><div class="actions">
        ${converted ? '' : `<button class="btn sm subtle" data-act="convert-order" data-action="convert-order" data-id="${o.id}">生成出库单</button>`}
        <button class="btn sm ghost" data-act="edit-pricing" data-action="edit-pricing" data-kind="order" data-id="${o.id}" title="仅可调整单价与税率（数量/下游不变）">调价</button>
        <button class="btn sm ghost" data-act="view-order" data-action="view-order" data-id="${o.id}">详情</button>
        <button class="btn sm ghost" data-act="trace-doc" data-action="trace-doc" data-kind="order" data-id="${o.id}" title="查看上下游关联单据">上下游</button>
        ${o.canDelete ? `<button class="btn sm ghost" data-act="delete-order" data-action="delete-order" data-id="${o.id}" title="未转出库单、未开票，可直接删除">删除</button>` : ''}
      </div></td>
    </tr>`;
  }

  function openOrder(order) {
    const lines = (order.lines || []).map((l) => `<tr><td>${esc(l.name)} <span class="sub">${esc(l.spec || '')}</span></td><td class="right">${qtyText(l.qty)} ${esc(l.unit)}</td><td class="right">${money(l.price)}</td><td class="right">${money(l.amount)}</td></tr>`).join('');
    openContentModal({
      title: '订货单详情', subtitle: `${order.no} · ${order.customerName}`, size: 'md',
      body: `<div class="doc-meta"><div><span>客户</span><strong>${esc(order.customerName)}</strong></div><div><span>日期</span><strong>${esc(order.date)}</strong></div><div><span>状态</span><strong>${order.status === 'converted' ? '已转出库单' : '待出库'}</strong></div><div><span>收件人</span><strong>${esc(order.recipientName || '—')}</strong></div><div><span>电话</span><strong>${esc(order.recipientPhone || '—')}</strong></div><div><span>地址</span><strong>${esc(order.recipientAddress || '—')}</strong></div></div>
        <table class="data doc-lines"><thead><tr><th>商品</th><th class="right">数量</th><th class="right">单价</th><th class="right">价税合计</th></tr></thead><tbody>${lines}</tbody></table>
        <div class="doc-summary"><table><tr class="grand"><td>价税合计</td><td>${money(order.total)}</td></tr></table></div>`,
      footer: docFootHTML([
        {
          label: '订货单管理',
          buttons: [
            order.canDelete ? `<button class="btn danger" data-action="delete-order" data-id="${order.id}">${icon('trash')} 删除订货单</button>` : '',
            (order.status !== 'converted' && !order.convertedSaleId && !(Number(order.invoicedAmount || 0) > 0))
              ? `<button class="btn" data-action="edit-doc" data-kind="order" data-id="${order.id}">${icon('edit')} 修改</button>`
              : `<button class="btn" data-action="edit-pricing" data-kind="order" data-id="${order.id}" title="仅可调整单价与税率（数量/下游不变）">${icon('edit')} 调价</button>`,
          ],
        },
        {
          label: '完成',
          buttons: [
            `<button class="btn" data-action="close-modal">关闭</button>`,
            order.status === 'converted' ? '' : `<button class="btn primary" data-action="convert-order" data-id="${order.id}">${icon('truck')} 生成出库单</button>`,
          ],
        },
      ]),
    });
  }

  async function deleteOrder(id) {
    const order = (state.data.orders || []).find((o) => o.id === id);
    if (!order) return toast('订货单不存在', 'error');
    if (order.canDelete === false) return toast(`该订货单${order.deleteReason || '已关联下游单据'}，不能删除`, 'error');
    const ok = await confirmDialog({
      title: '删除订货单',
      message: `确定删除订货单 ${order.no}（${order.customerName}）吗？该单未转出库单、未开票，删除后不可恢复。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/orders/${encodeURIComponent(id)}`, { method: 'DELETE' });
    closeModal();
    toast(`订货单 ${order.no} 已删除`);
    await refreshData();
  }

  async function convertOrder(id) {
    const ok = await confirmDialog({ title: '生成出库单', message: '将按订货单的商品、数量、型号、价格和收件信息生成一张出库草稿，不会重复扣库存。', confirmText: '生成出库单' });
    if (!ok) return;
    const res = await api(`/api/orders/${encodeURIComponent(id)}/convert`, { method: 'POST', body: {} });
    closeModal();
    toast(`已生成出库单 ${res.sale.no}`);
    await refreshData();
    openDoc('sale', res.sale.id);
  }

  async function convertPurchaseToSale(id) {
    const purchase = findDoc('purchase', id);
    if (!purchase) return toast('进货单不存在', 'error');
    if (purchase.canConvert === false) return toast(`该进货单已下推出库单 ${purchase.convertedSaleNo || ''}`, 'error');
    // v2.3.10：必须先选客户再下推；取消就退出，不生成缺必填的草稿。
    openContentModal({
      title: '下推出库单',
      subtitle: `${purchase.no} · 先选择客户`,
      body: `
        <div class="form-grid">
          <div class="field"><label>客户 <em>*</em></label>${partnerPickerHTML('customer', '')}</div>
          <div class="field"><label>出库日期</label><input name="saleDate" type="date" value="${esc(purchase.date || localISO())}"></div>
        </div>
        <div class="notice">${icon('spark')}<span>选好客户后再生成出库草稿；如果取消，就不会产生任何单据。</span></div>`,
      footer: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" data-action="confirm-convert-purchase" data-id="${esc(id)}">${icon('check')} 生成出库单</button>`,
    });
  }

  async function confirmConvertPurchase(id) {
    const root = $('#modalRoot');
    const customerId = root && root.querySelector('[name="partnerId"]') ? root.querySelector('[name="partnerId"]').value : '';
    const date = root && root.querySelector('input[name="saleDate"]') ? root.querySelector('input[name="saleDate"]').value : '';
    if (!customerId) return toast('请选择客户后再生成出库单', 'error');
    try {
      const res = await api(`/api/purchases/${encodeURIComponent(id)}/convert-to-sale`, {
        method: 'POST',
        body: { customerId, date },
      });
      closeModal();
      toast(`已生成出库单 ${res.sale.no}`);
      await refreshData();
      const sale = findDoc('sale', res.sale.id);
      if (sale) openDocForm('sale', sale);
      else openDoc('sale', res.sale.id);
    } catch (err) {
      toast(err.message || '下推失败', 'error');
    }
  }


  function filteredSales() {
    const f = state.filters.sales;
    const q = f.q.toLowerCase();
    return state.data.sales
      .filter((s) => matchDocFilters(s, f, q))
      .filter((s) => !f.partner || s.customerId === f.partner)
      .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  }

  function salesHTML() {
    const d = state.data;
    const m = d.metrics;
    const drafts = d.sales.filter((s) => s.status === 'draft').length;
    const list = sortList(filteredSales(), 'sales', { no: (d) => d.no, partner: (d) => d.customerName, amount: (d) => n(d.total), received: (d) => n(d.receivedAmount), date: (d) => d.date });
    const pg = paginate(list, 'sales');
    return `
      ${pageHead(
        '出货单',
        '销售开单、仓库出库与应收账款一体化',
        `<button class="btn subtle" data-action="merge-contracts">${icon('doc')} 合并合同</button><button class="btn primary" data-action="new-doc" data-kind="sale">${icon('plus')} 新建出货单</button>`
      )}
      ${statStrip([
        ['本月销售额', money(m.monthSales), ''],
        ['本月销项税', money(m.monthOutputTax), ''],
        ['逾期应收', money(m.overdueReceivable), '', ['filter', { group: 'sales', key: 'payStatus', value: 'unpaid' }]],
        ['待审核单据', String(drafts), ' 张', ['filter', { group: 'sales', key: 'status', value: 'draft' }]],
      ])}
      <section class="card">
        <div class="toolbar">
          ${seg('sales', 'status', [['all', '全部'], ['draft', '待审核'], ['approved', '已出库']], state.filters.sales.status)}
          ${searchBox('sales', '搜索单号、客户、商品名称、型号、地址等')}
        </div>
        ${bulkBarHTML('sale')}
        <div class="table-wrap">
          <table class="data doc-list-table tbl-config-table" data-table="sales">
            <colgroup><col style="width:3.4%"><col style="width:11%"><col style="width:8.5%"><col style="width:13%"><col style="width:19%"><col style="width:9%"><col style="width:10%"><col style="width:9%"><col style="width:7%"><col style="width:10.1%"></colgroup>
            <thead><tr><th class="col-check"><input type="checkbox" data-bulk-all data-kind="sale" ${bulkAllChecked('sale') ? 'checked' : ''}></th>${sortHeader('sales', 'no', '单据编号')}${sortHeader('sales', 'date', '日期', '', 'date')}${sortHeader('sales', 'partner', '客户')}<th>商品明细</th>${sortHeader('sales', 'amount', '价税合计', 'center', 'amount')}<th class="center" data-head-filter="pay"><span class="th-line">收款状态</span></th><th data-head-filter="invoice"><span class="th-line">开票</span></th><th data-head-filter="status"><span class="th-line">状态</span></th><th class="right">操作</th></tr></thead>
            <tbody>${pg.rows.map(saleRow).join('') || emptyTable(10, state.data.sales.length ? '没有符合条件的出货单' : '还没有出货单，点击右上角「新建出货单」开始')}</tbody>
            <tfoot><tr class="table-total">
              <td colspan="5">筛选合计 <span class="muted">(${list.length} 张 · 全部页)</span></td>
              <td class="amount">${money(list.reduce((s, x) => s + n(x.total), 0))}</td>
              <td class="doc-pay-cell">${money(list.reduce((s, x) => s + n(x.receivedAmount), 0))}</td>
              <td colspan="2">未收 ${money(list.reduce((s, x) => s + n(x.outstanding), 0))}</td>
              <td></td>
            </tr></tfoot>
          </table>
        </div>
        ${pagerHTML('sales', pg)}
      </section>`;
  }

  function saleRow(s) {
    const expanded = state.expandedDocs.has(docKey('sale', s.id));
    const editReason = s.editBlocker || (n(s.receivedAmount) > 0 || n(s.invoicedAmount) > 0 ? '已有收付款或开票记录' : '');
    const locked = !!editReason;
    return `<tr class="clickable" data-open-kind="sale" data-open-id="${s.id}">
      <td class="col-check"><input type="checkbox" data-bulk-toggle data-kind="sale" data-id="${s.id}" ${state.bulk.has(bulkKey('sale', s.id)) ? 'checked' : ''}></td>
      <td><span class="doc-no">${hl(s.no, 'sales')}</span>${s.invoiceNos && s.invoiceNos.length ? `<span class="sub">已开票 ${s.invoiceNos.length} 张</span>` : ''}</td>
      <td class="muted nowrap">${hl(s.date, 'sales')}</td>
      <td class="strong">${hl(s.customerName, 'sales')}</td>
      <td>${hl(s.itemSummary, 'sales')}${hitHint(docHitDetails(s, 'customer'), 'sales')}<span class="sub">共 ${s.lineCount} 项 / ${qtyText(s.totalQty)} 件</span>
        <button class="doc-lines-toggle" data-action="toggle-doc-lines" data-kind="sale" data-id="${s.id}">${expanded ? '收起明细' : '查看明细'}</button></td>
      <td class="amount">${money(s.total)}</td>
      <td class="doc-pay-cell doc-badge-cell">${docBadgeCellHTML(payBadgeHTML(s, 'sale'), n(s.receivedAmount) > 0 ? `已收 ${money(s.receivedAmount)}` : '')}</td>
      <td class="doc-badge-cell">${invoiceCell(s, 'sale')}</td>
      <td class="doc-badge-cell">${docBadgeCellHTML(docBadge('sale', s))}</td>
      <td>${rowActionsHTML('sale', s.id, [
        `<button class="btn sm ghost" data-action="view-doc" data-kind="sale" data-id="${s.id}">详情</button>`,
        s.status === 'approved' && n(s.outstanding) > 0.009 ? `<button class="btn sm subtle" data-action="doc-fund" data-kind="sale" data-id="${s.id}">收款</button>` : '',
      ], [
        locked ? `<button class="btn sm ghost" data-action="edit-pricing" data-kind="sale" data-id="${s.id}" title="已关联下游，仅可调整单价与税率（数量/库存/下游不变）">调价</button>` : `<button class="btn sm ghost" data-action="edit-doc" data-kind="sale" data-id="${s.id}">修改</button>`,
        s.status === 'draft' ? `<button class="btn sm subtle" data-action="approve-doc" data-kind="sale" data-id="${s.id}">审核</button>` : '',
        s.canUnapprove ? `<button class="btn sm ghost" data-action="unapprove-doc" data-kind="sale" data-id="${s.id}">反审核</button>` : '',
        `<button class="btn sm ghost" data-action="trace-doc" data-kind="sale" data-id="${s.id}" title="查看上下游关联单据">上下游</button>`,
        `<button class="btn sm ghost" data-action="delete-doc" data-kind="sale" data-id="${s.id}" ${s.canDelete === false ? `disabled title="该单据${esc(s.deleteReason || '已关联下游单据')}，不能删除"` : ''}>删除</button>`,
      ])}</td>
    </tr>${expanded ? docDetailHTML('sale', s, true) : ''}`;
  }

  /* ------------------------------------------------------------
     收款 / 付款
     ------------------------------------------------------------ */
  function filteredReceipts() {
    const q = state.filters.receipts.q.toLowerCase();
    return state.data.receipts
      .filter((r) => !q || matchText([r.no, r.partnerName, r.method, r.billNos], q))
      .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  }

  function receiptPeriods() {
    const now = new Date();
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const monday = new Date(now);
    const day = (now.getDay() + 6) % 7;
    monday.setDate(now.getDate() - day);
    const starts = {
      week: iso(monday),
      month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`,
      year: `${now.getFullYear()}-01-01`,
    };
    const make = (from) => {
      const rows = state.data.receipts.filter((r) => r.date >= from);
      return { amount: sum(rows, (r) => r.amount), count: rows.length };
    };
    return { week: make(starts.week), month: make(starts.month), year: make(starts.year) };
  }

  function receiptsHTML() {
    const d = state.data;
    const m = d.metrics;
    const pre = sum(d.receipts, (r) => r.unallocated);
    const periods = receiptPeriods();
    const list = sortList(filteredReceipts(), 'receipts', { no: (d) => d.no, partner: (d) => d.partnerName, amount: (d) => n(d.amount), date: (d) => d.date });
    const pg = paginate(list, 'receipts');
    const tiles = [
      ['本周收款', periods.week, '周一起算'],
      ['本月收款', periods.month, `${d.metrics.today.slice(0, 7)} 累计`],
      ['本年度收款', periods.year, `${d.metrics.today.slice(0, 4)} 年累计`],
    ];
    return `
      ${pageHead(
        '收款单',
        '客户回款登记，按未结单据自动核销',
        `<button class="btn primary" data-action="new-receipt" data-kind="receipt">${icon('plus')} 登记收款</button>`
      )}
      ${statStrip([
        ['应收账款', money(m.receivable), ''],
        ['本月收款', money(m.monthReceipts), ''],
        ['预收余额', money(pre), ''],
        ['收款笔数', String(d.receipts.length), ' 笔'],
      ])}
      <section class="card receipt-board">
        <div class="card-head"><div><h3>收款情况</h3><p>本周、本月、本年度回款概览</p></div><span class="badge neutral">实时</span></div>
        <div class="receipt-periods">
          ${tiles.map(([label, v, note]) => `<div class="receipt-period"><span>${label}</span><strong>${money(v.amount)}</strong><em>${v.count} 笔 · ${note}</em></div>`).join('')}
        </div>
      </section>
      ${bulkBarHTML('receipt')}
      <section class="card">
        <div class="toolbar">${searchBox('receipts', '搜索单号、客户、结算方式')}</div>
        <div class="table-wrap">
          <table class="data tbl-config-table" data-table="receipts">
            <thead><tr><th class="col-check"><input type="checkbox" data-bulk-all data-kind="receipt" ${bulkAllChecked('receipt') ? 'checked' : ''}></th>${sortHeader('receipts', 'no', '收款单号')}${sortHeader('receipts', 'partner', '客户')}${sortHeader('receipts', 'amount', '收款金额', 'right')}<th>结算方式</th><th>核销单据</th><th class="right">预收余额</th>${sortHeader('receipts', 'date', '日期')}<th class="right">操作</th></tr></thead>
            <tbody>${pg.rows.map(receiptRow).join('') || emptyTable(9, '还没有收款记录')}</tbody>
          </table>
        </div>
        ${pagerHTML('receipts', pg)}
      </section>`;
  }

  /* 核销单据：直接点开对应的出货单 / 进货单明细 */
  function allocationsHTML(doc, kind) {
    const list = Array.isArray(doc.allocations) ? doc.allocations : [];
    if (!list.length) return `<span class="muted">${kind === 'receipt' ? '预收' : '预付'}</span>`;
    const shown = list.slice(0, 3);
    return `<div class="alloc-links">${shown.map((a) => `<button type="button" class="alloc-link" data-action="open-alloc-bill" data-kind="${kind === 'receipt' ? 'sale' : 'purchase'}" data-id="${esc(a.billId || '')}" ${a.billId ? '' : 'disabled'} title="点击查看单据明细">${esc(a.billNo || '—')}</button>`).join('')}${list.length > shown.length ? `<span class="sub">等 ${list.length} 张</span>` : ''}</div>`;
  }

  function receiptRow(r) {
    return `<tr class="clickable" data-open-kind="receipt" data-open-id="${r.id}">
      <td class="col-check"><input type="checkbox" data-bulk-toggle data-kind="receipt" data-id="${r.id}" ${state.bulk.has(bulkKey('receipt', r.id)) ? 'checked' : ''}></td>
      <td><span class="doc-no">${hl(r.no, 'receipts')}</span></td>
      <td class="strong">${hl(r.partnerName, 'receipts')}</td>
      <td class="amount" style="color:var(--green)">+ ${money(r.amount)}</td>
      <td>${hl(r.method, 'receipts')}<span class="sub">${hl(r.account || '', 'receipts')}</span></td>
      <td>${allocationsHTML(r, 'receipt')}</td>
      <td class="num">${r.unallocated > 0 ? money(r.unallocated) : '<span class="muted">—</span>'}</td>
      <td class="muted nowrap">${esc(r.date)}</td>
      <td><div class="actions"><button class="btn sm ghost" data-act="view-receipt" data-action="view-receipt" data-kind="receipt" data-id="${r.id}">详情</button><button class="btn sm ghost" data-act="trace-doc" data-action="trace-doc" data-kind="receipt" data-id="${r.id}" title="查看上下游关联单据">上下游</button><button class="btn sm ghost" data-act="delete-fund-doc" data-action="delete-fund-doc" data-kind="receipt" data-id="${r.id}">删除</button></div></td>
    </tr>`;
  }

  function filteredPayments() {
    const q = state.filters.payments.q.toLowerCase();
    return state.data.payments
      .filter((p) => !q || matchText([p.no, p.partnerName, p.method, p.billNos], q))
      .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  }

  function paymentsHTML() {
    const d = state.data;
    const m = d.metrics;
    const pre = sum(d.payments, (p) => p.unallocated);
    const list = sortList(filteredPayments(), 'payments', { no: (d) => d.no, partner: (d) => d.partnerName, amount: (d) => n(d.amount), date: (d) => d.date });
    const pg = paginate(list, 'payments');
    return `
      ${pageHead(
        '付款单',
        '供应商付款登记，自动核销应付单据',
        `<button class="btn primary" data-action="new-receipt" data-kind="payment">${icon('plus')} 登记付款</button>`
      )}
      ${statStrip([
        ['应付账款', money(m.payable), ''],
        ['本月付款', money(m.monthPayments), ''],
        ['预付余额', money(pre), ''],
        ['付款笔数', String(d.payments.length), ' 笔'],
      ])}
      ${bulkBarHTML('payment')}
      <section class="card">
        <div class="toolbar">${searchBox('payments', '搜索单号、供应商、结算方式')}</div>
        <div class="table-wrap">
          <table class="data tbl-config-table" data-table="payments">
            <thead><tr><th class="col-check"><input type="checkbox" data-bulk-all data-kind="payment" ${bulkAllChecked('payment') ? 'checked' : ''}></th>${sortHeader('payments', 'no', '付款单号')}${sortHeader('payments', 'partner', '供应商')}${sortHeader('payments', 'amount', '付款金额', 'right')}<th>结算方式</th><th>核销单据</th><th class="right">预付余额</th>${sortHeader('payments', 'date', '日期')}<th class="right">操作</th></tr></thead>
            <tbody>${pg.rows.map(paymentRow).join('') || emptyTable(9, '还没有付款记录')}</tbody>
          </table>
        </div>
        ${pagerHTML('payments', pg)}
      </section>`;
  }

  function paymentRow(p) {
    return `<tr class="clickable" data-open-kind="payment" data-open-id="${p.id}">
      <td class="col-check"><input type="checkbox" data-bulk-toggle data-kind="payment" data-id="${p.id}" ${state.bulk.has(bulkKey('payment', p.id)) ? 'checked' : ''}></td>
      <td><span class="doc-no">${hl(p.no, 'payments')}</span></td>
      <td class="strong">${hl(p.partnerName, 'payments')}</td>
      <td class="amount" style="color:var(--red)">− ${money(p.amount)}</td>
      <td>${hl(p.method, 'payments')}<span class="sub">${hl(p.account || '', 'payments')}</span></td>
      <td>${allocationsHTML(p, 'payment')}</td>
      <td class="num">${p.unallocated > 0 ? money(p.unallocated) : '<span class="muted">—</span>'}</td>
      <td class="muted nowrap">${esc(p.date)}</td>
      <td><div class="actions"><button class="btn sm ghost" data-act="view-receipt" data-action="view-receipt" data-kind="payment" data-id="${p.id}">详情</button><button class="btn sm ghost" data-act="trace-doc" data-action="trace-doc" data-kind="payment" data-id="${p.id}" title="查看上下游关联单据">上下游</button><button class="btn sm ghost" data-act="delete-fund-doc" data-action="delete-fund-doc" data-kind="payment" data-id="${p.id}">删除</button></div></td>
    </tr>`;
  }

  /* ------------------------------------------------------------
     发票
     ------------------------------------------------------------ */
  function filteredInvoices() {
    const f = state.filters.invoices;
    const q = (f.q || '').toLowerCase();
    return state.data.invoices
      .filter((i) => {
        if (i.type !== f.type) return false;
        if (f.status && f.status !== 'all' && i.status !== f.status) return false;
        if (f.no && !matchText([i.no, i.invoiceNo], f.no)) return false;
        if (f.partner && !matchText([i.partnerName], f.partner)) return false;
        if (f.bill && !matchText([i.billNos, i.orderNo], f.bill)) return false;
        if (f.from && i.date < f.from) return false;
        if (f.to && i.date > f.to) return false;
        if (f.amountMin !== '' && n(i.amount) < n(f.amountMin)) return false;
        if (f.amountMax !== '' && n(i.amount) > n(f.amountMax)) return false;
        if (f.taxMin !== '' && n(i.taxAmount) < n(f.taxMin)) return false;
        if (f.taxMax !== '' && n(i.taxAmount) > n(f.taxMax)) return false;
        if (q && !matchText([i.no, i.invoiceNo, i.partnerName, i.billNos, i.orderNo], q)) return false;
        return true;
      })
      .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  }

  function pendingInvoiceAmount() {
    return round2(
      sum(
        [...state.data.sales, ...state.data.purchases].filter((d) => d.status === 'approved' && d.invoiceStatus !== 'untaxed'),
        (d) => Math.max(0, n(d.total) - n(d.invoicedAmount))
      )
    );
  }

  function invoiceDocs() {
    const f = state.filters.invoices;
    const q = (f.q || '').toLowerCase();
    const list = f.type === 'sales' ? state.data.sales : state.data.purchases;
    return list
      .filter((d) => {
        if (d.status !== 'approved' || d.invoiceStatus === 'untaxed') return false;
        if (f.no && !matchText([d.no], f.no)) return false;
        if (f.partner && !matchText([d.customerName, d.supplierName], f.partner)) return false;
        if (f.from && d.date < f.from) return false;
        if (f.to && d.date > f.to) return false;
        if (f.amountMin !== '' && n(d.total) < n(f.amountMin)) return false;
        if (f.amountMax !== '' && n(d.total) > n(f.amountMax)) return false;
        if (f.openMin !== '' && n(d.invoiceOpenAmount) < n(f.openMin)) return false;
        if (f.openMax !== '' && n(d.invoiceOpenAmount) > n(f.openMax)) return false;
        if (f.status !== 'all' && d.invoiceStatus !== f.status) return false;
        if (q && !matchText([d.no, d.customerName, d.supplierName, d.itemSummary], q)) return false;
        return true;
      })
      .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
  }

  function invoiceFilterRow(isDocs) {
    const f = state.filters.invoices;
    const text = (key, placeholder) =>
      `<input class="th-input" data-inv-filter="${key}" value="${esc(f[key] || '')}" placeholder="${placeholder}">`;
    const range = (keyMin, keyMax) =>
      `<div class="th-range"><input class="th-input" type="number" min="0" step="0.01" data-inv-filter="${keyMin}" value="${esc(f[keyMin] || '')}" placeholder="低"><span>—</span><input class="th-input" type="number" min="0" step="0.01" data-inv-filter="${keyMax}" value="${esc(f[keyMax] || '')}" placeholder="高"></div>`;
    const typeSelect = `<select class="th-input" data-inv-filter="type">
      <option value="sales" ${f.type === 'sales' ? 'selected' : ''}>销项</option>
      <option value="purchase" ${f.type === 'purchase' ? 'selected' : ''}>进项</option>
    </select>`;
    if (isDocs) {
      return `<tr class="invoice-filter-row">
        <th>${text('no', '单号')}</th>
        <th>${typeSelect}</th>
        <th>${text('partner', '单位')}</th>
        <th>${range('amountMin', 'amountMax')}</th>
        <th></th>
        <th>${range('openMin', 'openMax')}</th>
        <th><select class="th-input" data-inv-filter="status">
          <option value="all" ${f.status === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="none" ${f.status === 'none' ? 'selected' : ''}>未开票</option>
          <option value="partial" ${f.status === 'partial' ? 'selected' : ''}>部分开票</option>
          <option value="full" ${f.status === 'full' ? 'selected' : ''}>已开票</option>
        </select></th>
        <th><div class="th-range"><input class="th-input" type="date" data-inv-filter="from" value="${esc(f.from || '')}"><span>—</span><input class="th-input" type="date" data-inv-filter="to" value="${esc(f.to || '')}"></div></th>
        <th><button type="button" class="btn sm ghost" data-action="reset-invoice-filter">重置</button></th>
      </tr>`;
    }
    return `<tr class="invoice-filter-row">
      <th>${text('no', '发票号')}</th>
      <th>${typeSelect}</th>
      <th>${text('partner', '往来单位')}</th>
      <th>${text('bill', '单据/订单号')}</th>
      <th>${range('amountMin', 'amountMax')}</th>
      <th></th>
      <th>${range('taxMin', 'taxMax')}</th>
      <th></th>
      <th><div class="th-range"><input class="th-input" type="date" data-inv-filter="from" value="${esc(f.from || '')}"><span>—</span><input class="th-input" type="date" data-inv-filter="to" value="${esc(f.to || '')}"></div></th>
      <th><button type="button" class="btn sm ghost" data-action="reset-invoice-filter">重置</button></th>
    </tr>`;
  }

  function invoiceTaxSummary() {
    const issued = state.data.invoices.filter((i) => i.status === 'issued');
    const sales = issued.filter((i) => i.type === 'sales');
    // 服务费结算关联的进货单按普票处理，其发票税额不参与进项税抵扣
    const noDeductIds = new Set((state.data.purchases || []).filter((p) => p.noTaxDeduct).map((p) => p.id));
    const purchases = issued.filter(
      (i) => i.type === 'purchase' && !(i.billIds || []).some((id) => noDeductIds.has(id))
    );
    const output = sum(sales, (i) => i.outputTax != null ? i.outputTax : i.taxAmount);
    const input = sum(purchases, (i) => i.inputTax != null ? i.inputTax : i.taxAmount);
    const netSales = sum(sales, (i) => i.netAmount != null ? i.netAmount : n(i.amount) - n(i.taxAmount));
    // v1.8.12 统一口径：优先采用后端按「已开发票」算出的累计税额，
    // 保证与服务端一致、删除/修改发票后即时同步；后端未返回时回退到上方前端计算。
    const m = state.data.metrics || {};
    const outputTax = m.totalOutputTax != null ? m.totalOutputTax : output;
    const inputTax = m.totalInputTax != null ? m.totalInputTax : input;
    const diff = m.totalTaxDiff != null ? m.totalTaxDiff : round2(inputTax - outputTax);
    const pendingOrderTax = sum(
      [
        ...(state.data.orders || []).filter((o) => o.status !== 'cancelled' && o.status !== 'converted'),
        ...(state.data.sales || []).filter((d) => d.status === 'approved' && d.invoiceable !== false),
      ],
      (o) => {
        const open = Math.max(0, n(o.total) - n(o.invoicedAmount));
        const rate = n(o.taxRate) || n(state.data.settings.taxRate) || 13;
        return open > 0 ? open - open / (1 + rate / 100) : 0;
      }
    );
    return {
      output: round2(outputTax),
      input: round2(inputTax),
      diff: round2(diff),
      burden: n(state.data.settings.taxBurdenRate) || 1,
      burdenAmount: round2(netSales * (n(state.data.settings.taxBurdenRate) || 1) / 100),
      netSales: round2(netSales),
      pendingOrderTax: round2(pendingOrderTax),
    };
  }

  function openTaxBurdenDetail() {
    const rate = n(state.data.settings.taxBurdenRate) || 1;
    const invoices = state.data.invoices.filter((i) => i.type === 'sales');
    const map = new Map();
    for (const inv of invoices) {
      const key = inv.date || '—';
      if (!map.has(key)) map.set(key, { date: key, count: 0, net: 0, tax: 0, amount: 0, nos: [] });
      const row = map.get(key);
      row.count += 1;
      row.net += n(inv.netAmount != null ? inv.netAmount : n(inv.amount) - n(inv.taxAmount));
      row.tax += n(inv.taxAmount);
      row.amount += n(inv.amount);
      row.nos.push(inv.no);
    }
    const rows = [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
    const totalNet = round2(sum(rows, (r) => r.net));
    const totalTax = round2(sum(rows, (r) => r.tax));
    const totalAmount = round2(sum(rows, (r) => r.amount));
    const totalBurden = round2(totalNet * rate / 100);
    const body = `<div class="notice"><span>应交税额 = 销项发票不含税金额 × 赋税率 ${rate}% = <b>${money(totalBurden)}</b>。按发票日期逐日汇总，共 ${rows.length} 天、${invoices.length} 张销项发票；赋税率可在「公司信息」中调整。</span></div>
      <div class="table-wrap" style="margin-top:12px"><table class="data">
        <thead><tr><th>日期</th><th class="right">发票数</th><th class="right">不含税金额</th><th class="right">销项税额</th><th class="right">价税合计</th><th class="right">应交税额 ${rate}%</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td><span class="strong">${esc(r.date)}</span><span class="sub">${esc(r.nos.slice(0, 3).join(' / '))}${r.nos.length > 3 ? ' …' : ''}</span></td><td class="num">${r.count}</td><td class="num">${money(r.net)}</td><td class="num">${money(r.tax)}</td><td class="num">${money(r.amount)}</td><td class="num strong">${money(r.net * rate / 100)}</td></tr>`).join('') || emptyTable(6, '还没有销项发票')}</tbody>
        <tfoot><tr class="table-total"><td colspan="2">合计</td><td class="num">${money(totalNet)}</td><td class="num">${money(totalTax)}</td><td class="num">${money(totalAmount)}</td><td class="num">${money(totalBurden)}</td></tr></tfoot>
      </table></div>`;
    openContentModal({ title: '应交税额计算明细', subtitle: `按发票日期汇总 · 赋税率 ${rate}%`, body, size: 'lg', footer: `<button class="btn" data-action="close-modal">关闭</button>` });
  }

  function invoicesHTML() {
    const m = state.data.metrics;
    const f = state.filters.invoices;
    const type = f.type;
    const isDocs = f.view === 'docs';
    const allRows = isDocs
      ? sortList(invoiceDocs(), 'invoiceDocs', { amount: (d) => n(d.total), date: (d) => d.date, partner: (d) => d.customerName || d.supplierName, no: (d) => d.no }).map(invoiceDocRow)
      : sortList(filteredInvoices(), 'invoices', { amount: (d) => n(d.amount), tax: (d) => n(d.taxAmount), date: (d) => d.date, partner: (d) => d.partnerName, no: (d) => d.no }).map(invoiceRow);
    const pg = paginate(allRows, 'invoices');
    const rows = pg.rows.join('');
    return `
      ${pageHead(
        '发票管理',
        '销项发票与进项发票，单据开票状态与金额实时同步',
        `<button class="btn" data-action="ocr-invoices">${icon('upload')} 批量识别</button>
         <button class="btn primary" data-action="new-invoice">${icon('plus')} 开具发票</button>`
      )}
      ${statStrip([
        ['本月开票金额', money(m.monthInvoices), ''],
        ['本月税额', money(m.monthTax), ''],
        ['待开票金额', money(pendingInvoiceAmount()), ''],
        ['发票张数', String(state.data.invoices.length), ' 张'],
      ])}
      ${(() => { const t = invoiceTaxSummary(); return `<div class="stat-strip tax-strip invoice-tax-strip">
        <div><span>累计销项税额</span><strong>${money(t.output)}</strong><small>销项发票 ${state.data.invoices.filter((i) => i.type === 'sales').length} 张</small></div>
        <div><span>累计进项税额</span><strong>${money(t.input)}</strong><small>进项发票 ${state.data.invoices.filter((i) => i.type === 'purchase').length} 张</small></div>
        <div class="${t.diff > 0 ? 'tax-positive' : t.diff < 0 ? 'tax-negative' : ''}"><span>累计税额差</span><strong>${t.diff > 0 ? '+' : ''}${money(t.diff)}</strong><small>${t.diff > 0 ? '进项大于销项，可继续开票' : t.diff < 0 ? '销项大于进项，需增加进项税额' : '进销项税额平衡'}</small></div>
        <div class="tax-due-card" data-action="tax-burden-detail" title="点击查看应交税额计算明细"><span>应交税额（赋税 ${t.burden}%）</span><strong>${money(t.burdenAmount)}</strong><small>销项不含税金额 × ${t.burden}% · 点击查看明细</small></div>
      </div>`; })()}
      ${isDocs ? '' : bulkBarHTML('invoice')}
      <section class="card">
        <div class="toolbar">
          ${seg('invoices', 'view', [['invoices', '发票记录'], ['docs', '单据开票']], f.view)}
          <span class="toolbar-hint">表头可直接筛选，条件与当前视图联动</span>
        </div>
        <div class="table-wrap">
          ${
            isDocs
              ? `<table class="data tbl-config-table" data-table="invoiceDocs">
                  <thead><tr>${sortHeader('invoiceDocs', 'no', '单据编号')}<th>类型</th>${sortHeader('invoiceDocs', 'partner', '往来单位')}${sortHeader('invoiceDocs', 'amount', '价税合计', 'right')}<th class="right">已开票</th><th class="right">未开票</th><th>开票状态</th>${sortHeader('invoiceDocs', 'date', '日期')}<th class="right">操作</th></tr>${invoiceFilterRow(true)}</thead>
                  <tbody>${rows || emptyTable(9, `还没有可开票的${type === 'sales' ? '销项' : '进项'}单据`)}</tbody>
                </table>`
              : `<table class="data tbl-config-table" data-table="invoices">
                  <thead><tr><th class="col-check"><input type="checkbox" data-bulk-all data-kind="invoice" ${bulkAllChecked('invoice') ? 'checked' : ''}></th>${sortHeader('invoices', 'no', '发票编号')}<th>类型</th>${sortHeader('invoices', 'partner', '往来单位')}<th>关联单据 / 订单</th>${sortHeader('invoices', 'amount', '价税合计', 'right')}${sortHeader('invoices', 'tax', '销项税额', 'right')}<th class="right">进项税额</th><th class="right">税负率</th>${sortHeader('invoices', 'date', '日期')}<th class="right">操作</th></tr>${invoiceFilterRow(false)}</thead>
                  <tbody>${rows || emptyTable(11, '还没有发票记录')}</tbody>
                </table>`
          }
        </div>
        ${pagerHTML('invoices', pg)}
      </section>`;
  }

  function invoiceDocRow(d) {
    const isSale = d.customerName != null;
    const kind = isSale ? 'sale' : 'purchase';
    const statusTone = d.invoiceStatus === 'full' ? 'success' : d.invoiceStatus === 'partial' ? 'info' : 'warning';
    return `<tr class="clickable" data-open-kind="${kind}" data-open-id="${d.id}">
      <td><span class="doc-no">${esc(d.no)}</span><span class="sub">${esc(d.date)}</span></td>
      <td>${badge(isSale ? '出货单' : '进货单', isSale ? 'info' : 'violet')}</td>
      <td class="strong">${esc(isSale ? d.customerName : d.supplierName)}</td>
      <td class="amount">${money(d.total)}</td>
      <td class="num">${n(d.invoicedAmount) > 0 ? money(d.invoicedAmount) : '<span class="muted">—</span>'}</td>
      <td class="num" style="color:${n(d.invoiceOpenAmount) > 0 ? 'var(--red)' : 'var(--green)'}">${money(d.invoiceOpenAmount)}</td>
      <td>${badge(d.invoiceStatusText || '未开票', statusTone)}</td>
      <td class="muted nowrap">${esc(d.date)}</td>
      <td><div class="actions">
        <button class="btn sm ghost" data-action="view-doc" data-kind="${kind}" data-id="${d.id}">详情</button>
        ${d.invoiceable ? `<button class="btn sm subtle" data-action="invoice-doc" data-kind="${kind}" data-id="${d.id}">开票</button>` : ''}
      </div></td>
    </tr>`;
  }

  function invoiceRow(i) {
    return `<tr class="clickable" data-open-kind="invoice" data-open-id="${i.id}">
      <td class="col-check"><input type="checkbox" data-bulk-toggle data-kind="invoice" data-id="${i.id}" ${state.bulk.has(bulkKey('invoice', i.id)) ? 'checked' : ''}></td>
      <td><span class="doc-no">${esc(i.no)}</span><span class="sub">票号 ${esc(i.invoiceNo)}</span></td>
      <td>${badge(i.typeText, i.type === 'purchase' ? 'teal' : 'info')}</td>
      <td class="strong">${esc(i.partnerName)}</td>
      <td>${i.billCount ? `${i.billCount} 张<span class="sub">${esc(i.billNos)}</span>` : '<span class="muted">—</span>'}${i.orderNo ? `<span class="sub">订单 ${esc(i.orderNo)}</span>` : ''}</td>
      <td class="amount">${money(i.amount)}</td>
      <td class="num">${i.type === 'sales' ? money(i.taxAmount) : '<span class="muted">—</span>'}</td>
      <td class="num">${i.type === 'purchase' ? money(i.taxAmount) : '<span class="muted">—</span>'}</td>
      <td class="num">${i.type === 'sales' && i.taxBurden != null ? `${n(i.taxBurden).toFixed(2)}%` : '<span class="muted">—</span>'}</td>
      <td class="muted nowrap">${esc(i.date)}</td>
      <td><div class="actions"><button class="btn sm ghost" data-act="view-invoice" data-action="view-invoice" data-id="${i.id}">详情</button><button class="btn sm ghost" data-act="trace-doc" data-action="trace-doc" data-kind="invoice" data-id="${i.id}" title="查看上下游关联单据">上下游</button><button class="btn sm ghost" data-act="edit-invoice" data-action="edit-invoice" data-id="${i.id}">修改</button><button class="btn sm ghost" data-act="delete-invoice" data-action="delete-invoice" data-id="${i.id}">删除</button></div></td>
    </tr>`;
  }

  /* ------------------------------------------------------------
     技术服务费月度结算（v1.8.7）
     ------------------------------------------------------------ */
  // 当月技术服务出库汇总（作为结算依据）
  function serviceDocsOfMonth(month) {
    return (state.data.sales || []).filter((s) => s.status === 'approved'
      && String(s.date).slice(0, 7) === month && n(s.serviceNet) > 0);
  }

  // 服务费抵扣：展示文案与查询
  const SVC_ALLOC_MODE = { single: '单选·全抵扣', group: '多单·总额合并算毛利', split: '多单·逐单分配成本' };
  function serviceAllocForSale(saleId) {
    for (const s of (state.data.serviceSettlements || [])) {
      const a = s.allocation;
      if (!a || !Array.isArray(a.details)) continue;
      const d = a.details.find((x) => String(x.saleId) === String(saleId));
      if (d) return { ...d, mode: a.mode, settlementId: s.id, settlementMonth: s.month, partnerName: s.partnerName, groupGrossProfit: a.groupGrossProfit, totalAmount: a.totalAmount };
    }
    return null;
  }
  function svcAllocText(a) {
    if (!a) return '';
    const label = SVC_ALLOC_MODE[a.mode] || a.mode || '';
    const cnt = (a.details || a.saleIds || []).length;
    return cnt ? label + ' · ' + cnt + ' 单' : '';
  }
  function svcAllocMiniHTML(a) {
    if (!a) return '<span class="muted">未抵扣</span>';
    const label = SVC_ALLOC_MODE[a.mode] || a.mode || '';
    const extra = a.mode === 'group'
      ? (a.groupGrossProfit != null ? ' · 整组毛利 ' + money(a.groupGrossProfit) : '')
      : (a.totalAmount != null ? ' · ' + money(a.totalAmount) : '');
    return `<span class="svc-alloc-tag">${esc(label)}</span>${extra}`;
  }

  function serviceSettlementsHTML() {
    const m = state.data.metrics || {};
    const month = m.serviceMonth || localISO().slice(0, 7);
    const list = state.data.serviceSettlements || [];
    const serviceDocs = serviceDocsOfMonth(month);
    const serviceTotal = serviceDocs.reduce((s, d) => s + n(d.serviceNet), 0);
    const settled = list.filter((x) => x.month === month);
    const settledTotal = settled.reduce((s, x) => s + n(x.amount), 0);
    const partners = (state.data.partners || []).filter((p) => (p.roles || [p.type]).includes('supplier'));
    const supplierOptions = partners.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');

    return `
      ${pageHead('服务费结算', '技术服务类出库毛利月度汇总与成本核销',
        `<button class="btn primary" data-action="new-service-settlement">${icon('plus')} 新增结算</button>`)}
      <div class="stat-strip">
        <div><span>结算月份</span><strong>${esc(month)}</strong><small>技术服务出库 ${serviceDocs.length} 单</small></div>
        <div><span>技术服务毛利</span><strong style="color:var(--primary)">${money(serviceTotal)}</strong><small>待结算</small></div>
        <div><span>已核销服务费</span><strong style="color:var(--red)">${money(settledTotal)}</strong><small>${settled.length} 笔</small></div>
        <div><span>结算后毛利</span><strong>${money(serviceTotal - settledTotal)}</strong><small>技术服务净额</small></div>
      </div>
      <div class="notice">服务费发票基本为<b>增值税普通发票</b>，<b>不能抵扣进项税额</b>。关联进货单的金额只用于核销技术服务毛利，不计入进项税；也可选择「单独填写」登记没有对应进货单的服务费。</div>
      <section class="card" style="margin-top:16px">
        <div class="card-head"><h3>当月技术服务出库明细</h3><div class="sub">结算依据 · 按单核对</div></div>
        <table class="data-table"><thead><tr><th>单据编号</th><th>客户</th><th>日期</th><th class="num">服务收入(不含税)</th><th>已抵扣</th></tr></thead>
        <tbody>${serviceDocs.length ? serviceDocs.map((d) => `<tr>
          <td><button class="link-btn" data-action="view-doc" data-kind="sale" data-id="${d.id}">${esc(d.no)}</button></td>
          <td>${esc(d.customerName || '-')}</td><td class="muted nowrap">${esc(d.date)}</td>
          <td class="num">${money(d.serviceNet)}</td><td>${svcAllocMiniHTML(serviceAllocForSale(d.id))}</td></tr>`).join('') : '<tr><td colspan="5" class="muted">当月暂无技术服务出库</td></tr>'}</tbody></table>
      </section>
      ${bulkBarHTML('settlement')}
      <section class="card" style="margin-top:16px">
        <div class="card-head"><h3>结算记录</h3><div class="sub">共 ${list.length} 笔</div></div>
        <table class="data-table"><thead><tr><th class="col-check"><input type="checkbox" data-bulk-all data-kind="settlement" ${bulkAllChecked('settlement') ? 'checked' : ''}></th><th>月份</th><th>结算公司</th><th>来源</th><th>抵扣出货单</th><th class="num">服务费金额</th><th>备注</th><th></th></tr></thead>
        <tbody>${list.length ? list.map((x) => `<tr>
          <td class="col-check"><input type="checkbox" data-bulk-toggle data-kind="settlement" data-id="${x.id}" ${state.bulk.has(bulkKey('settlement', x.id)) ? 'checked' : ''}></td>
          <td class="mono">${esc(x.month)}</td><td class="strong">${esc(x.partnerName || '-')}</td>
          <td>${x.source === 'purchase'
            ? `<button class="link-btn" data-action="view-doc" data-kind="purchase" data-id="${esc(x.sourceDocId || '')}">进货单 ${esc(x.sourceDocNo || '')}</button><span class="ocr-badge warn">普票不抵扣</span>`
            : '<span class="muted">单独填写</span>'}</td>
          <td>${svcAllocMiniHTML(x.allocation)}</td>
          <td class="num">${money(x.amount)}</td><td class="muted">${esc(x.note || '')}</td>
          <td><button class="btn sm ghost" data-action="edit-service-settlement" data-id="${x.id}" title="修改本次结算">修改</button> <button class="btn sm ghost" data-action="trace-doc" data-kind="settlement" data-id="${x.id}" title="查看上游关联单据">上下游</button> <button class="btn sm ghost" data-action="delete-service-settlement" data-id="${x.id}">删除</button></td></tr>`).join('') : '<tr><td colspan="8" class="muted">暂无结算记录</td></tr>'}</tbody></table>
      </section>`;
  }

  // v1.9.0 月度结账：每月初重算毛利与税费并归档，历史月份快照永久可查
  function fmtMonthKey(k) {
    const [y, m] = String(k || '').split('-');
    return y ? `${y}年${Number(m)}月` : '';
  }

  // v2.3.13 年度税额统计：按年份汇总已归档月份的税额，全部历史数据保留
  function taxYearSummaryHTML(list) {
    const years = new Map();
    for (const x of list || []) {
      const y = String(x.month || '').slice(0, 4);
      if (!/^\d{4}$/.test(y)) continue;
      if (!years.has(y)) years.set(y, []);
      years.get(y).push(x);
    }
    if (!years.size) return '';
    const keys = [...years.keys()].sort((a, b) => b.localeCompare(a));
    const sumOf = (rows, key) => round2(sum(rows, (r) => n(r[key])));
    return keys.map((y) => {
      const rows = [...years.get(y)].sort((a, b) => String(b.month).localeCompare(String(a.month)));
      const out = sumOf(rows, 'outputTax');
      const input = sumOf(rows, 'inputTax');
      const diff = sumOf(rows, 'taxDiff');
      const paid = sumOf(rows, 'actualTaxPaid');
      return `<section class="card tax-year-card">
        <div class="card-head"><h3>${esc(y)} 年度税额统计</h3><div class="sub">已归档 ${rows.length} 个月 · 销项 / 进项 / 税额差 / 实际扣税</div></div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>月份</th><th class="right">销项税额</th><th class="right">进项税额</th><th class="right">税额差</th><th class="right">实际扣税金额</th><th>结账时间</th></tr></thead>
          <tbody>${rows.map((x) => `<tr>
            <td class="mono strong">${esc(x.month)}</td>
            <td class="right">${money(x.outputTax)}</td>
            <td class="right">${money(x.inputTax)}</td>
            <td class="right ${n(x.taxDiff) >= 0 ? '' : 'tax-negative'}">${money(x.taxDiff)}</td>
            <td class="right">${n(x.actualTaxPaid) > 0 ? money(x.actualTaxPaid) : '<span class="muted">未填</span>'}</td>
            <td class="muted nowrap">${esc(String(x.settledAt || '').replace('T', ' ').slice(0, 16))}</td>
          </tr>`).join('')}</tbody>
          <tfoot><tr class="table-total"><td>${esc(y)} 年合计</td><td class="num">${money(out)}</td><td class="num">${money(input)}</td><td class="num">${money(diff)}</td><td class="num">${money(paid)}</td><td></td></tr></tfoot>
        </table></div>
      </section>`;
    }).join('');
  }

  function monthSettlementsHTML() {
    const list = state.data.monthSettlements || [];
    const pending = state.data.pendingSettlementMonth || '';
    const latest = list[0] || null;
    return `
      ${pageHead('月度结账', '每月初重算毛利与税费并归档，历史月份快照永久可查',
        `<button class="btn primary" data-action="new-month-settlement">${icon('plus')} 月度结账</button>`)}
      ${pending ? `<div class="notice" style="margin-bottom:14px">${icon('spark')}<span>上月 <b>${esc(fmtMonthKey(pending))}</b> 尚未结账，建议现在重算并归档毛利与税费。<button class="btn sm primary" style="margin-left:10px" data-action="new-month-settlement" data-month="${esc(pending)}">立即结算</button></span></div>` : ''}
      ${latest ? `
      <div class="stat-strip">
        <div><span>${esc(latest.label)} · 销售额</span><strong>${money(latest.salesTotal)}</strong><small>毛利 ${money(latest.grossProfit)}（${n(latest.grossMargin).toFixed(1)}%）</small></div>
        <div><span>销项税额</span><strong>${money(latest.outputTax)}</strong><small>按已开发票</small></div>
        <div><span>进项税额</span><strong>${money(latest.inputTax)}</strong><small>服务费普票不抵扣</small></div>
        <div><span>税额差</span><strong class="${n(latest.taxDiff) >= 0 ? '' : 'tax-negative'}">${money(latest.taxDiff)}</strong><small>进项 − 销项</small></div>
      </div>` : ''}
      ${taxYearSummaryHTML(list)}
      <section class="card" style="margin-top:16px">
        <div class="card-head"><h3>历史月度快照</h3><div class="sub">共 ${list.length} 期 · 已归档月份数据固定可查，不受后续重算影响</div></div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>月份</th><th class="right">销售额</th><th class="right">商品毛利</th><th class="right">服务毛利</th><th class="right">毛利合计</th><th class="right">毛利率</th><th class="right">销项税</th><th class="right">进项税</th><th class="right">税额差</th><th class="right">实际扣税</th><th>结账时间</th><th class="right">操作</th></tr></thead>
          <tbody>${list.length ? list.map((x) => `<tr>
            <td class="mono strong">${esc(x.month)}</td>
            <td class="right">${money(x.salesTotal)}</td>
            <td class="right">${money(x.goodsGrossProfit)}</td>
            <td class="right">${money(x.serviceGrossProfit)}</td>
            <td class="right"><b>${money(x.grossProfit)}</b></td>
            <td class="right">${n(x.grossMargin).toFixed(1)}%</td>
            <td class="right">${money(x.outputTax)}</td>
            <td class="right">${money(x.inputTax)}</td>
            <td class="right ${n(x.taxDiff) >= 0 ? '' : 'tax-negative'}">${money(x.taxDiff)}</td>
            <td class="right">${n(x.actualTaxPaid) > 0 ? money(x.actualTaxPaid) : '<span class="muted">—</span>'}</td>
            <td class="muted nowrap">${esc(String(x.settledAt || '').replace('T', ' ').slice(0, 16))}</td>
            <td class="right"><button class="btn sm ghost" data-action="view-month-settlement" data-id="${esc(x.id)}">明细</button> <button class="btn sm ghost" data-action="delete-month-settlement" data-id="${esc(x.id)}">撤销</button></td>
          </tr>`).join('') : '<tr><td colspan="12" class="muted">还没有月度结账记录，点击右上角「月度结账」开始</td></tr>'}</tbody>
        </table></div>
      </section>`;
  }

  function prevMonthKey() {
    const d = new Date();
    const p = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    return `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}`;
  }

  function openMonthSettlementForm(month) {
    const def = month || state.data.pendingSettlementMonth || prevMonthKey();
    const body = `
      <div class="form-grid">
        <div class="field"><label>结算月份 <em>*</em></label><input name="month" type="month" value="${esc(def)}" required>
          <p class="field-hint">选择要结账的月份；可补算历史任意月份。</p></div>
        <div class="field"><label>成本重算</label>
          <label class="check" style="display:flex;align-items:center;gap:8px;height:38px"><input type="checkbox" name="recalcCost" checked> 结账前按最新进货价重算该月出库成本</label></div>
        <div class="field"><label>实际税务扣税金额（可选）</label>
          <input name="actualTaxPaid" type="number" min="0" step="0.01" placeholder="可留空">
          <p class="field-hint">实际交给税务局的金额，可留空；只作记录，不影响销项/进项/税额差。已结账后也能在明细里补填。</p></div>
        <div class="field span2"><div class="notice">${icon('spark')}<span>结账会按该月发票重新计算销项税、进项税并生成快照归档，<b>本月税额不累计上月</b>。<b>已归档月份需先撤销才能重算</b>；历史快照与税额永久保留可查。</span></div></div>
      </div>`;
    openFormInTab({
      title: '月度结账',
      subtitle: '重算该月毛利与税费并归档快照',
      body,
      formAttrs: 'data-form="month-settle"',
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 开始结账</button>`,
    });
  }

  async function submitMonthSettle(form) {
    const month = form.elements.month.value;
    if (!month) throw new Error('请选择结算月份');
    const recalcCost = form.elements.recalcCost ? form.elements.recalcCost.checked : true;
    const actualTaxPaid = form.elements.actualTaxPaid ? form.elements.actualTaxPaid.value : '';
    const rec = await api('/api/month-settlements', { method: 'POST', body: { month, recalcCost, actualTaxPaid } });
    closeModal();
    toast(`${rec.label || month} 已结账归档${rec.recalcCount ? `（重算 ${rec.recalcCount} 张单据成本）` : ''}`);
    await refreshData();
  }

  function openMonthSettlementDetail(id) {
    const x = (state.data.monthSettlements || []).find((s) => s.id === id);
    if (!x) return;
    const row = (label, val, cls = '') => `<tr><td>${esc(label)}</td><td class="right ${cls}">${val}</td></tr>`;
    const body = `
      <div class="table-wrap"><table class="data doc-lines">
        <thead><tr><th>项目</th><th class="right">金额</th></tr></thead>
        <tbody>
          ${row('销售额（含税）', money(x.salesTotal))}
          ${row('采购额（含税）', money(x.purchaseTotal))}
          ${row('销售额（不含税）', money(x.netSales))}
          ${row('商品毛利', money(x.goodsGrossProfit))}
          ${row('技术服务毛利', money(x.serviceGrossProfit))}
          ${row('毛利合计', money(x.grossProfit), 'strong')}
          ${row('已结算服务费', money(x.settledServiceFee))}
          ${row('综合毛利', money(x.comprehensiveGrossProfit), 'strong')}
          ${row('毛利率', `${n(x.grossMargin).toFixed(1)}%`)}
          ${row('销项税额', money(x.outputTax))}
          ${row('进项税额', money(x.inputTax))}
          ${row('税额差（进项−销项）', money(x.taxDiff), n(x.taxDiff) >= 0 ? '' : 'tax-negative')}
          ${row('实际税务扣税金额', n(x.actualTaxPaid) > 0 ? money(x.actualTaxPaid) : '<span class="muted">未填</span>')}
        </tbody>
      </table></div>
      <div class="doc-summary" style="margin-top:12px"><table>
        <tr><td>单据数</td><td>出库 ${x.salesCount || 0} / 进货 ${x.purchaseCount || 0} / 发票 ${x.invoiceCount || 0}</td></tr>
        <tr><td>重算单据</td><td>${x.recalcCount || 0} 张</td></tr>
        <tr><td>结账时间</td><td>${esc(String(x.settledAt || '').replace('T', ' ').slice(0, 16))}${x.settledBy ? ' · ' + esc(x.settledBy) : ''}</td></tr>
      </table></div>`;
    openContentModal({
      title: `${x.label || x.month} 月度快照`,
      subtitle: '已归档 · 税额数据固定；实际扣税金额可补填',
      body,
      footer: `<button class="btn" data-action="close-modal">关闭</button>
        <button class="btn primary" data-action="edit-month-tax" data-id="${esc(x.id)}">${icon('edit')} ${n(x.actualTaxPaid) > 0 ? '修改实际扣税' : '补填实际扣税'}</button>`,
    });
  }

  function openMonthTaxForm(id) {
    const x = (state.data.monthSettlements || []).find((s) => s.id === id);
    if (!x) return toast('结算记录不存在', 'error');
    openFormModal({
      title: '实际税务扣税金额',
      subtitle: `${x.label || x.month} · 只影响记录，不改动已归档税额`,
      size: 'sm',
      body: `<div class="form-grid">
        <div class="field span2"><label>实际扣税金额（元）</label>
          <input name="actualTaxPaid" type="number" min="0" step="0.01" value="${n(x.actualTaxPaid) > 0 ? n(x.actualTaxPaid) : ''}" placeholder="可留空，留空表示 0"></div>
        <div class="field span2"><div class="notice">${icon('spark')}<span>这里填写实际交给税务局的金额。销项税、进项税和税额差仍按该月发票计算，<b>不会改变</b>；此金额只用于年底统一税务统计。</span></div></div>
      </div>`,
      formAttrs: `data-form="month-tax" data-id="${esc(x.id)}"`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 保存</button>`,
    });
  }

  async function submitMonthTax(form) {
    const id = form.dataset.id;
    const actualTaxPaid = form.elements.actualTaxPaid ? form.elements.actualTaxPaid.value : '';
    await api(`/api/month-settlements/${encodeURIComponent(id)}`, { method: 'PATCH', body: { actualTaxPaid } });
    closeModal();
    toast('实际扣税金额已保存');
    await refreshData();
    const x = (state.data.monthSettlements || []).find((s) => s.id === id);
    if (x) openMonthSettlementDetail(id);
  }

  async function deleteMonthSettlement(id) {
    const x = (state.data.monthSettlements || []).find((s) => s.id === id);
    const ok = await confirmDialog({
      title: '撤销月度结账',
      message: `撤销 ${x ? (x.label || x.month) : ''} 的结账归档？撤销后该月可重新结算。`,
      confirmText: '撤销', danger: true,
    });
    if (!ok) return;
    await api(`/api/month-settlements/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast('月度结账已撤销');
    await refreshData();
  }

  function purchaseDocOptionsForSettlement(supplierId, selected = '') {
    const list = (state.data.purchases || [])
      .filter((p) => p.supplierId === supplierId && p.status === 'approved' && (!p.noTaxDeduct || p.id === selected))
      .sort((a, b) => b.date.localeCompare(a.date) || b.no.localeCompare(a.no));
    return `<option value="">请选择进货单</option>${list
      .map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.no)} · ${esc(p.date)} · ${money(p.total)}</option>`)
      .join('')}`;
  }

  function openServiceSettlementForm(record = null) {
    const edit = !!record;
    const m = state.data.metrics || {};
    const month = edit ? record.month : (m.serviceMonth || localISO().slice(0, 7));
    const source = edit ? (record.source || 'manual') : 'purchase';
    const partnerId = edit ? record.partnerId : '';
    const sourceDocId = edit ? (record.sourceDocId || '') : '';
    openFormInTab({
      title: edit ? `修改服务费结算 · ${record.month}` : '新增服务费结算',
      subtitle: '关联进货单或单独登记 · 普票不抵扣进项税',
      body: `<div class="form-grid settings-form">
        <div class="field"><label>结算月份 <em>*</em></label><input name="month" type="month" value="${esc(month)}" required></div>
        <div class="field"><label>结算来源 <em>*</em></label>
          <select name="source" data-settle-source>
            <option value="purchase" ${source === 'purchase' ? 'selected' : ''}>关联进货单（按普票，不抵扣）</option>
            <option value="manual" ${source === 'manual' ? 'selected' : ''}>单独填写服务费</option>
          </select></div>
        <div class="field"><label>结算公司 <em>*</em></label>
          <select name="partnerId" data-settle-partner required>${partnerOptions('supplier', partnerId)}</select></div>
        <div class="field" data-settle-purchase-field><label>进货单 <em>*</em></label>
          <select name="sourceDocId" data-settle-doc><option value="">请先选择结算公司</option></select>
          <p class="field-hint">仅显示该公司已审核、未用于服务费结算的进货单。</p></div>
        <div class="field"><label>服务费金额 <em>*</em></label>
          <input name="amount" type="number" min="0.01" step="0.01" value="${edit ? Number(record.amount || 0).toFixed(2) : ''}" placeholder="关联进货单时自动带出，可修改" required></div>
        <div class="field span2"><label>抵扣出货单 <span class="field-hint-inline">服务费成本归集到哪些出货单</span></label>
          <div class="svc-alloc-row">
            <button type="button" class="btn sm subtle" data-action="pick-service-allocation">${icon('search')} 选择出货单</button>
            <span class="svc-alloc-summary" data-alloc-summary>${esc(svcAllocText(record && record.allocation))}</span>
          </div>
          <input type="hidden" name="allocation" value="${esc(JSON.stringify(record && record.allocation || null))}">
          <p class="field-hint">单选=全额抵扣；多单须为同一客户，可选「总额合并算毛利」或「逐单分配成本」。只能抵扣已审核、有技术服务收入的出货单。</p></div>
        <div class="field span2"><label>备注</label><input name="note" value="${esc(edit ? record.note || '' : '')}" placeholder="选填，例如结算单号、服务内容"></div>
      </div>
      <div class="notice">服务费按<b>增值税普通发票</b>处理：关联进货单后该单税额<b>不计入进项税抵扣</b>，金额只用于核销技术服务毛利。单独填写适用于没有对应进货单的服务费。</div>`,
      footer: `<button type="button" class="btn" data-action="close-tab-form">取消</button><button type="submit" class="btn primary">${edit ? '保存修改' : '保存结算'}</button>`,
    });
    const form = activeForm();
    if (!form) return;
    const sourceSel = form.querySelector('[data-settle-source]');
    const partnerSel = form.querySelector('[data-settle-partner]');
    const docSel = form.querySelector('[data-settle-doc]');
    const purchaseField = form.querySelector('[data-settle-purchase-field]');
    const amountInput = form.elements.amount;
    const syncFields = () => {
      const isPurchase = sourceSel && sourceSel.value === 'purchase';
      if (purchaseField) purchaseField.style.display = isPurchase ? '' : 'none';
      if (docSel) docSel.required = !!isPurchase;
      if (isPurchase && docSel && partnerSel) {
        docSel.innerHTML = purchaseDocOptionsForSettlement(partnerSel.value, sourceDocId);
      }
    };
    if (sourceSel) sourceSel.onchange = syncFields;
    if (partnerSel) {
      partnerSel.onchange = () => {
        if (docSel) docSel.innerHTML = purchaseDocOptionsForSettlement(partnerSel.value);
        if (amountInput) amountInput.value = '';
      };
    }
    if (docSel) {
      docSel.onchange = () => {
        const doc = (state.data.purchases || []).find((p) => p.id === docSel.value);
        if (doc && amountInput) {
          amountInput.value = Number(doc.total || 0).toFixed(2);
          const note = form.elements.note;
          if (note && !note.value) note.value = `服务费结算 · ${doc.no}`;
        }
      };
    }
    syncFields();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const body = {
          month: form.elements.month.value,
          source: sourceSel ? sourceSel.value : 'manual',
          partnerId: form.elements.partnerId.value,
          sourceDocId: sourceSel && sourceSel.value === 'purchase' ? form.elements.sourceDocId.value : '',
          amount: form.elements.amount.value,
          note: form.elements.note.value,
          allocation: (() => {
            try { return JSON.parse(form.elements.allocation.value || 'null'); }
            catch (_) { return null; }
          })(),
        };
        if (edit) await api(`/api/service-settlements/${encodeURIComponent(record.id)}`, { method: 'PATCH', body });
        else await api('/api/service-settlements', { method: 'POST', body });
        closeModal();
        toast(edit ? '服务费结算已修改' : '服务费结算已登记（普票，不抵扣进项税）');
        await refreshData();
      } catch (err) {
        if (btn) btn.disabled = false;
        toast(err.message || '保存失败', 'error');
      }
    };
  }

  /* 服务费结算：选择抵扣出货单（搜索 / 单选 / 多单整组 / 逐单分配） */
  function openServiceAllocationPicker(form) {
    if (!form) return;
    const fee = n(form.elements.amount && form.elements.amount.value);
    if (!(fee > 0)) return toast('请先填写服务费金额，再选择抵扣出货单', 'error');
    let current = null;
    try { current = JSON.parse((form.elements.allocation && form.elements.allocation.value) || 'null'); } catch (_) {}
    const candidates = (state.data.sales || [])
      .filter((s) => s.status === 'approved' && n(s.serviceNet) > 0)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.no).localeCompare(String(a.no)));
    const initMode = (current && current.mode) || 'single';
    const picked = new Set(((current && (current.details || current.saleIds)) || []).map((x) => String(x.saleId || x)));
    const manualAmounts = {};
    if (current && current.mode === 'split') {
      (current.details || []).forEach((d) => { manualAmounts[String(d.saleId)] = d.amount; });
    }
    const rowsHTML = candidates.length ? candidates.map((d) => {
      const key = [d.no, d.customerName, d.date, (d.lines || []).map((l) => l.itemName).join(' ')].join(' ').toLowerCase();
      return `<label class="svc-pick-item" data-key="${esc(key)}">
        <input type="checkbox" data-alloc-check value="${esc(d.id)}" ${picked.has(String(d.id)) ? 'checked' : ''}>
        <span class="svc-pick-main"><b>${esc(d.no)}</b><em>${esc(d.customerName || '-')} · ${esc(d.date)} · 服务收入 ${money(d.serviceNet)}</em></span>
        <input type="number" class="svc-pick-amt" data-alloc-amt data-id="${esc(d.id)}" min="0" step="0.01" placeholder="抵扣金额">
      </label>`;
    }).join('') : '<div class="bill-empty">暂无可抵扣的已审核技术服务出库单</div>';

    openFormModal({
      title: '选择抵扣出货单',
      subtitle: '服务费 ' + money(fee) + ' · 可搜索单号 / 客户 / 日期',
      size: 'xl',
      body: `<div class="svc-pick">
        <div class="svc-pick-modes">
          <label><input type="radio" name="allocMode" value="single" ${initMode === 'single' ? 'checked' : ''}> 单选 · 全抵扣</label>
          <label><input type="radio" name="allocMode" value="group" ${initMode === 'group' ? 'checked' : ''}> 多单 · 总额合并算毛利</label>
          <label><input type="radio" name="allocMode" value="split" ${initMode === 'split' ? 'checked' : ''}> 多单 · 逐单分配成本</label>
        </div>
        <div class="svc-pick-search"><input type="search" data-alloc-search placeholder="搜索单号、客户、日期或商品" autocomplete="off"></div>
        <div class="svc-pick-list" data-alloc-list>${rowsHTML}</div>
        <div class="svc-pick-foot"><span data-alloc-stat></span><span>服务费 ${money(fee)}</span></div>
        <p class="field-hint">多单必须为同一客户；逐单分配时每单金额不能超过该单服务收入，合计必须等于服务费金额。</p>
      </div>`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="button" class="btn primary" data-alloc-confirm>确定</button>`,
      nested: true,
    });
    const forms = $$('#modalRoot form');
    const dlg = forms.length ? forms[forms.length - 1] : null;
    if (!dlg) return;
    dlg.onsubmit = (e) => e.preventDefault();
    const modeOf = () => { const r = $('input[name="allocMode"]:checked', dlg); return r ? r.value : 'single'; };
    const search = $('[data-alloc-search]', dlg);
    const stat = $('[data-alloc-stat]', dlg);
    const pickedDocs = () => $$('[data-alloc-check]:checked', dlg)
      .map((x) => (state.data.sales || []).find((s) => String(s.id) === x.value))
      .filter(Boolean);
    const amtEl = (id) => $$('[data-alloc-amt]', dlg).find((x) => String(x.dataset.id) === String(id));
    const paint = () => {
      const m = modeOf();
      $$('.svc-pick-item', dlg).forEach((row) => {
        const cb = $('[data-alloc-check]', row);
        const amt = $('[data-alloc-amt]', row);
        if (amt) amt.style.display = (m === 'split' && cb.checked) ? '' : 'none';
      });
      const docs = pickedDocs();
      if (stat) stat.textContent = '已选 ' + docs.length + ' 单 · 服务收入合计 ' + money(docs.reduce((s, d) => s + n(d.serviceNet), 0));
    };
    const fillAmounts = () => {
      const docs = pickedDocs();
      const total = docs.reduce((s, d) => s + n(d.serviceNet), 0);
      let left = fee;
      docs.forEach((d, i) => {
        const el = amtEl(d.id);
        if (!el) return;
        if (manualAmounts[String(d.id)] != null && n(manualAmounts[String(d.id)]) > 0) {
          el.value = Number(manualAmounts[String(d.id)]).toFixed(2);
          left -= n(el.value);
        } else {
          const v = i === docs.length - 1 ? left : Math.min(left, fee * n(d.serviceNet) / (total || 1));
          el.value = Math.max(0, v).toFixed(2);
          left -= Math.max(0, v);
        }
      });
      paint();
    };
    if (search) search.oninput = () => {
      const q = String(search.value || '').trim().toLowerCase();
      $$('.svc-pick-item', dlg).forEach((row) => { row.style.display = (!q || String(row.dataset.key || '').includes(q)) ? '' : 'none'; });
    };
    $$('input[name="allocMode"]', dlg).forEach((r) => {
      r.onchange = () => {
        picked.clear();
        $$('[data-alloc-check]', dlg).forEach((x) => { x.checked = false; });
        fillAmounts();
      };
    });
    $$('[data-alloc-check]', dlg).forEach((cb) => {
      cb.onchange = () => {
        const m = modeOf();
        if (m === 'single' && cb.checked) $$('[data-alloc-check]', dlg).forEach((x) => { if (x !== cb) x.checked = false; });
        if (m !== 'single' && cb.checked) {
          const docs = pickedDocs();
          const cust = String((docs[0] || {}).customerId || '');
          $$('[data-alloc-check]', dlg).forEach((x) => {
            if (!x.checked) return;
            const d = (state.data.sales || []).find((s) => String(s.id) === x.value);
            if (String((d || {}).customerId || '') !== cust) {
              x.checked = false;
              toast('多单抵扣只能选择同一客户的出货单', 'error');
            }
          });
        }
        fillAmounts();
      };
    });
    const confirm = $('[data-alloc-confirm]', dlg);
    if (confirm) confirm.onclick = () => {
      const m = modeOf();
      const docs = pickedDocs();
      const ids = docs.map((d) => String(d.id));
      if (!ids.length) return toast('请至少选择一张出货单', 'error');
      if (m === 'single' && ids.length !== 1) return toast('单选全抵扣只能选一张出货单', 'error');
      if (m !== 'single' && ids.length < 2) return toast('多单抵扣至少选择两张出货单', 'error');
      if (m !== 'single' && new Set(docs.map((d) => String(d.customerId || ''))).size !== 1) return toast('多单抵扣必须是同一客户', 'error');
      if (m === 'single' && fee > n(docs[0].serviceNet) + 0.009) return toast('服务费超过该单服务收入 ' + money(docs[0].serviceNet), 'error');
      const amounts = {};
      let sum = 0;
      if (m === 'split') {
        for (const d of docs) {
          const el = amtEl(d.id);
          const v = n(el && el.value);
          if (!(v > 0)) return toast('请为 ' + d.no + ' 填写抵扣金额', 'error');
          if (v > n(d.serviceNet) + 0.009) return toast(d.no + ' 抵扣金额不能超过服务收入 ' + money(d.serviceNet), 'error');
          amounts[String(d.id)] = v;
          sum += v;
        }
        if (Math.abs(sum - fee) > 0.009) return toast('逐单分配合计 ' + money(sum) + ' 与服务费 ' + money(fee) + ' 不一致', 'error');
      }
      const first = docs[0];
      const alloc = { mode: m, saleIds: ids, amounts, customerId: String(first.customerId || ''), customerName: first.customerName || '' };
      form.elements.allocation.value = JSON.stringify(alloc);
      const summary = $('[data-alloc-summary]', form);
      if (summary) summary.textContent = svcAllocText(alloc);
      closeModal();
      toast('已选择 ' + ids.length + ' 张出货单');
    };
    fillAmounts();
  }

  async function deleteServiceSettlement(id) {
    const ok = await confirmDialog({
      title: '删除结算记录', message: '删除后该笔服务费成本将不再计入综合毛利，确定删除吗？',
      confirmText: '删除', danger: true,
    });
    if (!ok) return;
    await api(`/api/service-settlements/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast('结算记录已删除');
    await refreshData();
  }

  /* ------------------------------------------------------------
     商品 / 往来单位
     ------------------------------------------------------------ */
  function itemsHTML() {
    const f = state.filters.items;
    const cats = Array.from(new Set(state.data.items.map((i) => i.category).filter(Boolean))).sort();
    const q = f.q.toLowerCase();
    const list = state.data.items
      .filter(
        (i) =>
          (f.mode === 'all' || i.warning) &&
          (f.cat === 'all' || i.category === f.cat) &&
          (f.stockState === 'all' ||
            (f.stockState === 'none'
              ? i.manageStock === false
              : f.stockState === 'out'
                ? i.manageStock !== false && n(i.stock) <= 0
                : f.stockState === 'low'
                  ? i.manageStock !== false && i.warning
                  : i.manageStock !== false && !i.warning && n(i.stock) > 0)) &&
          ((f.valueMin || '') === '' || n(i.stockValue) >= n(f.valueMin)) &&
          ((f.valueMax || '') === '' || n(i.stockValue) <= n(f.valueMax)) &&
          (!q || matchText([i.name, i.code, i.spec, i.category], q))
      )
      .sort((a, b) => n(b.stockValue) - n(a.stockValue));
    const pg = paginate(list, 'items');
    const m = state.data.metrics;
    return `
      ${pageHead(
        '商品与库存',
        '商品资料、实时库存与安全库存预警',
        `<button class="btn" data-action="open-import" data-kind="items">${icon('upload')} 一键录入</button>
         <button class="btn" data-action="adjust-stock">${icon('refresh')} 库存调整</button>
         <button class="btn primary" data-action="new-item">${icon('plus')} 新增商品</button>`
      )}
      ${statStrip([
        ['商品数量', String(m.itemCount), ' 个'],
        ['库存总量', qtyText(m.totalStockQty), ' 件'],
        ['库存金额', money(m.stockValue), ''],
        ['预警商品', String(m.lowStockCount), ' 个'],
      ])}
      <section class="card">
        <div class="toolbar">
          ${seg('items', 'mode', [['all', '全部商品'], ['low', '仅看预警']], f.mode)}
          ${searchBox('items', '搜索商品名称、编码、规格')}
        </div>
        <div class="table-wrap">
          <table class="data tbl-config-table" data-table="items">
            <thead><tr><th>商品</th><th data-head-filter="cat"><span class="th-line">分类</span></th><th data-head-filter="stock"><span class="th-line">库存</span></th><th>安全库存</th><th>进价</th><th>售价</th><th data-head-filter="value"><span class="th-line">库存金额</span></th><th>状态</th><th class="right">操作</th></tr></thead>
            <tbody>${pg.rows.map(itemRow).join('') || emptyTable(9, state.data.items.length ? '没有符合条件的商品' : '还没有商品，点击右上角「新增商品」建立商品资料')}</tbody>
          </table>
        </div>
        ${pagerHTML('items', pg)}
      </section>`;
  }

  function itemRow(i) {
    return `<tr class="clickable" data-action="edit-item" data-id="${i.id}">
      <td><span class="strong">${hl(i.name, 'items')}</span><span class="sub">${hl(i.code, 'items')} · ${hl(i.spec || '无规格', 'items')}</span></td>
      <td>${hl(i.category || '未分类', 'items')}<span class="sub">单位：${hl(i.unit, 'items')}</span></td>
      <td><span class="strong num" style="${i.warning ? 'color:var(--red)' : ''}">${i.manageStock === false ? '—' : qtyText(i.stock)}</span> <span class="muted tiny">${i.manageStock === false ? '不管理' : esc(i.unit)}</span></td>
      <td class="num muted">${i.manageStock === false ? '—' : qtyText(i.safetyStock)}</td>
      <td class="num">${money(i.purchasePrice)}</td>
      <td class="num">${money(i.salePrice)}<span class="sub">税率 ${n(i.taxRate)}%</span></td>
      <td class="amount">${i.manageStock === false ? '—' : money(i.stockValue)}</td>
      <td>${badge(i.stockStatus, i.manageStock === false ? 'neutral' : i.warning ? 'danger' : 'success')}</td>
      <td><div class="actions">
        ${i.manageStock === false ? '' : `<button class="btn sm ghost" data-act="adjust-stock" data-action="adjust-stock" data-id="${i.id}">调整</button>`}
        <button class="btn sm ghost" data-act="edit-item" data-action="edit-item" data-id="${i.id}">编辑</button>
      </div></td>
    </tr>`;
  }

  function partnerInType(p, type) {
    return (Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type]).includes(type);
  }

  function partnersHTML() {
    const f = state.filters.partners;
    const q = f.q.toLowerCase();
    const list = state.data.partners
      .filter((p) => partnerInType(p, f.type) && (!q || matchText([p.name, p.code, p.contact, p.phone, p.city], q)))
      .sort((a, b) => a.code.localeCompare(b.code));
    const pg = paginate(list, 'partners');
    return `
      ${pageHead(
        '往来单位',
        '客户与供应商档案、信用额度与往来余额',
        `<button class="btn" data-action="open-import" data-kind="partners">${icon('upload')} 一键录入</button>
         <button class="btn primary" data-action="new-partner">${icon('plus')} 新增往来单位</button>`
      )}
      ${statStrip([
        ['客户数量', String(state.data.metrics.customerCount), ' 家'],
        ['供应商数量', String(state.data.metrics.supplierCount), ' 家'],
        ['应收账款', money(state.data.metrics.receivable), ''],
        ['应付账款', money(state.data.metrics.payable), ''],
      ])}
      <section class="card">
        <div class="toolbar">
          ${seg('partners', 'type', [['customer', '客户'], ['supplier', '供应商']], f.type)}
          ${searchBox('partners', '搜索名称、联系人、电话')}
        </div>
        <div class="table-wrap">
          <table class="data tbl-config-table" data-table="partners">
            <thead><tr><th>单位名称</th><th>联系人</th><th>电话</th><th>城市 / 地址</th><th>${f.type === 'customer' ? '应收余额' : '应付余额'}</th><th>信用额度</th><th class="right">操作</th></tr></thead>
            <tbody>${pg.rows.map((p) => partnerRow(p, f.type)).join('') || emptyTable(7, state.data.partners.filter((p) => partnerInType(p, f.type)).length ? '没有符合条件的往来单位' : `还没有${f.type === 'customer' ? '客户' : '供应商'}，点击右上角「新增往来单位」建立档案`)}</tbody>
          </table>
        </div>
        ${pagerHTML('partners', pg)}
      </section>`;
  }

  function partnerRow(p, type) {
    return `<tr class="clickable" data-action="edit-partner" data-id="${p.id}">
      <td><span class="strong">${hl(p.name, 'partners')}</span><span class="sub">${hl(p.code, 'partners')} · ${esc(p.typeText)}</span></td>
      <td>${hl(p.contact || '—', 'partners')}</td>
      <td class="num">${hl(p.phone || '—', 'partners')}</td>
      <td>${hl(p.city || '—', 'partners')}<span class="sub">${hl(p.address || '', 'partners')}</span></td>
      <td class="amount" style="color:${type === 'customer' ? 'var(--amber)' : 'var(--red)'}">${money(type === 'customer' ? p.receivable : p.payable)}</td>
      <td class="num">${p.creditLimit ? money(p.creditLimit) : '<span class="muted">未设置</span>'}</td>
      <td><div class="actions"><button class="btn sm ghost" data-act="edit-partner" data-action="edit-partner" data-id="${p.id}">编辑</button><button class="btn sm ghost" data-act="delete-partner" data-action="delete-partner" data-id="${p.id}" ${p.canDelete ? '' : 'disabled title="已有业务数据，不能删除"'}>删除</button></div></td>
    </tr>`;
  }

  /* ------------------------------------------------------------
     系统设置 / 数据恢复
     ------------------------------------------------------------ */
  function fileSize(bytes) {
    const n0 = Number(bytes) || 0;
    if (n0 >= 1024 * 1024) return `${(n0 / 1024 / 1024).toFixed(1)} MB`;
    if (n0 >= 1024) return `${(n0 / 1024).toFixed(1)} KB`;
    return `${n0} B`;
  }

  function backupCounts(b) {
    const c = (b && b.counts) || {};
    return `商品 ${c.items || 0} · 单位 ${c.partners || 0} · 单据 ${c.orders || 0}`;
  }

  const CONTACT = {
    name: '钉我进销存',
    phone: '',
    wechat: '',
    qr: '',
  };

  function settingsHTML() {
    const sec = state.settingsSection || 'company';
    const tabs = Object.entries(SETTINGS_SECTIONS)
      .map(
        ([key, meta]) =>
          `<a class="settings-tab ${key === sec ? 'on' : ''}" href="#/settings/${key}">${icon(meta.icon)}<span>${meta.label}</span></a>`
      )
      .join('');
    const render = {
      company: settingsCompanyHTML,
      funds: settingsFundsHTML,
      warehouse: settingsWarehouseHTML,
      team: settingsTeamHTML,
      contract: settingsContractHTML,
      ai: settingsAiHTML,
      wecom: settingsBotHTML,
      backup: settingsBackupHTML,
      security: settingsSecurityHTML,
      contact: settingsContactHTML,
    }[sec] || settingsCompanyHTML;
    if (sec === 'team' && state._staffSection !== 'team') {
      state._staffSection = 'team';
      setTimeout(loadStaff, 0);
    } else if (sec !== 'team') state._staffSection = '';
    if (sec === 'ai') setTimeout(loadAiCallLogs, 0);
    if (sec === 'wecom' && !state.botConfig) setTimeout(loadBotConfig, 0);
    if (sec === 'security' && state.cloudMode) {
      setTimeout(loadWechatBinding, 0);
      setTimeout(loadAccountEmail, 0);
    }
    return `<div class="settings-tabs">${tabs}</div>${render()}`;
  }

  function settingsCompanyHTML() {
    const s = state.data.settings || {};
    return `
      ${pageHead(
        '公司信息',
        '公司资料、资金管理账户与仓库都在这里维护；保存后顶部导航与单据抬头会同步更新',
        `<button class="btn primary" data-action="save-settings">${icon('check')} 保存公司信息</button>`
      )}
      <form data-form="settings" data-section="company" id="settingsForm">
        <section class="card">
          <div class="card-head"><div><h3>基本资料</h3><p>公司名称会显示在系统顶部、单据抬头与合同页眉</p></div></div>
          <div class="card-body">
            <div class="form-grid settings-form">
              <div class="field span2"><label>公司名称 <em>*</em></label><input name="companyName" value="${esc(s.companyName || '')}" placeholder="例如：某某科技有限公司" required></div>
              <div class="field"><label>简称</label><input name="shortName" value="${esc(s.shortName || '')}" placeholder="例如：钉我智能"></div>
              <div class="field"><label>税号</label><input name="taxNo" value="${esc(s.taxNo || '')}" placeholder="纳税人识别号"></div>
              <div class="field"><label>电话</label><input name="phone" value="${esc(s.phone || '')}" placeholder="公司电话"></div>
              <div class="field"><label>法人</label><input name="legalPerson" value="${esc(s.legalPerson || '')}" placeholder="法定代表人"></div>
              <div class="field span2"><label>地址</label><input name="address" value="${esc(s.address || '')}" placeholder="公司注册地址或经营地址"></div>
              <div class="field"><label>开户行</label><input name="bank" value="${esc(s.bank || '')}" placeholder="开户银行"></div>
              <div class="field"><label>银行账号</label><input name="bankAccount" value="${esc(s.bankAccount || '')}" placeholder="银行账号"></div>
              <div class="field"><label>默认税率 %</label><input name="taxRate" type="number" min="0" max="100" step="0.01" value="${n(s.taxRate) || 13}"></div>
              <div class="field"><label>税赋率 %</label><input name="taxBurdenRate" type="number" min="0" max="100" step="0.01" value="${n(s.taxBurdenRate) || 1}"></div>
            </div>
          </div>
        </section>
      </form>
      <div class="settings-master-stack">
        ${settingsFundsSectionHTML()}
        ${settingsWarehouseSectionHTML()}
      </div>`;
  }

  /* ------------------------------------------------------------
     资金账户 / 仓库主数据（公司信息页与侧栏子项共用同一区块）
     ------------------------------------------------------------ */
  function masterFundAccounts() {
    return (state.data && state.data.settings && state.data.settings.fundAccounts) || [];
  }

  function fundAccountRowsHTML() {
    const list = masterFundAccounts();
    if (!list.length) {
      return `<div class="master-empty">还没有维护收款账户。新增银行、支付宝、微信等账户后，登记收付款单即可直接选择，账户信息不再写死在单据里。</div>`;
    }
    return `<div class="table-wrap"><table class="data master-table">
      <thead><tr><th>账户名称</th><th>类型</th><th>账号 / 尾号</th><th>开户行 / 收款人</th><th>关联单据</th><th class="right">操作</th></tr></thead>
      <tbody>${list.map((a) => `<tr>
        <td><span class="strong">${esc(a.name)}</span>${a.isDefault ? '<span class="m-tag default">默认</span>' : ''}${a.remark ? `<span class="sub">${esc(a.remark)}</span>` : ''}</td>
        <td><span class="m-tag">${esc(a.type || '银行')}</span></td>
        <td class="num">${esc(a.accountNo || '—')}</td>
        <td>${esc(a.bankName || a.holder || '—')}</td>
        <td>${n(a.usedCount) ? `<span class="m-used">已关联 ${n(a.usedCount)} 笔</span>` : '<span class="muted">未使用</span>'}</td>
        <td class="right m-actions">
          <button type="button" class="btn sm ghost" data-action="edit-fund-account" data-id="${esc(a.id)}">编辑</button>
          <button type="button" class="btn sm ghost ${a.canDelete ? 'm-del' : 'm-del locked'}" data-action="delete-fund-account" data-id="${esc(a.id)}">删除</button>
        </td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  }

  function settingsFundsSectionHTML() {
    const list = masterFundAccounts();
    const legacy = [...(state.data.receipts || []), ...(state.data.payments || [])]
      .filter((d) => !d.accountId && d.account).length;
    return `<section class="card master-card" id="fundAccountsCard">
      <div class="card-head">
        <div><h3>资金管理账户</h3><p>银行、支付宝、微信等收款信息；登记收付款单时从这里选择，未产生关联单据的账户可直接删除</p></div>
        <div class="card-actions">
          ${legacy ? `<button type="button" class="btn sm ghost" data-action="import-legacy-accounts">${icon('refresh')} 识别历史账户（${legacy}）</button>` : ''}
          <button type="button" class="btn sm primary" data-action="new-fund-account">${icon('plus')} 增加收款信息</button>
        </div>
      </div>
      <div class="card-body">
        ${fundAccountRowsHTML()}
        <div class="master-hint">共 ${list.length} 个账户。默认账户会在登记收付款时自动带出；已关联单据的账户需先处理对应单据后才能删除。</div>
      </div>
    </section>`;
  }

  function settingsFundsHTML() {
    return `${pageHead('资金账户', '收付款账户的统一维护入口，也可在「公司信息」页直接管理')}${settingsFundsSectionHTML()}`;
  }

  function settingsWarehouseSectionHTML() {
    const list = (state.data && state.data.warehouses) || [];
    const rows = list.length
      ? `<div class="table-wrap"><table class="data master-table">
          <thead><tr><th>仓库名称</th><th>仓库地址</th><th>仓库管理员</th><th>关联单据</th><th class="right">操作</th></tr></thead>
          <tbody>${list.map((w) => `<tr>
            <td><span class="strong">${esc(w.name)}</span>${w.id === 'wh_main' ? '<span class="m-tag default">默认</span>' : ''}</td>
            <td>${esc(w.location || '—')}</td>
            <td>${esc(w.manager || '—')}</td>
            <td>${n(w.usedCount) ? `<span class="m-used">已关联 ${n(w.usedCount)} 笔</span>` : '<span class="muted">未使用</span>'}</td>
            <td class="right m-actions">
              <button type="button" class="btn sm ghost" data-action="edit-warehouse" data-id="${esc(w.id)}">编辑</button>
              <button type="button" class="btn sm ghost ${w.canDelete ? 'm-del' : 'm-del locked'}" data-action="delete-warehouse" data-id="${esc(w.id)}">删除</button>
            </td>
          </tr>`).join('')}</tbody>
        </table></div>`
      : `<div class="master-empty">还没有仓库，点击下方按钮新增。</div>`;
    return `<section class="card master-card" id="warehousesCard">
      <div class="card-head">
        <div><h3>仓库管理</h3><p>原有仓库已自动罗列；新增仓库会立即出现在进货单、出货单与订货单的仓库下拉中</p></div>
        <div class="card-actions"><button type="button" class="btn sm primary" data-action="new-warehouse">${icon('plus')} 新增仓库</button></div>
      </div>
      <div class="card-body">
        ${rows}
        <div class="master-hint">共 ${list.length} 个仓库。至少保留一个仓库；已被单据或库存流水引用的仓库不能删除。</div>
      </div>
    </section>`;
  }

  function settingsWarehouseHTML() {
    return `${pageHead('仓库管理', '仓库名称、地址与管理员的统一维护入口，也可在「公司信息」页直接管理')}${settingsWarehouseSectionHTML()}`;
  }

  function openFundAccountForm(account = null) {
    const edit = !!account;
    const body = `<div class="form-grid">
      <div class="field span2"><label>账户名称 <em>*</em></label><input name="name" value="${edit ? esc(account.name) : ''}" placeholder="例如：招商银行基本户 / 公司支付宝" required></div>
      <div class="field"><label>账户类型</label><select name="type">${FUND_TYPES.map((t) => `<option ${edit && account.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="field"><label>账号 / 尾号</label><input name="accountNo" value="${edit ? esc(account.accountNo || '') : ''}" placeholder="例如：8866 / 支付宝账号"></div>
      <div class="field"><label>开户行</label><input name="bankName" value="${edit ? esc(account.bankName || '') : ''}" placeholder="仅银行账户需要"></div>
      <div class="field"><label>开户名 / 收款人</label><input name="holder" value="${edit ? esc(account.holder || '') : ''}" placeholder="选填"></div>
      <div class="field span2"><label>备注</label><input name="remark" value="${edit ? esc(account.remark || '') : ''}" placeholder="选填，例如：用于零售收款"></div>
      <div class="field span2"><label class="check-line"><input type="checkbox" name="isDefault" ${edit && account.isDefault ? 'checked' : ''}> 设为登记收付款时的默认账户</label></div>
    </div>`;
    openFormInTab({
      title: edit ? '编辑收款账户' : '增加收款信息',
      subtitle: '银行、支付宝、微信等；保存后立即用于收付款单的「结算账户」',
      body,
      size: 'md',
      formAttrs: `data-form="fund-account" data-id="${edit ? esc(account.id) : ''}"`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 保存账户</button>`,
    });
  }

  function openWarehouseForm(warehouse = null) {
    const edit = !!warehouse;
    const body = `<div class="form-grid">
      <div class="field span2"><label>仓库名称 <em>*</em></label><input name="name" value="${edit ? esc(warehouse.name) : ''}" placeholder="例如：城西分仓" required></div>
      <div class="field span2"><label>仓库地址</label><input name="location" value="${edit ? esc(warehouse.location || '') : ''}" placeholder="例如：浙江省杭州市余杭区××路 8 号"></div>
      <div class="field span2"><label>仓库管理员</label><input name="manager" value="${edit ? esc(warehouse.manager || '') : ''}" placeholder="例如：张三"></div>
    </div>`;
    openFormInTab({
      title: edit ? '编辑仓库' : '新增仓库',
      subtitle: '保存后可在进货单、出货单与订货单中选择该仓库',
      body,
      size: 'md',
      formAttrs: `data-form="warehouse" data-id="${edit ? esc(warehouse.id) : ''}"`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 保存仓库</button>`,
    });
  }

  async function submitFundAccount(form) {
    const v = (k) => (form.elements[k] ? form.elements[k].value.trim() : '');
    const id = form.dataset.id;
    const payload = {
      name: v('name'), type: v('type'), accountNo: v('accountNo'),
      bankName: v('bankName'), holder: v('holder'), remark: v('remark'),
      isDefault: !!(form.elements.isDefault && form.elements.isDefault.checked),
    };
    if (!payload.name) throw new Error('请填写账户名称');
    await api(id ? `/api/fund-accounts/${encodeURIComponent(id)}` : '/api/fund-accounts', {
      method: id ? 'PATCH' : 'POST', body: payload,
    });
    closeModal();
    toast(id ? '收款账户已更新' : '收款账户已新增');
    await refreshData();
  }

  async function submitWarehouse(form) {
    const v = (k) => (form.elements[k] ? form.elements[k].value.trim() : '');
    const id = form.dataset.id;
    const payload = { name: v('name'), location: v('location'), manager: v('manager') };
    if (!payload.name) throw new Error('请填写仓库名称');
    await api(id ? `/api/warehouses/${encodeURIComponent(id)}` : '/api/warehouses', {
      method: id ? 'PATCH' : 'POST', body: payload,
    });
    closeModal();
    toast(id ? '仓库已更新' : '仓库已新增');
    await refreshData();
  }

  async function deleteFundAccountFlow(id) {
    const account = masterFundAccounts().find((a) => a.id === id);
    if (!account) return toast('账户不存在', 'error');
    if (!account.canDelete) return toast(`该账户已关联 ${n(account.usedCount)} 笔收付款单据，不能删除`, 'error');
    const ok = await confirmDialog({
      title: '删除收款账户', danger: true, confirmText: '确认删除',
      message: `确认删除「${account.name}」？该账户尚未产生关联单据，删除后不可恢复。`,
    });
    if (!ok) return;
    await api(`/api/fund-accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast('收款账户已删除');
    await refreshData();
  }

  async function deleteWarehouseFlow(id) {
    const wh = (state.data.warehouses || []).find((w) => w.id === id);
    if (!wh) return toast('仓库不存在', 'error');
    if (!wh.canDelete) {
      return toast(n(wh.usedCount)
        ? `该仓库已关联 ${n(wh.usedCount)} 笔单据或库存流水，不能删除`
        : '至少需要保留一个仓库', 'error');
    }
    const ok = await confirmDialog({
      title: '删除仓库', danger: true, confirmText: '确认删除',
      message: `确认删除仓库「${wh.name}」？该仓库尚未产生关联单据，删除后不可恢复。`,
    });
    if (!ok) return;
    await api(`/api/warehouses/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast('仓库已删除');
    await refreshData();
  }

  async function importLegacyAccounts() {
    const res = await api('/api/fund-accounts/import-legacy', { method: 'POST', body: {} });
    toast(res.added ? `已识别 ${res.added} 个历史账户` : '没有需要识别的历史账户');
    await refreshData();
  }

  /* ---------------- v2.3.14 岗位与权限前端 ---------------- */
  async function loadStaff(silent) {
    try {
      const res = await api('/api/staff');
      state.staff = res;
      if (state.view === 'settings' && state.settingsSection === 'team') render();
    } catch (err) {
      if (!silent) toast(err.message || '读取岗位与权限失败', 'error');
    }
  }

  async function staffSave(mutator, successMsg) {
    const st = state.staff;
    if (!st || !st.isOwner) return toast('仅套账管理员可以修改岗位与权限', 'error');
    const next = {
      roles: JSON.parse(JSON.stringify(st.roles || [])),
      members: JSON.parse(JSON.stringify(st.members || [])),
    };
    mutator(next);
    try {
      const res = await api('/api/staff', { method: 'PATCH', body: next });
      state.staff = res;
      toast(successMsg || '已保存');
      render();
    } catch (err) {
      toast(err.message || '保存失败', 'error');
    }
  }

  function openStaffRoleForm(id) {
    const st = state.staff;
    if (!st || !st.isOwner) return toast('仅套账管理员可以修改岗位', 'error');
    const role = id ? (st.roles || []).find((r) => r.id === id) : null;
    if (id && (!role || role.system)) return toast('套账管理员不可修改', 'error');
    const modules = st.modules || [];
    const ops = st.ops || [];
    const flags = st.dataFlags || [];
    const perms = role ? (role.permissions || {}) : {};
    const matrix = modules.map((m) => `<tr>
      <td><b>${esc(m.label)}</b></td>
      ${ops.map((o) => {
        if (!m.ops.includes(o.key)) return '<td class="staff-na">—</td>';
        const on = (perms[m.key] || []).includes(o.key);
        return `<td class="staff-check"><label><input type="checkbox" name="perm" value="${esc(m.key)}:${esc(o.key)}" ${on ? 'checked' : ''}></label></td>`;
      }).join('')}
    </tr>`).join('');
    const body = `
      <div class="form-grid settings-form">
        <div class="field span2"><label>岗位名称 <em>*</em></label><input name="name" maxlength="20" value="${esc(role ? role.name : '')}" placeholder="例如：销售、仓管、财务" required></div>
        <div class="field span2"><label>岗位说明</label><input name="note" maxlength="100" value="${esc(role ? role.note || '' : '')}" placeholder="选填，方便后期 OA 审批识别"></div>
      </div>
      <div class="staff-checkline"><label><input type="checkbox" name="quickView" ${role && role.quickView ? 'checked' : ''}> 通用数据查看权限（一键给所有模块「查看」，适合只读岗位）</label></div>
      <div class="staff-section-title">功能权限 <small>新增岗位默认不开放任何权限，按需勾选</small></div>
      <div class="table-wrap staff-matrix-wrap"><table class="data staff-matrix">
        <thead><tr><th>模块</th>${ops.map((o) => `<th>${esc(o.label)}</th>`).join('')}</tr></thead>
        <tbody>${matrix}</tbody>
      </table></div>
      <div class="staff-section-title">数据可见范围 <small>不勾选的敏感数据，岗位上的人员看不到</small></div>
      <div class="staff-flags">${flags.map((f) => `<label><input type="checkbox" name="flag_${esc(f.key)}" ${role && role.dataFlags && role.dataFlags[f.key] ? 'checked' : ''}> ${esc(f.label)}</label>`).join('')}</div>`;
    openFormModal({
      title: role ? '编辑岗位' : '新增岗位',
      subtitle: role ? role.name : '先定义岗位，再把人员放进来',
      size: 'lg',
      formAttrs: 'id="staffRoleForm"',
      body,
      footer: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" type="submit">${icon('check')} 保存岗位</button>`,
    });
    const form = $('#staffRoleForm');
    if (!form) return;
    const quick = form.elements.quickView;
    if (quick) quick.onchange = () => {
      if (!quick.checked) return;
      form.querySelectorAll('input[name="perm"]').forEach((c) => {
        if (String(c.value).endsWith(':view')) c.checked = true;
      });
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = String((form.elements.name && form.elements.name.value) || '').trim();
      if (!name) return toast('请填写岗位名称', 'error');
      const permissions = {};
      modules.forEach((m) => { permissions[m.key] = []; });
      form.querySelectorAll('input[name="perm"]:checked').forEach((c) => {
        const parts = String(c.value).split(':');
        if (permissions[parts[0]]) permissions[parts[0]].push(parts[1]);
      });
      const dataFlags = {};
      flags.forEach((f) => {
        const box = form.elements['flag_' + f.key];
        dataFlags[f.key] = !!(box && box.checked);
      });
      const newRole = {
        id: role ? role.id : `role_${Date.now().toString(36)}`,
        name, system: false,
        quickView: !!(quick && quick.checked),
        permissions, dataFlags,
        note: String((form.elements.note && form.elements.note.value) || '').trim(),
        createdAt: role ? role.createdAt : beijingNowISO(),
      };
      closeModal();
      await staffSave((next) => {
        const i = next.roles.findIndex((r) => r.id === newRole.id);
        if (i >= 0) next.roles[i] = newRole; else next.roles.push(newRole);
      }, role ? '岗位已更新' : '岗位已新增');
    };
  }

  async function deleteStaffRole(id) {
    const st = state.staff;
    const role = (st.roles || []).find((r) => r.id === id);
    if (!role || role.system) return toast('套账管理员不可删除', 'error');
    const used = (st.members || []).filter((m) => m.roleId === id);
    if (used.length) return toast(`该岗位下还有 ${used.length} 位成员，请先把他们调整到其他岗位`, 'error');
    const ok = await confirmDialog({
      title: '删除岗位', danger: true, confirmText: '确认删除',
      message: `确认删除岗位「${role.name}」？删除后不可恢复。`,
    });
    if (!ok) return;
    await staffSave((next) => { next.roles = next.roles.filter((r) => r.id !== id); }, '岗位已删除');
  }

  function openStaffMemberForm(id) {
    const st = state.staff;
    if (!st || !st.isOwner) return toast('仅套账管理员可以修改人员', 'error');
    const member = id ? (st.members || []).find((m) => m.id === id) : null;
    if (id && (!member || member.system)) return toast('套账管理员不可修改', 'error');
    const roles = (st.roles || []).filter((r) => !r.system);
    const accounts = st.accounts || [];
    const roleOptions = `<option value="">未分配岗位（最小权限）</option>${roles.map((r) => `<option value="${esc(r.id)}" ${member && member.roleId === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}`;
    const accountOptions = `<option value="">暂不关联登录账号</option>${accounts.map((a) => `<option value="${esc(a.id)}" ${member && member.accountId === a.id ? 'selected' : ''}>${esc(a.name)}（${esc(a.username)}）${a.role === 'owner' ? ' · 管理员' : ''}</option>`).join('')}`;
    const body = `
      <div class="form-grid settings-form">
        <div class="field"><label>姓名 <em>*</em></label><input name="name" maxlength="30" value="${esc(member ? member.name : '')}" placeholder="显示名" required></div>
        <div class="field"><label>岗位</label><select name="roleId">${roleOptions}</select></div>
        <div class="field span2"><label>关联登录账号</label><select name="accountId">${accountOptions}</select><small>${st.cloud ? '绑定后该账号登录即按此岗位的权限访问。' : '单机版只有一个登录密码，岗位权限在云端版生效；此处可先登记姓名与外部账号 ID。'}</small></div>
        <div class="field"><label>飞书 UserID</label><input name="feishuUserId" maxlength="80" value="${esc(member ? member.feishuUserId || '' : '')}" placeholder="选填，后期 OA 审批用"></div>
        <div class="field"><label>钉钉 UserID</label><input name="dingtalkUserId" maxlength="80" value="${esc(member ? member.dingtalkUserId || '' : '')}" placeholder="选填，后期 OA 审批用"></div>
        <div class="field"><label>状态</label><select name="status"><option value="active" ${!member || member.status === 'active' ? 'selected' : ''}>启用</option><option value="disabled" ${member && member.status === 'disabled' ? 'selected' : ''}>停用</option></select></div>
        <div class="field"><label>备注</label><input name="note" maxlength="100" value="${esc(member ? member.note || '' : '')}" placeholder="选填"></div>
      </div>`;
    openFormModal({
      title: member ? '编辑人员' : '新增人员',
      subtitle: '人员可以随时改岗位、改权限、换绑或删除',
      size: 'lg',
      formAttrs: 'id="staffMemberForm"',
      body,
      footer: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" type="submit">${icon('check')} 保存人员</button>`,
    });
    const form = $('#staffMemberForm');
    if (!form) return;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = String((form.elements.name && form.elements.name.value) || '').trim();
      if (!name) return toast('请填写姓名', 'error');
      const newMember = {
        id: member ? member.id : `member_${Date.now().toString(36)}`,
        name,
        roleId: String((form.elements.roleId && form.elements.roleId.value) || ''),
        accountId: String((form.elements.accountId && form.elements.accountId.value) || ''),
        feishuUserId: String((form.elements.feishuUserId && form.elements.feishuUserId.value) || '').trim(),
        dingtalkUserId: String((form.elements.dingtalkUserId && form.elements.dingtalkUserId.value) || '').trim(),
        status: String((form.elements.status && form.elements.status.value) || 'active'),
        note: String((form.elements.note && form.elements.note.value) || '').trim(),
        createdAt: member ? member.createdAt : beijingNowISO(),
      };
      closeModal();
      await staffSave((next) => {
        const i = next.members.findIndex((m) => m.id === newMember.id);
        if (i >= 0) next.members[i] = newMember; else next.members.push(newMember);
      }, member ? '人员已更新' : '人员已新增');
    };
  }

  async function deleteStaffMember(id) {
    const st = state.staff;
    const member = (st.members || []).find((m) => m.id === id);
    if (!member || member.system) return toast('套账管理员不可删除', 'error');
    const ok = await confirmDialog({
      title: '删除人员', danger: true, confirmText: '确认删除',
      message: `确认移除人员「${member.name}」？历史单据署名仍会保留。`,
    });
    if (!ok) return;
    await staffSave((next) => { next.members = next.members.filter((m) => m.id !== id); }, '人员已移除');
  }

  function openJoinDecision(id) {
    const st = state.staff;
    const req = (st.joinRequests || []).find((r) => r.id === id && r.status === 'pending');
    if (!req) return toast('申请不存在或已处理', 'error');
    const roles = (st.roles || []).filter((r) => !r.system);
    if (!roles.length) return toast('请先建立一个岗位，再通过申请', 'error');
    const body = `
      <div class="staff-req-info">
        <div><span>申请人</span><b>${esc(req.name)}（${esc(req.username)}）</b></div>
        <div><span>邮箱</span><b>${esc(req.email || '—')}</b></div>
        <div><span>核对公司</span><b>${esc(req.companyName)} · ${esc(req.taxNo || '未填税号')}</b></div>
        <div><span>申请时间</span><b>${esc(String(req.createdAt || '').slice(0, 16).replace('T', ' '))}</b></div>
        ${req.feishuUserId || req.dingtalkUserId ? `<div><span>外部账号</span><b>${esc(req.feishuUserId || req.dingtalkUserId)}</b></div>` : ''}
      </div>
      <div class="field"><label>放入岗位 <em>*</em></label><select name="roleId">${roles.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}</select></div>
      <div class="notice">通过后会自动创建登录账号，并立即按所选岗位的权限访问。请核对公司名称与税号后再通过。</div>`;
    openFormModal({
      title: '审核加入申请', subtitle: '核对信息并分配岗位',
      size: 'md', formAttrs: 'id="joinDecideForm"', body,
      footer: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" type="submit">${icon('check')} 通过并分配岗位</button>`,
    });
    const form = $('#joinDecideForm');
    if (!form) return;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const roleId = String((form.elements.roleId && form.elements.roleId.value) || '');
      if (!roleId) return toast('请选择岗位', 'error');
      try {
        const res = await api(`/api/staff/join-requests/${encodeURIComponent(id)}/decide`, {
          method: 'POST', body: { decision: 'approve', roleId },
        });
        state.staff = res.staff;
        closeModal();
        toast('已通过，账号已按岗位开通');
        render();
      } catch (err) { toast(err.message || '审核失败', 'error'); }
    };
  }

  async function rejectJoinRequest(id) {
    const ok = await confirmDialog({
      title: '拒绝加入申请', danger: true, confirmText: '确认拒绝',
      message: '拒绝后对方需要重新提交申请。历史申请会保留，方便追溯。',
    });
    if (!ok) return;
    try {
      const res = await api(`/api/staff/join-requests/${encodeURIComponent(id)}/decide`, {
        method: 'POST', body: { decision: 'reject' },
      });
      state.staff = res.staff;
      toast('已拒绝该申请');
      render();
    } catch (err) { toast(err.message || '操作失败', 'error'); }
  }

  async function saveOrgBinding() {
    const f = $('#orgBindingForm');
    if (!f) return;
    const val = (n) => String((f.elements[n] && f.elements[n].value) || '').trim();
    try {
      await api('/api/org-binding', {
        method: 'PATCH',
        body: {
          feishu: { corpId: val('feishuCorpId'), appId: val('feishuAppId') },
          dingtalk: { corpId: val('dingtalkCorpId'), appId: val('dingtalkAppId') },
        },
      });
      state.staff.orgBinding = {
        feishu: { corpId: val('feishuCorpId'), appId: val('feishuAppId'), verified: false },
        dingtalk: { corpId: val('dingtalkCorpId'), appId: val('dingtalkAppId'), verified: false },
      };
      toast('组织绑定已保存（待平台侧校验）');
      render();
    } catch (err) { toast(err.message || '保存失败', 'error'); }
  }

  async function switchTenantTo(id) {
    const ok = await confirmDialog({
      title: '切换套账', confirmText: '切换',
      message: '切换后会重新载入该套账的数据，当前页面未保存的内容请先处理。',
    });
    if (!ok) return;
    try {
      const res = await api('/api/auth/switch-tenant', { method: 'POST', body: { tenantId: id } });
      if (res.token) writeToken(res.token);
      toast(`已切换到 ${res.companyName || '新套账'}`);
      setTimeout(() => location.reload(), 350);
    } catch (err) { toast(err.message || '切换失败', 'error'); }
  }

  async function bindExternalAccount() {
    const f = $('#bindExternalForm');
    if (!f) return;
    const val = (n) => String((f.elements[n] && f.elements[n].value) || '').trim();
    const mode = val('mode');
    const doIt = async () => {
      try {
        const res = await api('/api/auth/bind-external', {
          method: 'POST',
          body: { provider: val('provider'), externalUserId: val('externalUserId'), orgId: val('orgId'), mode },
        });
        if (res.token) writeToken(res.token);
        toast(mode === 'replace' ? '已切换到绑定组织的套账' : '已绑定，可在多个套账间切换');
        setTimeout(() => location.reload(), 350);
      } catch (err) { toast(err.message || '绑定失败', 'error'); }
    };
    if (mode === 'replace') {
      const ok = await confirmDialog({
        title: '舍弃现有套账', danger: true, confirmText: '确认切换',
        message: '将退出当前套账的成员身份并加入绑定组织的套账。原套账数据不会被删除，但你本人将无法再访问；此操作请谨慎。',
      });
      if (!ok) return;
    }
    await doIt();
  }

  /* 前端按岗位权限隐藏菜单、禁用越权按钮、隐藏敏感指标（后端同时做硬校验） */
  const STAFF_VIEW_MODULE = {
    dashboard: 'dashboard', chat: 'chat', purchases: 'purchases', sales: 'sales',
    orders: 'orders', receipts: 'receipts', payments: 'payments', invoices: 'invoices',
    serviceSettlements: 'serviceSettlements', monthSettlements: 'monthSettlements',
    items: 'items', partners: 'partners',
  };
  const STAFF_SUB_MODULE = {
    company: 'settings', funds: 'funds', warehouse: 'warehouse', team: 'settings',
    contract: 'settings', ai: 'settings', wecom: 'settings', backup: 'settings',
    security: 'settings', contact: 'settings',
  };
  function staffCan(module, op) {
    const p = state.staffPerms;
    if (!p) return true;
    return (p[module] || []).includes(op);
  }
  function staffFlag(key) {
    const f = state.staffFlags;
    return !f || !!f[key];
  }
  const STAFF_MUTATING = /^(new-|add-|create-|delete-|remove-|edit-|save-|approve-|unapprove-|void-|import-|adjust-|settle-|confirm-|upload-|restore-|reset-|convert-|quick-add-|bulk-)/;
  function applyStaffGating() {
    const p = state.staffPerms;
    $$('#nav .nav-item[data-view]').forEach((el) => {
      const mod = STAFF_VIEW_MODULE[el.dataset.view];
      el.style.display = mod && p && !staffCan(mod, 'view') ? 'none' : '';
    });
    $$('#navSub .nav-sub-item[data-sub]').forEach((el) => {
      const mod = STAFF_SUB_MODULE[el.dataset.sub];
      el.style.display = mod && p && !staffCan(mod, 'view') ? 'none' : '';
    });
    $$('.settings-tab').forEach((el) => {
      const key = String(el.getAttribute('href') || '').split('/').pop();
      const mod = STAFF_SUB_MODULE[key];
      el.style.display = mod && p && !staffCan(mod, 'view') ? 'none' : '';
    });
    const mod = STAFF_VIEW_MODULE[state.view] || (state.view === 'settings' ? 'settings' : '');
    if (p && mod) {
      $$('#app [data-action]').forEach((el) => {
        const a = el.dataset.action || '';
        if (!STAFF_MUTATING.test(a)) return;
        let op = 'create';
        if (/delete|remove|void/.test(a)) op = 'delete';
        else if (/edit|save|adjust|settle|convert|restore|reset|confirm/.test(a)) op = 'edit';
        else if (/approve|unapprove/.test(a)) op = 'audit';
        if (!staffCan(mod, op)) {
          el.disabled = true;
          el.classList.add('staff-denied');
          el.title = '当前岗位没有此操作权限';
        }
      });
    }
    if (!staffFlag('profit')) {
      ['grossProfit', 'goodsGrossProfit', 'serviceGrossProfit', 'comprehensiveGrossProfit', 'settledServiceFee']
        .forEach((k) => $$(`#app [data-metric="${k}"]`).forEach((el) => { el.style.display = 'none'; }));
    }
    if (!staffFlag('tax')) {
      ['monthOutputTax', 'monthInputTax', 'monthTaxDiff']
        .forEach((k) => $$(`#app [data-metric="${k}"]`).forEach((el) => { el.style.display = 'none'; }));
      $$('#app .tax-strip, #app .tax-year-card').forEach((el) => { el.style.display = 'none'; });
    }
    if (!staffFlag('cost')) {
      $$('#app [data-metric="stockValue"]').forEach((el) => { el.style.display = 'none'; });
    }
  }

  function settingsTeamHTML() {
    const st = state.staff;
    if (!st) {
      return `${pageHead('岗位与权限', '按岗位分配操作权限与数据可见范围', '')}
        <section class="card"><div class="card-body"><div class="notice">正在读取岗位与权限…</div></div></section>`;
    }
    const owner = !!st.isOwner;
    const modules = st.modules || [];
    const flags = st.dataFlags || [];
    const roles = st.roles || [];
    const members = st.members || [];
    const accounts = st.accounts || [];
    const roleName = (id) => { const r = roles.find((x) => x.id === id); return r ? r.name : '未分配岗位'; };
    const accountName = (id) => { const a = accounts.find((x) => x.id === id); return a ? `${a.name}（${a.username}）` : '—'; };
    const permSummary = (r) => {
      if (r.system) return '<span class="badge success">全部权限</span>';
      const p = r.permissions || {};
      const views = modules.filter((m) => (p[m.key] || []).includes('view')).length;
      const writes = modules.reduce((s, m) => s + (p[m.key] || []).filter((o) => o !== 'view').length, 0);
      const visible = flags.filter((f) => r.dataFlags && r.dataFlags[f.key]).length;
      return `查看 ${views}/${modules.length} 模块 · 写操作 ${writes} 项 · 数据 ${visible}/${flags.length} 项`;
    };
    const headActions = owner
      ? `<button class="btn" data-action="staff-member-new">${icon('plus')} 新增人员</button>
         <button class="btn primary" data-action="staff-role-new">${icon('plus')} 新增岗位</button>`
      : `<span class="badge neutral">只读：仅套账管理员可修改</span>`;
    const roleRows = roles.map((r) => `<tr>
      <td><b>${esc(r.name)}</b>${r.system ? ' <span class="badge neutral">内置</span>' : ''}<small class="staff-sub">${esc(r.note || (r.system ? '建立账套时自动创建' : ''))}</small></td>
      <td>${(members.filter((m) => m.roleId === r.id).length)} 人</td>
      <td>${permSummary(r)}</td>
      <td>${r.system ? '<span class="staff-sub">不可删除</span>' : `<div class="staff-ops"><button class="btn sm ghost" data-action="staff-role-edit" data-id="${esc(r.id)}">编辑</button><button class="btn sm ghost danger-text" data-action="staff-role-delete" data-id="${esc(r.id)}">删除</button></div>`}</td>
    </tr>`).join('');
    const memberRows = members.map((m) => `<tr>
      <td><b>${esc(m.name)}</b>${m.system ? ' <span class="badge neutral">创建人</span>' : ''}<small class="staff-sub">${esc(m.note || '')}</small></td>
      <td>${esc(roleName(m.roleId))}</td>
      <td>${esc(accountName(m.accountId))}</td>
      <td>${esc(m.feishuUserId || '—')}</td>
      <td>${esc(m.dingtalkUserId || '—')}</td>
      <td>${m.status === 'disabled' ? '<span class="badge warning">停用</span>' : '<span class="badge success">启用</span>'}</td>
      <td>${m.system ? '<span class="staff-sub">不可删除</span>' : `<div class="staff-ops"><button class="btn sm ghost" data-action="staff-member-edit" data-id="${esc(m.id)}">编辑</button><button class="btn sm ghost danger-text" data-action="staff-member-delete" data-id="${esc(m.id)}">删除</button></div>`}</td>
    </tr>`).join('');
    const pending = (st.joinRequests || []).filter((r) => r.status === 'pending');
    const joinCard = st.cloud && owner ? `<section class="card">
      <div class="card-head"><div><h3>加入申请</h3><p>官网申请加入的成员，需要核对公司信息并放入岗位</p></div>${badge(`${pending.length} 条待审核`, pending.length ? 'warning' : 'neutral')}</div>
      <div class="card-body">
        ${pending.length ? `<div class="table-wrap"><table class="data">
          <thead><tr><th>申请人</th><th>核对信息</th><th>外部账号</th><th>申请时间</th><th>操作</th></tr></thead>
          <tbody>${pending.map((r) => `<tr>
            <td><b>${esc(r.name)}</b><small class="staff-sub">${esc(r.username)} · ${esc(r.email || '')}</small></td>
            <td>${esc(r.companyName)}<small class="staff-sub">税号 ${esc(r.taxNo || '未填')}</small></td>
            <td>${esc(r.feishuUserId || r.dingtalkUserId || r.orgId || '—')}</td>
            <td>${esc(String(r.createdAt || '').slice(0, 16).replace('T', ' '))}</td>
            <td><div class="staff-ops"><button class="btn sm primary" data-action="staff-join-approve" data-id="${esc(r.id)}">通过并分配岗位</button><button class="btn sm ghost danger-text" data-action="staff-join-reject" data-id="${esc(r.id)}">拒绝</button></div></td>
          </tr>`).join('')}</tbody></table></div>` : '<div class="notice">暂无待审核申请。新成员在注册时选择「加入已有公司」后会出现在这里。</div>'}
      </div>
    </section>` : '';
    const ob = st.orgBinding || { feishu: {}, dingtalk: {} };
    const orgCard = st.cloud && owner ? `<section class="card">
      <div class="card-head"><div><h3>组织绑定（OA 审批预备）</h3><p>先由管理员登记钉钉 / 飞书组织 ID，工作台入口才能把 USERID 对应到本套账</p></div></div>
      <div class="card-body">
        <form id="orgBindingForm" class="staff-form" onsubmit="return false">
          <div class="form-grid settings-form">
            <div class="field"><label>飞书 CorpID / 组织 ID</label><input name="feishuCorpId" value="${esc((ob.feishu || {}).corpId || '')}" placeholder="cli_xxx"></div>
            <div class="field"><label>飞书 App ID</label><input name="feishuAppId" value="${esc((ob.feishu || {}).appId || '')}" placeholder="cli_xxx"></div>
            <div class="field"><label>钉钉 CorpID / 组织 ID</label><input name="dingtalkCorpId" value="${esc((ob.dingtalk || {}).corpId || '')}" placeholder="ding_xxx"></div>
            <div class="field"><label>钉钉 AppKey</label><input name="dingtalkAppId" value="${esc((ob.dingtalk || {}).appId || '')}" placeholder="选填"></div>
          </div>
          <div class="card-actions"><button class="btn primary" data-action="save-org-binding">${icon('check')} 保存组织绑定</button></div>
        </form>
        <div class="notice warn">状态：待平台侧校验。登记组织 ID 只是建立「ERP 套账 ↔ 企业组织」的对应关系；真正的工作台免登还需要平台服务端用 AppSecret 校验身份，不能只信任前端传来的 USERID。</div>
      </div>
    </section>` : '';
    const tenants = st.tenants || [];
    const tenantCard = st.cloud ? `<section class="card">
      <div class="card-head"><div><h3>我的套账</h3><p>一个账号可以保留多个套账，随时切换</p></div></div>
      <div class="card-body">
        ${tenants.length ? `<div class="staff-tenants">${tenants.map((t) => `<div class="staff-tenant"><div><b>${esc(t.companyName)}</b>${t.active ? '<span class="badge success">当前</span>' : ''}</div>${t.active ? '' : `<button class="btn sm" data-action="switch-tenant" data-id="${esc(t.id)}">切换</button>`}</div>`).join('')}</div>` : '<div class="notice">暂无可切换的套账。</div>'}
        <div class="staff-section-title">绑定钉钉 / 飞书账号</div>
        <form id="bindExternalForm" class="staff-form" onsubmit="return false">
          <div class="form-grid settings-form">
            <div class="field"><label>平台</label><select name="provider"><option value="feishu">飞书</option><option value="dingtalk">钉钉</option></select></div>
            <div class="field"><label>外部账号 UserID</label><input name="externalUserId" placeholder="从工作台获取的 USERID"></div>
            <div class="field"><label>组织 ID</label><input name="orgId" placeholder="与上方登记的组织 ID 一致"></div>
            <div class="field"><label>原套账如何处理</label><select name="mode"><option value="keep">保留（多套账可切换）</option><option value="replace">舍弃现有套账，加入绑定组织</option></select></div>
          </div>
          <div class="card-actions"><button class="btn" data-action="bind-external">${icon('check')} 绑定</button></div>
        </form>
      </div>
    </section>` : '';
    const team = (state.data.settings || {}).team || {};
    const signatureCard = `<section class="card">
      <div class="card-head"><div><h3>单据署名（兼容现有合同模板）</h3><p>合同、出库单打印时使用的署名，与岗位权限相互独立</p></div></div>
      <div class="card-body">
        <form data-form="settings" data-section="team" id="settingsForm">
          <div class="team-cards team-edit">
            <label class="team-card"><span>操作人</span><input name="operator" value="${esc(team.operator || '')}" placeholder="开单与日常操作"><small>开单与日常操作</small></label>
            <label class="team-card"><span>财务</span><input name="finance" value="${esc(team.finance || '')}" placeholder="收付款与开票"><small>收付款与开票</small></label>
            <label class="team-card"><span>仓库管理员</span><input name="warehouse" value="${esc(team.warehouse || '')}" placeholder="出入库与盘点"><small>出入库与盘点</small></label>
          </div>
          <div class="card-actions" style="justify-content:flex-end"><button class="btn primary" data-action="save-settings">${icon('check')} 保存署名</button></div>
        </form>
      </div>
    </section>`;
    return `
      ${pageHead('岗位与权限', '按岗位分配操作权限与数据可见范围', headActions)}
      ${owner ? '' : '<div class="notice">你当前看到的是只读视图。岗位、成员与权限由套账管理员统一设置。</div>'}
      <div class="staff-grid">
        <section class="card">
          <div class="card-head"><div><h3>岗位</h3><p>套账管理员固定存在；其他岗位可自定义名称与权限，随时可改、可删</p></div>${badge(`${roles.length} 个岗位`, 'neutral')}</div>
          <div class="card-body"><div class="table-wrap"><table class="data">
            <thead><tr><th>岗位</th><th>成员</th><th>权限概览</th><th>操作</th></tr></thead>
            <tbody>${roleRows}</tbody>
          </table></div></div>
        </section>
        <section class="card">
          <div class="card-head"><div><h3>人员</h3><p>关联登录账号与钉钉 / 飞书 UserID；除创建人外都可删除</p></div>${badge(`${members.length} 位人员`, 'neutral')}</div>
          <div class="card-body"><div class="table-wrap"><table class="data staff-members">
            <thead><tr><th>姓名</th><th>岗位</th><th>登录账号</th><th>飞书 UserID</th><th>钉钉 UserID</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>${memberRows}</tbody>
          </table></div></div>
        </section>
        ${joinCard}
        ${orgCard}
        ${tenantCard}
        ${signatureCard}
        <section class="card">
          <div class="card-head"><div><h3>权限说明</h3></div></div>
          <div class="card-body">
            <div class="notice">新建岗位默认不开放任何权限，按需勾选「查看 / 新增 / 修改 / 删除 / 审核」，也可以勾选「通用数据查看权限」一次性给全模块只读。数据可见范围控制成本、毛利、税额、联系方式、资金账户等敏感信息。</div>
            <div class="notice">未关联岗位的成员、套账管理员以及单机版保持原有访问方式，不受本次设置影响；功能升级不会清空账套，重置与恢复前都会自动生成恢复点。</div>
            ${st.cloud ? '' : '<div class="notice warn">当前是单机版：只有一个登录密码，无法区分操作人，岗位权限在云端版才会生效。这里仍可先登记岗位、人员与外部账号 ID，日后迁移到云端可直接沿用。</div>'}
          </div>
        </section>
      </div>`;
  }

  /* ------------------------------------------------------------
     v2.3.23 合同可视化排版：模块增删改、预览、保存
     ------------------------------------------------------------ */
  function contractLayoutBlocks(kind = 'contract') {
    const s = state.data.settings || {};
    const drafts = state.contractBlocksDraft || {};
    const draft = drafts[kind];
    const saved = kind === 'contract' ? s.contractBlocks : (kind === 'quote' ? s.quoteBlocks : s.deliveryBlocks);
    const src = Array.isArray(draft) && draft.length ? draft : (Array.isArray(saved) && saved.length ? saved : defaultContractBlocks(kind));
    return normalizeContractBlocks(src);
  }

  function contractLayoutRowsHTML(blocks, kind) {
    if (!blocks.length) return '<div class="cb-empty">还没有模块，点上方按钮添加。</div>';
    return blocks.map((b, i) => {
      const meta = CONTRACT_BLOCK_TYPES[b.type] || { label: b.type, hint: '' };
      const multi = b.type === 'paragraph';
      const input = multi
        ? `<textarea class="cb-text" data-cb-idx="${i}" rows="3" placeholder="一行一条正文，支持 {{占位符}}">${esc(b.text)}</textarea>`
        : `<input class="cb-text" data-cb-idx="${i}" value="${esc(b.text)}" placeholder="${esc(meta.hint)}">`;
      return `<div class="cb-row" data-cb-row="${i}">
        <div class="cb-row-head">
          <span class="cb-type">${esc(meta.label)}</span>
          <span class="cb-hint">${esc(meta.hint)}</span>
          <span class="cb-row-ops">
            <button type="button" class="icon-btn sm" data-action="cb-move" data-idx="${i}" data-dir="-1" title="上移">↑</button>
            <button type="button" class="icon-btn sm" data-action="cb-move" data-idx="${i}" data-dir="1" title="下移">↓</button>
            <button type="button" class="icon-btn sm danger-text" data-action="cb-remove" data-idx="${i}" title="删除模块">${icon('trash')}</button>
          </span>
        </div>
        ${b.type === 'products' || b.type === 'parties' || b.type === 'signatures' || b.type === 'brand'
          ? '<div class="cb-auto">内容根据单据与客户资料自动生成</div>' : input}
      </div>`;
    }).join('');
  }

  function contractLayoutPreviewHTML(blocks, kind) {
    const s = state.data.settings || {};
    const sample = contractSampleDoc();
    const logo = s.contractLogo || '';
    const logoSnippet = logo ? `<img class="contract-logo-img" src="${logo}" alt="公司 Logo">` : '';
    const vals = {
      company: s.companyName || '', contractVersion: s.contractVersion || 'V1.0',
      sellerPhone: s.phone || '', __logo: logoSnippet,
    };
    let html = contractBlocksHtml(blocks, vals);
    if (html.includes('{{lines}}')) html = html.replace('{{lines}}', '<tr><td colspan="8">（示例商品明细）</td></tr>');
    const values = {
      company: s.companyName || '', no: '示例出货单', customer: sample.customerName || '示例客户有限公司',
      contact: sample.recipientName || '张经理', phone: sample.recipientPhone || '13800000000',
      address: sample.recipientAddress || '浙江省杭州市示例路 1 号',
      customerTaxNo: '91330100MA2XXXXXXX', customerBank: '示例开户银行', customerBankAccount: '1234567890123456',
      sellerTaxNo: s.taxNo || '—', sellerAddress: s.address || '—', sellerPhone: s.phone || '—',
      sellerBank: s.bank || '—', sellerBankAccount: s.bankAccount || '—',
      contractNo: `预览-${contractStamp()}`, date: sample.date || '', total: money(sample.total || 0),
      net: money(sample.netAmount || 0), tax: money(sample.taxAmount || 0), taxLabel: '13%',
      operator: (s.team || {}).operator || '—', recipient: sample.recipientName || '',
      recipientPhone: sample.recipientPhone || '', recipientAddress: sample.recipientAddress || '',
    };
    html = html.replace(/\{\{(\w+)\}\}/g, (_, key) => esc(values[key] == null ? '' : values[key]));
    if (logoSnippet) html = html.replace(/<span class="contract-logo">[\s\S]*?<\/span>/, logoSnippet);
    return `<div class="contract-preview">${html}</div>`;
  }

  let cbLastInput = null;

  function refreshContractLayoutPreview() {
    const box = $('#contractLayoutPreview');
    if (!box) return;
    const blocks = readContractLayoutRows();
    box.innerHTML = contractLayoutPreviewHTML(blocks, 'contract');
  }

  function readContractLayoutRows() {
    const rows = $$('#contractLayoutRows .cb-row');
    if (!rows.length) return [];
    const blocks = contractLayoutBlocks('contract');
    return rows.map((row, i) => {
      const idx = Number(row.dataset.cbRow);
      const base = blocks[idx] || { type: 'paragraph', text: '' };
      const input = row.querySelector('.cb-text');
      return { type: base.type, text: input ? input.value : (base.text || '') };
    });
  }

  /** 排版摘要：只显示中文模块名，不再展示任何 HTML 源码 */
  function contractLayoutSummary(kind) {
    const blocks = contractLayoutBlocks(kind);
    if (!blocks.length) return '<span class="cl-empty">还没有模块</span>';
    return blocks.map((b) => `<span class="cl-chip">${esc((CONTRACT_BLOCK_TYPES[b.type] || {}).label || b.type)}</span>`).join('');
  }

  function renderContractLayoutEditor(kind = 'contract') {
    state.contractLayoutKind = kind;
    const blocks = contractLayoutBlocks(kind);
    const kindName = kind === 'quote' ? '报价单' : kind === 'delivery' ? '出库单' : '合同';
    const body = `
      <div class="cb-editor">
        <div class="cb-panel">
          <div class="cb-addbar">
            <span class="cb-addlabel">添加模块</span>
            ${Object.keys(CONTRACT_BLOCK_TYPES).map((key) => `<button type="button" class="btn sm ghost" data-action="cb-add" data-type="${key}" title="${esc(CONTRACT_BLOCK_TYPES[key].hint)}">${esc(CONTRACT_BLOCK_TYPES[key].label)}</button>`).join('')}
          </div>
          <div class="cb-list" id="contractLayoutRows">${contractLayoutRowsHTML(blocks, kind)}</div>
          <div class="cb-fields">
            <b>可插入字段</b>
            ${['{{company}}','{{customer}}','{{contractNo}}','{{date}}','{{total}}','{{net}}','{{tax}}','{{address}}','{{customerTaxNo}}','{{customerBank}}','{{customerBankAccount}}','{{sellerBank}}','{{sellerBankAccount}}'].map((f) => `<button type="button" class="cb-field" data-action="cb-field" data-field="${f}" title="点击插入到光标处">${f}</button>`).join('')}
          </div>
        </div>
        <div class="cb-panel cb-preview-panel">
          <div class="cb-preview-head"><b>实时预览</b><button type="button" class="btn sm ghost" data-action="cb-refresh">${icon('refresh')} 刷新</button></div>
          <div class="cb-preview" id="contractLayoutPreview">${contractLayoutPreviewHTML(blocks, kind)}</div>
        </div>
      </div>`;
    openContentModal({
      title: `${kindName}可视化排版`,
      subtitle: kind === 'contract' ? '加模块、改文字、调顺序；开票信息自动读取客户与公司银行资料' : `按模块编辑${kindName}，商品明细与资料自动带出`,
      body,
      footer: `<button type="button" class="btn" data-action="cb-reset">${icon('refresh')} 恢复默认模块</button>
        <div style="flex:1"></div>
        <button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="button" class="btn primary" data-action="cb-save">${icon('check')} 保存排版</button>`,
      size: 'xl',
    });
  }

  async function saveContractLayout() {
    const kind = state.contractLayoutKind || 'contract';
    const blocks = normalizeContractBlocks(readContractLayoutRows());
    if (!blocks.length) return toast('至少保留一个模块', 'error');
    state.contractBlocksDraft = { ...(state.contractBlocksDraft || {}), [kind]: blocks };
    const key = kind === 'quote' ? 'quoteBlocks' : kind === 'delivery' ? 'deliveryBlocks' : 'contractBlocks';
    const kindName = kind === 'quote' ? '报价单' : kind === 'delivery' ? '出库单' : '合同';
    try {
      await api('/api/settings', { method: 'PATCH', body: { [key]: blocks } });
      toast(`${kindName}排版已保存`);
      closeModal();
      await refreshData();
    } catch (err) {
      toast(err.message || '保存排版失败', 'error');
    }
  }

  function settingsContractHTML() {
    const s = state.data.settings || {};
    const card = (key, title, desc, buttons, extra = '') => `
      <section class="card contract-settings-card">
        <div class="card-head">
          <div><h3>${title}</h3><p>${desc}</p></div>
          <div class="card-actions">${buttons}</div>
        </div>
        <div class="card-body">
          ${extra}
          <div class="cl-summary"><span class="cl-label">当前模块</span>${contractLayoutSummary(key)}</div>
        </div>
      </section>`;
    const brand = `
      <div class="contract-brand-edit">
        <div class="contract-logo-box">${s.contractLogo ? `<img src="${s.contractLogo}" alt="公司 Logo">` : '<span>未上传 Logo</span>'}</div>
        <div class="contract-brand-meta">
          <label class="btn sm ghost">${icon('upload')} 上传 Logo<input type="file" id="contractLogoFile" accept="image/png,image/jpeg,image/webp" hidden></label>
          ${s.contractLogo ? '<button type="button" class="btn sm ghost" data-action="clear-contract-logo">移除 Logo</button>' : ''}
          <label class="contract-version-field">合同版本号<input id="contractVersionInput" value="${esc(s.contractVersion || 'V1.0')}" maxlength="40"></label>
        </div>
        <p class="import-hint">Logo 自动裁切为 420×120，显示高度不超过页眉线；版本号打印在合同页脚。</p>
      </div>`;
    return `
      ${pageHead(
        '合同与单据模板',
        '全部用可视化模块编辑，无需写代码；开票信息、收件人与商品明细自动带出',
        `<button class="btn" data-action="preview-contract-template">${icon('search')} 预览合同</button>
         <button class="btn primary" data-action="save-settings">${icon('check')} 保存设置</button>`
      )}
      <form data-form="settings" data-section="contract" id="settingsForm">
        ${card('contract', '合同排版', '用于出货单「一键生成合同」；点击编辑模块即可增删章节、开票信息与条款',
          `<button type="button" class="btn sm primary" data-action="open-contract-layout" data-kind="contract">${icon('edit')} 编辑排版</button>
           <button type="button" class="btn sm ghost" data-action="preview-contract-template">${icon('search')} 预览</button>
           <label class="btn sm ghost">${icon('upload')} 上传 Word<input type="file" id="contractFile" accept=".docx" hidden></label>
           <button type="button" class="btn sm ghost" data-action="reset-contract-template">恢复默认</button>`,
          brand)}
        ${card('quote', '报价单排版', '用于出货单「生成报价单」；只报价格与交期，可直接下载 PDF',
          `<button type="button" class="btn sm primary" data-action="open-contract-layout" data-kind="quote">${icon('edit')} 编辑排版</button>
           <button type="button" class="btn sm ghost" data-action="preview-quote-template">${icon('search')} 预览</button>`)}
        ${card('delivery', '简单出库单排版', '用于「打印出库单」；自动带出收件公司与人员信息',
          `<button type="button" class="btn sm primary" data-action="open-contract-layout" data-kind="delivery">${icon('edit')} 编辑排版</button>
           <button type="button" class="btn sm ghost" data-action="preview-delivery-template">${icon('search')} 预览</button>`)}
      </form>`;
  }

  function backupUploadBoxHTML() {
    const up = state.backupUpload;
    const p = up && up.preview;
    let info = `<strong>还没有选择文件</strong><span>点击左侧按钮选择 .json 账套文件，或直接把文件拖到这里</span>`;
    let actions = `<button class="btn sm" data-action="pick-backup-file">${icon('upload')} 选择备份文件</button>`;
    if (up) {
      const detail = p && p.invalid
        ? `<span class="text-danger">${esc(p.message || '文件内容不是有效的 JSON 账套')}</span>`
        : p
          ? `<span>${fileSize(up.size)} · ${esc(p.companyName || '未命名账套')} · 商品 ${n(p.items)} / 往来单位 ${n(p.partners)} / 单据 ${n(p.orders)}${p.appVersion ? ` · 导出版本 v${esc(p.appVersion)}` : ' · 旧版裸账套'}</span>`
          : `<span>${fileSize(up.size)}</span>`;
      info = `<strong>${esc(up.filename)}</strong>${detail}`;
      actions = `<button class="btn sm" data-action="pick-backup-file">${icon('upload')} 重新选择</button>
        <button class="btn sm primary" data-action="upload-backup">${icon('check')} 校验密码并恢复</button>
        <button class="btn sm ghost" data-action="cancel-backup-upload">取消</button>`;
    }
    return `<div class="backup-drop" id="backupDrop">
      <input type="file" id="backupUploadFile" accept=".json,application/json" hidden>
      <div class="backup-drop-icon">${icon('upload')}</div>
      <div class="backup-drop-text">${info}</div>
      <div class="backup-drop-actions">${actions}</div>
    </div>`;
  }

  function renderBackupUploadArea() {
    const box = $('#backupUploadBox');
    if (box) box.innerHTML = backupUploadBoxHTML();
  }

  /* ---------------- v2.0 AI 模型接入 ---------------- */
  function settingsAiHTML() {
    const s = state.data.settings || {};
    const cfg = s.ai || {};
    const enabled = !!cfg.enabled;
    const provider = cfg.provider || 'deepseek';
    const preset = AI_PRESETS.find((p) => p.key === provider) || AI_PRESETS[0];
    const baseUrl = cfg.baseUrl || preset.baseUrl;
    const model = cfg.model || preset.model;
    const hasKey = !!cfg.apiKey;
    return `
      ${pageHead(
        'AI 模型',
        '接入大模型后，对话助手能理解更自由的说法，并自动匹配本账套的公司与商品',
        `<button class="btn" data-action="ai-test">${icon('spark')} 测试连接</button>
         <button class="btn primary" data-action="save-settings">${icon('check')} 保存配置</button>`
      )}
      <div class="settings-grid">
        <section class="card">
          <div class="card-head"><div><h3>模型接口</h3><p>支持预设厂商与任意 OpenAI 兼容接口</p></div>
            ${enabled ? badge('已启用', 'success') : badge('未启用', 'neutral')}</div>
          <div class="card-body">
            <form data-form="settings" data-section="ai" id="settingsForm">
              <div class="form-grid settings-form">
                <div class="field span2"><label class="check" style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="enabled" ${enabled ? 'checked' : ''}> 启用大模型解析（关闭时使用内置规则引擎）</label></div>
                <div class="field"><label>服务商</label>
                  <select name="provider" data-ai-provider>
                    ${AI_PRESETS.map((p) => `<option value="${p.key}" ${p.key === provider ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
                  </select></div>
                <div class="field"><label>模型名称</label><input name="model" value="${esc(model)}" placeholder="例如 deepseek-chat"></div>
                <div class="field span2"><label>接口地址（Base URL）</label>
                  <input name="baseUrl" value="${esc(baseUrl)}" placeholder="https://api.deepseek.com/v1">
                  <p class="field-hint" data-ai-hint>${esc(preset.hint || '')}</p></div>
                <div class="field span2"><label>API Key</label>
                  <input name="apiKey" type="password" autocomplete="new-password" placeholder="${hasKey ? '已配置（留空则保持不变）' : '粘贴你的 API Key'}">
                  <p class="field-hint">${hasKey ? `当前已保存：${esc(cfg.apiKey)}` : 'API Key 仅保存在本机账套，不会上传到任何服务器'}</p></div>
                <div class="field"><label>超时（秒）</label><input name="timeout" type="number" min="5" max="120" value="${n(cfg.timeout) || 30}"></div>
                <div class="field"><label>理解风格</label>
                  <select name="freedom">
                    <option value="loose" ${(cfg.freedom || 'loose') === 'loose' ? 'selected' : ''}>宽松自然（推荐）</option>
                    <option value="strict" ${cfg.freedom === 'strict' ? 'selected' : ''}>严谨精确</option>
                  </select>
                  <p class="field-hint">宽松：按业务常识补全口语、省略、错别字；严谨：信息不全就反问。</p></div>
                <div class="field span2"><label>多轮记忆（轮）</label>
                  <input name="historyTurns" type="number" min="0" max="20" value="${cfg.historyTurns == null ? 6 : n(cfg.historyTurns)}">
                  <p class="field-hint">记住最近几轮对话，能接住「那家」「上回那张单」；填 0 表示每次只看当前这句。</p></div>
              </div>
            </form>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><h3>接入说明</h3><p>启用前先了解这几点</p></div></div>
          <div class="card-body">
            <div class="setting-row"><span>模型职责</span><b>自由理解、自然对话，但不改账、不审核</b></div>
            <div class="setting-row"><span>发送内容</span><b>你的原话、对话上下文、商品与往来单位清单、经营摘要</b></div>
            <div class="setting-row"><span>数字口径</span><b>金额/库存/单号一律由本机实时计算，模型只负责理解与表达</b></div>
            <div class="setting-row"><span>单据审核</span><b>生成单一律为待审核草稿</b></div>
            <div class="setting-row"><span>回复标注</span><b>每条回复标「AI 模型」或「本地规则」</b></div>
            <div class="setting-row"><span>失败回退</span><b>关闭或调用失败时自动用内置规则，并在气泡下方提示</b></div>
            <div class="notice">放开权限指：允许口语、省略、错别字、中英混写与闲聊追问；涉及写操作仍然只生成草稿，不代你审核。未填 Key 时无法启用。</div>
          </div>
        </section>
      </div>
      <section class="card" style="margin-top:14px">
        <div class="card-head">
          <div><h3>最近调用</h3><p>失败原因记在这里，可直接看出是 Key、限流、超时还是服务端问题</p></div>
          <div class="card-actions"><button type="button" class="btn sm ghost" data-action="ai-logs-refresh">${icon('refresh')} 刷新</button></div>
        </div>
        <div class="card-body" id="aiCallLogBox"><div class="cc-empty">加载中…</div></div>
      </section>`;
  }

  function aiCallLogHTML(calls) {
    if (!calls || !calls.length) {
      return '<div class="cc-empty">还没有调用记录。保存配置后到「AI 对话助手」发一句话，这里就会记下耗时与失败原因。</div>';
    }
    return `<div class="ai-log">${calls
      .map((c) => {
        const t = String(c.time || '').slice(11, 19);
        const kindText = c.kind === 'test' ? '连通测试' : '意图解析';
        const tokens = c.promptTokens ? `${c.promptTokens}→${c.completionTokens || 0} tok` : '';
        const main = c.ok
          ? `成功 · ${kindText}${tokens ? ` · ${tokens}` : ''}${c.attempt > 1 ? ` · 重试${c.attempt - 1}次` : ''}`
          : `失败 · ${kindText}：${c.error || '未知错误'}`;
        return `<div class="ai-log-row ${c.ok ? 'ok' : 'fail'}">
          <span class="ai-log-dot"></span>
          <span class="ai-log-time">${esc(t)}</span>
          <span class="ai-log-main">${esc(main)}</span>
          <span class="ai-log-dur">${c.ms != null ? `${c.ms} ms` : '—'}</span>
        </div>`;
      })
      .join('')}</div>`;
  }

  async function loadAiCallLogs() {
    const box = $('#aiCallLogBox');
    if (!box) return;
    try {
      const res = await api('/api/ai/logs?limit=12');
      box.innerHTML = aiCallLogHTML(res.calls || []);
    } catch (err) {
      box.innerHTML = `<div class="cc-empty">读取失败：${esc(err.message || '')}</div>`;
    }
  }

  /* ---------------- v2.0 企业微信接入 ---------------- */
  function settingsWecomHTML() {
    const s = state.data.settings || {};
    const cfg = s.wecom || {};
    const ev = cfg.events || {};
    const enabled = !!cfg.enabled;
    const hasToken = !!cfg.botToken;
    return `
      ${pageHead(
        '微信接入',
        '企业微信群机器人推送 + 消息接入口，让群里也能开单与查询',
        `<button class="btn" data-action="wecom-test">${icon('send')} 测试发送</button>
         <button class="btn primary" data-action="save-settings">${icon('check')} 保存配置</button>`
      )}
      <div class="settings-grid">
        <section class="card">
          <div class="card-head"><div><h3>企业微信群机器人</h3><p>新单据、库存预警、月度结账结果推送到群里</p></div>
            ${enabled ? badge('已启用', 'success') : badge('未启用', 'neutral')}</div>
          <div class="card-body">
            <form data-form="settings" data-section="wecom" id="settingsForm">
              <div class="form-grid settings-form">
                <div class="field span2"><label class="check" style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="enabled" ${enabled ? 'checked' : ''}> 启用企业微信推送</label></div>
                <div class="field span2"><label>机器人 Webhook</label>
                  <input name="webhook" value="${esc(cfg.webhook || '')}" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…">
                  <p class="field-hint">企业微信群 → 右上角设置 → 群机器人 → 添加机器人，复制 Webhook 地址</p></div>
                <div class="field span2"><label>推送事件</label>
                  <div style="display:flex;gap:18px;flex-wrap:wrap;padding-top:6px">
                    <label class="check"><input type="checkbox" name="evDocCreated" ${ev.docCreated !== false ? 'checked' : ''}> 新单据</label>
                    <label class="check"><input type="checkbox" name="evLowStock" ${ev.lowStock !== false ? 'checked' : ''}> 库存预警</label>
                    <label class="check"><input type="checkbox" name="evMonthSettled" ${ev.monthSettled !== false ? 'checked' : ''}> 月度结账</label>
                  </div></div>
                <div class="field span2" style="border-top:1px dashed var(--line);padding-top:14px"><label>消息接入口 Token</label>
                  <input name="botToken" type="password" autocomplete="new-password" placeholder="${hasToken ? '已配置（留空则保持不变）' : '设置一个只有你知道的 Token'}">
                  <p class="field-hint">${hasToken ? `当前已保存：${esc(cfg.botToken)}` : '外部机器人调用时需带此 Token；留空则关闭接入口'}</p></div>
                <div class="field span2"><label class="check" style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="replyEnabled" ${cfg.replyEnabled ? 'checked' : ''}> 机器人回复后同时推送到群</label></div>
              </div>
            </form>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><h3>如何接入</h3><p>三步把群变成可对话的入口</p></div></div>
          <div class="card-body">
            <div class="setting-row"><span>① 建机器人</span><b>企业微信群 → 群机器人 → 添加</b></div>
            <div class="setting-row"><span>② 填地址</span><b>把 Webhook 粘到左侧并保存</b></div>
            <div class="setting-row"><span>③ 接入消息</span><b>用 Token 调 /api/bot/message</b></div>
            <div class="notice">接口：<code>POST /api/bot/message</code><br>请求体：<code>{"token":"你的Token","text":"给某公司出货 网关 2 台 单价 980"}</code><br>返回：<code>{"ok":true,"text":"…"}</code>，生成单据仍为待审核草稿。</div>
            <div class="notice">消息接入口需程序可被外部访问（内网 IP 或云端域名）。云端版已支持；多账套请先到「系统设置 → 机器人接入」设置本账套 Token。</div>
          </div>
        </section>
      </div>`;
  }


  function genBotToken() {
    const bytes = new Uint8Array(24);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    return btoa(String.fromCharCode.apply(null, bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
  }

  async function loadBotConfig() {
    try {
      state.botConfig = await api('/api/bot/config');
      render();
    } catch (err) {
      state.botConfig = { enabled: false };
    }
  }

  function settingsBotHTML() {
    const cfg = state.botConfig || {};
    const fs = cfg.feishu || {};
    const wc = cfg.wecom || {};
    const old = (state.data.settings && state.data.settings.wecom) || {};
    const ev = old.events || {};
    const origin = location.origin || '';
    const hint = (has, mask) => has ? `当前已保存：${esc(mask || '')}（留空保持不变）` : '首次填写后保存';
    return `
      ${pageHead(
        '机器人接入',
        '企业微信与飞书共用同一套 AI 对话开单接口：发指令出预览，回复「确认」才生成草稿',
        `<button class="btn" data-action="bot-test">${icon('spark')} 测试接入</button>
         <button class="btn primary" data-action="save-settings">${icon('check')} 保存配置</button>`
      )}
      <form data-form="settings" data-section="bot" id="settingsForm">
        <section class="card">
          <div class="card-head"><div><h3>通用接入</h3><p>Token 同时用于接口鉴权与账套定位，每个账套独立</p></div>
            ${cfg.enabled ? badge('已启用', 'success') : badge('未启用', 'neutral')}</div>
          <div class="card-body">
            <div class="form-grid settings-form">
              <div class="field span2"><label class="check" style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="enabled" ${cfg.enabled ? 'checked' : ''}> 启用机器人接入</label></div>
              <div class="field span2"><label>机器人 Token</label>
                <div class="token-row">
                  <input name="token" type="text" autocomplete="new-password" placeholder="${cfg.hasToken ? '已配置（留空保持不变）' : '点右侧按钮随机生成，或手动输入'}">
                  <button type="button" class="btn sm" data-action="bot-gen-token">随机生成</button>
                </div>
                <p class="field-hint">规则：16-80 位，只能含字母、数字、- 和 _，建议 32 位以上。${cfg.hasToken ? `当前：${esc(cfg.tokenMask || '')}` : '企微 / 飞书回调靠它识别账套'}</p></div>
            </div>
          </div>
        </section>

        <div class="bot-tabs">
          <button type="button" class="bot-tab on" data-action="bot-tab" data-tab="wecom">企业微信</button>
          <button type="button" class="bot-tab" data-action="bot-tab" data-tab="feishu">飞书</button>
        </div>

        <div class="bot-panel" data-bot-panel="wecom">
          <div class="settings-grid">
            <section class="card">
              <div class="card-head"><div><h3>企业微信 · 智能机器人 API 模式</h3><p>截图中的「URL 回调」方式，只需填 URL / Token / Encoding-AESKey</p></div>
                ${wc.callbackToken && wc.encodingAesKey ? badge('已配置', 'success') : badge('待配置', 'neutral')}</div>
              <div class="card-body">
                <div class="form-grid settings-form">
                  <div class="field span2"><label>回调 URL（填到企业微信后台）</label>
                    <input value="${esc(origin + '/api/bot/wecom/event')}" readonly>
                    <p class="field-hint">必须填完整地址。截图里只填根域名不够，要带 <code>/api/bot/wecom/event</code></p></div>
                  <div class="field"><label>Token（企微后台提供）</label>
                    <input name="wecomCallbackToken" type="text" autocomplete="off" value="${esc(wc.callbackToken || '')}" placeholder="企微页面「随机获取」生成">
                    <p class="field-hint">用于回调签名校验</p></div>
                  <div class="field"><label>EncodingAESKey（企微后台提供）</label>
                    <input name="wecomEncodingAesKey" type="text" autocomplete="off" value="${esc(wc.encodingAesKey || '')}" placeholder="43 位字符">
                    <p class="field-hint">用于消息体加解密</p></div>
                </div>
                <div class="notice">这里的 Token 是<b>企业微信后台生成的回调 Token</b>，和上面「通用接入」的系统 Token 不是同一个：前者用于验证企微回调来源，后者用于我们自己接口的鉴权。两边都要配置。</div>
              </div>
            </section>
            <section class="card">
              <div class="card-head"><div><h3>官方教程 · 智能机器人</h3><p>按官方文档完成 API 模式与 URL 回调配置</p></div></div>
              <div class="card-body">
                <div class="setting-row"><span>① API 模式</span><b><a href="https://developer.work.weixin.qq.com/document/path/62132" target="_blank" rel="noopener">企业微信官方：API 模式与凭证 ↗</a></b></div>
                <div class="setting-row"><span>② URL 回调</span><b><a href="https://developer.work.weixin.qq.com/document/path/101840" target="_blank" rel="noopener">企业微信官方：URL 回调配置 ↗</a></b></div>
                <div class="setting-row"><span>③ 接收消息</span><b><a href="https://developer.work.weixin.qq.com/document/path/62163" target="_blank" rel="noopener">企业微信官方：接收消息格式 ↗</a></b></div>
                <div class="setting-row"><span>④ 加解密</span><b><a href="https://developer.work.weixin.qq.com/document/path/101033" target="_blank" rel="noopener">企业微信官方：回调与回复加解密 ↗</a></b></div>
                <div class="setting-row"><span>⑤ 主动回复</span><b><a href="https://developer.work.weixin.qq.com/document/path/101138" target="_blank" rel="noopener">企业微信官方：主动回复消息 ↗</a></b></div>
                <div class="notice">后台点「保存」时，企微会先发验证请求到上面的 URL；通过后才算配置成功。回调地址必须公网可访问。</div>
              </div>
            </section>
            <section class="card">
              <div class="card-head"><div><h3>可选：自建应用凭证</h3><p>只有不走智能机器人、改用自建应用消息回调时才需要</p></div>
                ${wc.corpId ? badge('已填 CorpID', 'success') : badge('未填', 'neutral')}</div>
              <div class="card-body">
                <div class="form-grid settings-form">
                  <div class="field"><label>CorpID</label><input name="wecomCorpId" value="${esc(wc.corpId || '')}"></div>
                  <div class="field"><label>应用 Secret</label><input name="wecomSecret" type="password" autocomplete="new-password" placeholder="${hint(wc.hasSecret, wc.secretMask)}"></div>
                  <div class="field span2"><label>AgentID</label><input name="wecomAgentId" value="${esc(wc.agentId || '')}"></div>
                </div>
              </div>
            </section>
            <section class="card">
              <div class="card-head"><div><h3>群机器人推送（可选）</h3><p>新单据、库存预警、月度结账推送到群；与对话开单互不影响</p></div>
                ${old.enabled ? badge('推送已启用', 'success') : badge('推送未启用', 'neutral')}</div>
              <div class="card-body">
                <div class="form-grid settings-form">
                  <div class="field span2"><label class="check" style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="wecomEnabled" ${old.enabled ? 'checked' : ''}> 启用企业微信推送</label></div>
                  <div class="field span2"><label>群机器人 Webhook</label>
                    <input name="webhook" value="${esc(old.webhook || '')}" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…">
                    <p class="field-hint">企业微信群 → 右上角设置 → 群机器人 → 添加机器人，复制 Webhook</p></div>
                  <div class="field span2"><label>推送事件</label>
                    <div style="display:flex;gap:18px;flex-wrap:wrap;padding-top:6px">
                      <label class="check"><input type="checkbox" name="evDocCreated" ${ev.docCreated !== false ? 'checked' : ''}> 新单据</label>
                      <label class="check"><input type="checkbox" name="evLowStock" ${ev.lowStock !== false ? 'checked' : ''}> 库存预警</label>
                      <label class="check"><input type="checkbox" name="evMonthSettled" ${ev.monthSettled !== false ? 'checked' : ''}> 月度结账</label>
                    </div></div>
                  <div class="field span2"><label class="check" style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="replyEnabled" ${old.replyEnabled ? 'checked' : ''}> 机器人回复后同时推送到群</label></div>
                </div>
              </div>
            </section>
          </div>
        </div>

        <div class="bot-panel" data-bot-panel="feishu" hidden>
          <div class="settings-grid">
            <section class="card">
              <div class="card-head"><div><h3>飞书 · 企业自建应用</h3><p>添加机器人能力，订阅接收消息事件</p></div>
                ${fs.appId ? badge('已填 App ID', 'success') : badge('待配置', 'neutral')}</div>
              <div class="card-body">
                <div class="form-grid settings-form">
                  <div class="field"><label>App ID</label><input name="feishuAppId" value="${esc(fs.appId || '')}" placeholder="cli_xxxxxxxx"></div>
                  <div class="field"><label>App Secret</label><input name="feishuAppSecret" type="password" autocomplete="new-password" placeholder="${hint(fs.hasAppSecret, fs.appSecretMask)}"></div>
                  <div class="field"><label>Verification Token</label><input name="feishuVerificationToken" type="password" autocomplete="new-password" placeholder="${hint(fs.hasVerificationToken, '已配置')}"></div>
                  <div class="field"><label>Encrypt Key</label><input name="feishuEncryptKey" type="password" autocomplete="new-password" placeholder="${hint(fs.hasEncryptKey, '已配置')}"></div>
                  <div class="field span2"><label>事件订阅地址</label>
                    <input value="${esc(origin + '/api/bot/feishu/event')}" readonly>
                    <p class="field-hint">订阅方式选「将事件发送至开发者服务器」；事件添加「接收消息 im.message.receive_v1」</p></div>
                </div>
              </div>
            </section>
            <section class="card">
              <div class="card-head"><div><h3>官方教程 · 飞书</h3><p>按官方文档创建企业自建应用并配置事件</p></div></div>
              <div class="card-body">
                <div class="setting-row"><span>① 创建应用</span><b><a href="https://open.feishu.cn/document/uQjL04CN/ukzM04SOzQjL5MDN?lang=zh-CN" target="_blank" rel="noopener">飞书官方：创建企业自建应用 ↗</a></b></div>
                <div class="setting-row"><span>② 开发流程</span><b><a href="https://open.feishu.cn/document/develop-process/self-built-application-development-process?lang=zh-CN" target="_blank" rel="noopener">飞书官方：自建应用开发流程 ↗</a></b></div>
                <div class="setting-row"><span>③ 事件订阅</span><b><a href="https://open.feishu.cn/document/server-docs/event-subscription-guide/overview?lang=zh-CN" target="_blank" rel="noopener">飞书官方：事件订阅概述 ↗</a></b></div>
                <div class="setting-row"><span>④ 添加事件</span><b><a href="https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/subscription-event-case?lang=zh-CN" target="_blank" rel="noopener">飞书官方：添加事件 ↗</a></b></div>
                <div class="notice">凭证在「凭证与基础信息」页；Verification Token / Encrypt Key 在「事件与回调 → 加密策略」。配置后需创建版本并发布才生效。</div>
              </div>
            </section>
          </div>
        </div>

        <section class="card">
          <div class="card-head"><div><h3>群里怎么用</h3><p>两步确认，避免识别错了直接落单</p></div></div>
          <div class="card-body">
            <div class="setting-row"><span>① 开单</span><b>@机器人 给杭州安泰出货 智能网关 2 台 单价 980</b></div>
            <div class="setting-row"><span>② 预览</span><b>机器人回客户、商品、数量、单价与价税合计</b></div>
            <div class="setting-row"><span>③ 确认</span><b>回复「确认」生成待审核草稿，「取消」放弃</b></div>
            <div class="notice">接口鉴权：<code>POST /api/bot/message</code>，请求体 <code>{"token":"…","text":"…"}</code>；确认用 <code>/api/bot/confirm</code>。回复「确认 / 取消」会自动带出该群最近一张预览。</div>
          </div>
        </section>
      </form>`;
  }

  function settingsBackupHTML() {
    return `
      ${pageHead(
        '数据备份与恢复',
        '本地恢复点、导出账套，以及从其他电脑上传的备份文件恢复',
        `<button class="btn subtle" data-action="export-backup">${icon('doc')} 导出当前账套</button>
         <button class="btn subtle" data-action="backup-now">${icon('refresh')} 立即备份</button>`
      )}
      <section class="card backup-upload-card">
        <div class="card-head">
          <div><h3>从文件恢复账套</h3><p>选择本机导出的 .json 账套，或 data/backups 目录下的备份文件</p></div>
          <span class="badge info">需登录密码</span>
        </div>
        <div class="card-body">
          <div id="backupUploadBox">${backupUploadBoxHTML()}</div>
          <div class="import-hint backup-upload-hint">支持本系统各版本导出的 .json 账套（含旧版备份文件与 data 目录下的裸账套），最大 25MB；更新版本导出的文件也可按兼容模式读取。恢复会覆盖当前账套，系统会先自动备份现有数据；当前登录密码与引导状态不会被覆盖。</div>
        </div>
      </section>
      <section class="card backup-card">
        <div class="card-head">
          <div><h3>本地恢复点</h3><p>重置、导入与恢复前系统会自动生成恢复点</p></div>
          <span class="badge info" id="backupCount">${state.backups.length} 个恢复点</span>
        </div>
        <div class="card-body">
          <div id="latestBackup" class="latest-backup">${backupLatestHTML()}</div>
          <div id="backupList" class="backup-list">${backupListHTML()}</div>
        </div>
      </section>`;
  }

  function wechatSecurityCardHTML() {
    if (!state.cloudMode) return '';
    return `<section class="card">
      <div class="card-head"><div><h3>微信免登</h3><p>在微信中打开可一键进入，不用每次输账号密码</p></div><span id="wechatBindBadge" class="badge neutral">读取中</span></div>
      <div class="card-body" id="wechatBindBox"><div class="notice">正在读取绑定状态…</div></div>
    </section>`;
  }

  async function loadWechatBinding() {
    const box = $('#wechatBindBox');
    if (!box) return;
    const setBadge = (text, tone) => {
      const el = $('#wechatBindBadge');
      if (el) {
        el.className = `badge ${tone}`;
        el.textContent = text;
      }
    };
    if (!state.wechatEnabled) {
      setBadge('未配置', 'neutral');
      box.innerHTML = '<div class="notice">云端还没有配置微信公众号的 AppID / AppSecret。配置后即可在微信内一键登录；需要已认证服务号的网页授权权限。</div>';
      return;
    }
    try {
      const r = await api('/api/auth/wechat/binding');
      state.wechatBound = !!r.bound;
      if (r.bound) {
        setBadge('已绑定', 'success');
        box.innerHTML = `
          <div class="setting-row"><span>绑定状态</span><b>已绑定${r.nickname ? `（${esc(r.nickname)}）` : ''}</b></div>
          <div class="setting-row"><span>绑定时间</span><b>${esc(String(r.boundAt || '').slice(0, 10) || '—')}</b></div>
          <div class="notice">下次在微信中打开本系统会自动进入。换微信或共用设备时可解除绑定。</div>
          <div class="card-actions" style="justify-content:flex-end"><button class="btn danger" data-action="wechat-unbind">解除绑定</button></div>`;
      } else {
        setBadge('未绑定', 'warning');
        box.innerHTML = `
          <div class="setting-row"><span>绑定状态</span><b>未绑定</b></div>
          <div class="notice">绑定后，在微信中打开本系统会直接进入，不再要求输入账号密码。首次绑定需要在微信内完成。</div>
          <div class="card-actions" style="justify-content:flex-end"><button class="btn primary" data-action="wechat-bind">${icon('wechat')} 绑定微信</button></div>`;
      }
    } catch (err) {
      setBadge('读取失败', 'danger');
      box.innerHTML = `<div class="notice">读取绑定状态失败：${esc(err.message)}</div>`;
    }
  }

  function settingsSecurityHTML() {
    return `
      ${pageHead('账号与安全', '登录密码同时用于进入系统与恢复备份数据', `<button class="btn" data-action="logout">${icon('lock')} 退出登录</button>`)}
      <div class="settings-grid">
        <section class="card">
          <div class="card-head"><div><h3>修改登录密码</h3><p>${PASSWORD_RULE}</p></div>${badge('已启用密码保护', 'success')}</div>
          <div class="card-body">
            <form data-form="password" id="passwordForm">
              <div class="form-grid settings-form">
                <div class="field span2"><label>原密码</label><input name="oldPassword" type="password" autocomplete="current-password" placeholder="当前登录密码" required></div>
                <div class="field"><label>新密码</label><input name="newPassword" type="password" autocomplete="new-password" placeholder="至少 8 位，含大小写字母与数字" required></div>
                <div class="field"><label>确认新密码</label><input name="confirmPassword" type="password" autocomplete="new-password" placeholder="再次输入新密码" required></div>
              </div>
              <div class="pwd-rules">
                <span data-rule="len">至少 8 位</span>
                <span data-rule="lower">含小写字母</span>
                <span data-rule="upper">含大写字母</span>
                <span data-rule="digit">含数字</span>
              </div>
              <div class="card-actions" style="justify-content:flex-end">
                <button class="btn primary" type="submit">${icon('check')} 修改密码</button>
              </div>
            </form>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><h3>安全说明</h3><p>${state.cloudMode ? '云端多租户，数据按公司隔离' : '本地单机版，不连接云端'}</p></div></div>
          <div class="card-body">
            <div class="setting-row"><span>密码存储</span><b>${state.cloudMode ? '加盐哈希后存储，明文不落盘' : '加密后仅存于本机，不会上传云端'}</b></div>
            <div class="setting-row"><span>登录有效期</span><b>12 小时，超时需重新登录</b></div>
            <div class="setting-row"><span>恢复备份</span><b>需再次输入登录密码</b></div>
            <div class="notice">${state.cloudMode
              ? '忘记密码请联系公司管理员重置；微信免登只是快捷入口，不会绕过账号权限。'
              : '忘记密码无法找回：可删除 <code>data/db.json</code> 重新初始化，但会清空全部账套数据，请谨慎操作。'}</div>
          </div>
        </section>
        ${state.cloudMode ? emailSecurityCardHTML() : ''}
        ${state.cloudMode ? wechatSecurityCardHTML() : ''}
      </div>`;
  }

  function emailSecurityCardHTML() {
    return `<section class="card">
      <div class="card-head"><div><h3>绑定邮箱</h3><p>用于接收验证码、找回登录密码</p></div><span id="emailBindBadge" class="badge neutral">读取中</span></div>
      <div class="card-body" id="emailBindBox"><div class="notice">正在读取邮箱绑定状态…</div></div>
    </section>`;
  }

  async function loadAccountEmail() {
    const box = $('#emailBindBox');
    if (!box) return;
    const setBadge = (text, tone) => {
      const el = $('#emailBindBadge');
      if (el) {
        el.className = `badge ${tone}`;
        el.textContent = text;
      }
    };
    try {
      const r = await api('/api/account/email');
      state.accountEmail = r.email || '';
      state.mailConfigured = !!(r.mail && r.mail.configured);
      const mailNote = state.mailConfigured
        ? ''
        : `<div class="notice warn">系统还没有配置发件邮箱，暂时发不出验证码。请管理员在服务器写入 <code>data/mail.json</code>（126 邮箱需填客户端授权码）。</div>`;
      if (r.email) {
        setBadge('已绑定', 'success');
        box.innerHTML = `
          <div class="setting-row"><span>绑定邮箱</span><b>${esc(r.email)}</b></div>
          <div class="setting-row"><span>验证时间</span><b>${esc(String(r.verifiedAt || '').slice(0, 10) || '—')}</b></div>
          <div class="notice">忘记密码时，在登录页点「忘记密码」，用这个邮箱接收验证码即可重置。更换邮箱需要重新验证。</div>
          ${mailNote}
          <div class="card-actions" style="justify-content:flex-end">
            <button class="btn ghost" data-action="email-unbind">解除绑定</button>
            <button class="btn" data-action="email-change">更换邮箱</button>
          </div>`;
      } else {
        setBadge('未绑定', 'warning');
        box.innerHTML = `
          <div class="setting-row"><span>绑定邮箱</span><b>未绑定</b></div>
          <div class="notice">绑定邮箱后才能自助找回密码；否则忘记密码只能联系公司管理员重置。</div>
          ${mailNote}
          <div class="card-actions" style="justify-content:flex-end"><button class="btn primary" data-action="email-change">${icon('mail')} 立即绑定</button></div>`;
      }
    } catch (err) {
      setBadge('读取失败', 'danger');
      box.innerHTML = `<div class="notice">读取邮箱状态失败：${esc(err.message)}</div>`;
    }
  }

  /** 绑定/更换邮箱：邮箱 + 验证码 */
  function openEmailBindForm() {
    openFormModal({
      title: state.accountEmail ? '更换绑定邮箱' : '绑定邮箱',
      subtitle: '验证码会发送到新邮箱，验证通过后立即生效',
      size: 'sm',
      formAttrs: 'id="emailBindForm" autocomplete="off"',
      body: `
        <div class="field"><label>邮箱地址</label>
          <div class="code-row">
            <input name="email" type="email" autocomplete="email" value="${esc(state.accountEmail || '')}" placeholder="name@example.com" required>
            <button type="button" class="btn sm" id="emailSendCode">获取验证码</button>
          </div>
        </div>
        <div class="field"><label>邮箱验证码</label><input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字" required></div>
        <div class="notice">验证码 10 分钟内有效。绑定后请记牢，忘记密码就靠它。</div>`,
      footer: `<button class="btn" type="button" data-action="close-modal">取消</button>
        <button class="btn primary" type="submit">${icon('check')} 保存邮箱</button>`,
    });
    const form = $('#emailBindForm');
    if (!form) return;
    const send = $('#emailSendCode');
    if (send) send.onclick = () => sendEmailCode(form.elements.email.value, 'bind', send);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const email = String(form.elements.email.value || '').trim();
      const code = String(form.elements.code.value || '').trim();
      if (!emailCodeShape(email)) return toast('请填写正确的邮箱地址', 'error');
      if (!/^\d{6}$/.test(code)) return toast('请填写 6 位验证码', 'error');
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const r = await api('/api/account/email', { method: 'POST', body: { email, code } });
        state.accountEmail = r.email || email;
        closeModal();
        toast('邮箱已绑定');
        loadAccountEmail();
      } catch (err) {
        if (btn) btn.disabled = false;
        toast(err.message || '绑定失败', 'error');
      }
    };
  }

  /** 登录后提醒：云端账号还没绑定邮箱 */
  async function maybePromptEmail() {
    if (!state.cloudMode || state.emailTipShown) return;
    try {
      const r = await api('/api/account/email');
      state.accountEmail = r.email || '';
      state.mailConfigured = !!(r.mail && r.mail.configured);
      if (r.email) return;
      state.emailTipShown = true;
      const host = $('#app');
      if (!host || $('#emailTipBar')) return;
      const bar = document.createElement('div');
      bar.id = 'emailTipBar';
      bar.className = 'email-tipbar';
      bar.innerHTML = `${icon('mail')}<span>还没有绑定邮箱，忘记密码将无法自助找回。</span>
        <button class="btn sm" type="button" id="emailTipBind">去绑定</button>
        <button class="email-tip-close" type="button" id="emailTipClose" aria-label="关闭">×</button>`;
      host.appendChild(bar);
      const bind = $('#emailTipBind');
      if (bind) {
        bind.onclick = () => {
          bar.remove();
          location.hash = hashFor('settings', 'security');
          setTimeout(openEmailBindForm, 300);
        };
      }
      const close = $('#emailTipClose');
      if (close) close.onclick = () => bar.remove();
    } catch (_) {
      /* 未登录或接口不可用时静默 */
    }
  }

  function settingsContactHTML() {
    return `
      ${pageHead('问题与建议', '使用感受、功能建议与问题反馈，欢迎扫码直接联系作者')}
      <div class="contact-grid">
        <section class="card contact-card">
          <div class="contact-qr"><img src="${CONTACT.qr}" alt="微信二维码"></div>
          <div class="contact-main">
            <span class="eyebrow">微信扫码添加</span>
            <h3>${esc(CONTACT.name)}</h3>
            <p class="contact-sub">${esc(CONTACT.wechat)} · 浙江 杭州</p>
            <div class="contact-line">
              <span class="contact-label">手机 / 微信</span>
              <strong>${esc(CONTACT.phone)}</strong>
              <button class="btn sm ghost" data-action="copy-contact" data-copy="${esc(CONTACT.phone)}">复制</button>
              <a class="btn sm ghost" href="tel:${esc(CONTACT.phone)}">拨号</a>
            </div>
            <p class="contact-hint">添加时请备注「进销存」，方便快速通过。反馈内容包括：使用感受、功能建议、Bug 与改进想法。</p>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><h3>可以反馈什么</h3><p>你的每条建议都会被认真阅读</p></div></div>
          <div class="card-body">
            <ul class="contact-list">
              <li><b>功能建议</b><span>单据、报表、打印、合同模板等新需求</span></li>
              <li><b>使用体验</b><span>操作路径是否顺手、字段是否够用</span></li>
              <li><b>问题反馈</b><span>报错、数据异常、显示错乱</span></li>
              <li><b>定制需求</b><span>行业特殊流程与二次开发</span></li>
            </ul>
            <div class="notice">本程序仅供学习交流，不得用于商业用途；正式经营请使用合规的商用软件。</div>
          </div>
        </section>
      </div>`;
  }

  async function saveSettings(form) {
    const f = form || $('#settingsForm');
    if (!f) return;
    const scope = f.dataset.section || state.settingsSection || 'company';
    const value = (name) => (f.elements[name] ? f.elements[name].value.trim() : null);
    const payload = {};
    if (scope === 'company') {
      if (!value('companyName')) return toast('请填写公司名称', 'error');
      Object.assign(payload, {
        companyName: value('companyName'),
        shortName: value('shortName'),
        taxNo: value('taxNo'),
        phone: value('phone'),
        legalPerson: value('legalPerson'),
        address: value('address'),
        bank: value('bank'),
        bankAccount: value('bankAccount'),
        taxRate: n(value('taxRate')),
        taxBurdenRate: n(value('taxBurdenRate')),
      });
    } else if (scope === 'team') {
      Object.assign(payload, {
        operator: value('operator'),
        finance: value('finance'),
        warehouse: value('warehouse'),
      });
    } else if (scope === 'contract') {
      Object.assign(payload, {
        ...(state.contractBlocksDraft && state.contractBlocksDraft.contract ? { contractBlocks: state.contractBlocksDraft.contract } : {}),
        ...(state.contractBlocksDraft && state.contractBlocksDraft.quote ? { quoteBlocks: state.contractBlocksDraft.quote } : {}),
        ...(state.contractBlocksDraft && state.contractBlocksDraft.delivery ? { deliveryBlocks: state.contractBlocksDraft.delivery } : {}),
        contractVersion: $('#contractVersionInput')?.value || 'V1.0',
        contractLogo: state.contractLogoDraft != null ? state.contractLogoDraft : state.data.settings.contractLogo || '',
      });
    } else if (scope === 'ai') {
      const body = {
        enabled: !!(f.elements.enabled && f.elements.enabled.checked),
        provider: value('provider') || 'deepseek',
        baseUrl: value('baseUrl') || '',
        model: value('model') || '',
        timeout: n(value('timeout')) || 30,
        freedom: value('freedom') || 'loose',
        historyTurns: n(value('historyTurns')),
      };
      const key = value('apiKey');
      if (key) body.apiKey = key; // 留空则不修改已保存的 Key
      if (body.historyTurns == null || Number.isNaN(body.historyTurns)) body.historyTurns = 6;
      const saved = await api('/api/ai/config', { method: 'POST', body });
      toast(saved && saved.enabled ? 'AI 配置已保存并启用' : 'AI 配置已保存');
      await refreshData();
      return;
    } else if (scope === 'wecom') {
      const body = {
        enabled: !!(f.elements.enabled && f.elements.enabled.checked),
        webhook: value('webhook') || '',
        replyEnabled: !!(f.elements.replyEnabled && f.elements.replyEnabled.checked),
        events: {
          docCreated: !!(f.elements.evDocCreated && f.elements.evDocCreated.checked),
          lowStock: !!(f.elements.evLowStock && f.elements.evLowStock.checked),
          monthSettled: !!(f.elements.evMonthSettled && f.elements.evMonthSettled.checked),
        },
      };
      const botToken = value('botToken');
      if (botToken) body.botToken = botToken; // 留空则不修改已保存的 Token
      await api('/api/wecom/config', { method: 'POST', body });
      toast('企业微信配置已保存');
      await refreshData();
      return;
    } else if (scope === 'bot') {
      const body = {
        enabled: !!(f.elements.enabled && f.elements.enabled.checked),
        feishu: {
          appId: value('feishuAppId') || '',
          appSecret: value('feishuAppSecret') || '',
          verificationToken: value('feishuVerificationToken') || '',
          encryptKey: value('feishuEncryptKey') || '',
        },
        wecom: {
          corpId: value('wecomCorpId') || '',
          secret: value('wecomSecret') || '',
          agentId: value('wecomAgentId') || '',
          callbackToken: value('wecomCallbackToken') || '',
          encodingAesKey: value('wecomEncodingAesKey') || '',
        },
      };
      const tk = value('token');
      if (tk && !/^[A-Za-z0-9_-]{16,80}$/.test(tk)) {
        toast('Token 需 16-80 位，且只能包含字母、数字、- 和 _', 'error');
        return;
      }
      if (tk) body.token = tk;
      await api('/api/bot/config', { method: 'POST', body });
      const push = {
        enabled: !!(f.elements.wecomEnabled && f.elements.wecomEnabled.checked),
        webhook: value('webhook') || '',
        replyEnabled: !!(f.elements.replyEnabled && f.elements.replyEnabled.checked),
        events: {
          docCreated: !!(f.elements.evDocCreated && f.elements.evDocCreated.checked),
          lowStock: !!(f.elements.evLowStock && f.elements.evLowStock.checked),
          monthSettled: !!(f.elements.evMonthSettled && f.elements.evMonthSettled.checked),
        },
      };
      if (tk) push.botToken = tk;
      await api('/api/wecom/config', { method: 'POST', body: push });
      state.botConfig = null;
      toast('机器人接入配置已保存');
      await refreshData();
      setTimeout(loadBotConfig, 0);
      return;
    }
    if (!Object.keys(payload).length) return;
    await api('/api/settings', { method: 'PATCH', body: payload });
    state.contractLogoDraft = null;
    toast('已保存');
    await refreshData();
  }

  async function changePassword(form) {
    const v = (name) => (form.elements[name] ? form.elements[name].value : '');
    const next = v('newPassword');
    const err = checkPassword(next);
    if (err) return toast(err, 'error');
    if (next !== v('confirmPassword')) return toast('两次输入的新密码不一致', 'error');
    const res = await api('/api/auth/password', {
      method: 'PATCH',
      body: { oldPassword: v('oldPassword'), newPassword: next },
    });
    if (res.token) writeToken(res.token);
    form.reset();
    toast('登录密码已更新');
  }

  /* ---------------- v2.2.3 账号菜单：临时锁定 / 退出登录 ---------------- */
  function closeUserMenu() {
    const menu = $('#userMenu');
    const btn = $('#userMenuBtn');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function toggleUserMenu() {
    const menu = $('#userMenu');
    if (!menu) return;
    const open = !!menu.hidden;
    menu.hidden = !open;
    const btn = $('#userMenuBtn');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function setBackgroundInert(on) {
    Array.from(document.body.children || []).forEach((el) => {
      if (!el || el.id === 'lockRoot' || (el.classList && el.classList.contains('toast-root'))) return;
      if (on) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    });
  }

  function showLockError(message) {
    const root = $('#lockRoot');
    if (!root) return;
    let box = root.querySelector ? root.querySelector('.gate-error') : null;
    if (!box) {
      box = document.createElement('div');
      box.className = 'gate-error';
      const form = root.querySelector ? root.querySelector('#lockForm') : null;
      const anchor = form && form.querySelector ? form.querySelector('button[type="submit"]') : null;
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor);
      else root.appendChild(box);
    }
    box.textContent = message;
  }

  function closeLockScreen() {
    const root = $('#lockRoot');
    if (root) {
      root.hidden = true;
      root.innerHTML = '';
    }
    document.body.classList.remove('is-locked');
    setBackgroundInert(false);
  }

  function lockScreen() {
    closeUserMenu();
    const root = $('#lockRoot');
    if (!root) return;
    const settings = (state.data && state.data.settings) || {};
    const user = settings.currentUser || {};
    const name = user.name || (settings.team || {}).operator || '操作人';
    const company = settings.companyName || '钉我进销存';
    root.hidden = false;
    // 只盖一层遮罩：不清数据、不切页面、不关标签，解锁后原样继续
    root.innerHTML = `<div class="gate-card login lock-card">
      <div class="gate-body">
        <div class="lock-mark">${icon('lock')}</div>
        <div class="lock-title">账户已临时锁定</div>
        <p class="lock-sub">当前页面、标签与未保存的内容都保持原样<br>输入登录密码即可回到原来的位置</p>
        <div class="lock-user"><div class="avatar">${esc(String(name).charAt(0) || '·')}</div><b>${esc(name)}</b></div>
        <form id="lockForm" autocomplete="off">
          <div class="field"><label>登录密码</label><input id="lockPassword" name="password" type="password" autocomplete="current-password" placeholder="请输入登录密码" required autofocus></div>
          <button class="btn primary block" type="submit" data-action="unlock-screen">${icon('lock')} 解锁并返回</button>
        </form>
        <p class="lock-foot">${esc(company)} · 锁定期间页面内容不会改变</p>
      </div>
    </div>`;
    const form = $('#lockForm');
    if (form) form.onsubmit = (e) => { e.preventDefault(); unlockScreen(); };
    document.body.classList.add('is-locked');
    setBackgroundInert(true);
    setTimeout(() => { const input = $('#lockPassword'); if (input) input.focus(); }, 60);
  }

  async function unlockScreen() {
    if (lockBusy) return;
    const root = $('#lockRoot');
    if (!root || root.hidden) return;
    const input = $('#lockPassword');
    const password = input ? String(input.value || '') : '';
    if (!password) {
      showLockError('请输入登录密码');
      if (input) input.focus();
      return;
    }
    lockBusy = true;
    const btn = root.querySelector ? root.querySelector('button[type="submit"]') : null;
    if (btn) btn.disabled = true;
    try {
      const cloud = !!state.cloudMode;
      const current = (state.data && state.data.settings && state.data.settings.currentUser) || {};
      const username = cloud ? String((state.currentUser && state.currentUser.username) || current.username || '') : '';
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cloud ? { username, password } : { password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '密码不正确');
      if (data.token) writeToken(data.token);
      closeLockScreen();
      toast('已解锁，已回到原来的页面');
    } catch (err) {
      showLockError(err.message || '解锁失败，请重试');
      if (input) { input.value = ''; input.focus(); }
    } finally {
      lockBusy = false;
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  async function logout() {
    try {
      await api('/api/auth/logout', { method: 'POST', body: {} });
    } catch (_) { /* 登录态可能已失效 */ }
    writeToken('');
    closeUserMenu();
    closeChat();
    closeLockScreen();
    // 退出登录 = 全新会话：清掉标签、筛选、对话与临时表单，登录后回到经营概览
    state.data = null;
    state.tabs = [];
    state.activeTabId = '';
    state.tabSeq = 0;
    state.tabForms = {};
    state.formDirty = false;
    state.filters = JSON.parse(JSON.stringify(DEFAULT_FILTERS));
    state.page = {};
    state.sort = {};
    state.expandedDocs = new Set();
    state.bulk = new Set();
    state.trendRange = 'month';
    state.chat = { messages: [], suggestions: CHAT_DEFAULT.slice(), loading: false, open: false, seq: 0 };
    state.view = 'dashboard';
    state.settingsSection = 'company';
    try {
      history.replaceState(null, '', '#/dashboard');
    } catch (_) {
      location.hash = '#/dashboard';
    }
    const bar = $('#tabbar');
    if (bar) bar.innerHTML = '';
    const host = $('#tabFormHost');
    if (host) host.innerHTML = '';
    const modal = $('#modalRoot');
    if (modal) { modal.innerHTML = ''; modal.classList.remove('open'); }
    if (confirmRoot) { confirmRoot.classList.remove('open'); confirmRoot.innerHTML = ''; }
    activeConfirmCancel = null;
    const quick = document.querySelector('.quick-partner-overlay');
    if (quick && quick.remove) quick.remove();
    document.body.classList.remove('tab-form-open', 'orders-fullscreen', 'view-orders', 'sidebar-open', 'gated');
    const app = $('#app');
    if (app) app.innerHTML = '';
    showLogin('已退出登录');
  }

  function filterBtn(view, key, label) {
    const f = state.filters[view] || {};
    const isOn =
      (key === 'date' && (f.from || f.to)) ||
      (key === 'amount' && (f.amountMin !== '' || f.amountMax !== '')) ||
      (key === 'pay' && filterArr(f.payStatus).length > 0) ||
      (key === 'invoice' && filterArr(f.invoiceStatus).length > 0) ||
      (key === 'status' && filterArr(f.status).length > 0);
    if (view === 'items') {
      const on =
        (key === 'cat' && f.cat && f.cat !== 'all') ||
        (key === 'stock' && f.stockState && f.stockState !== 'all') ||
        (key === 'value' && ((f.valueMin || '') !== '' || (f.valueMax || '') !== ''));
      return `<button type="button" class="th-filter ${on ? 'on' : ''}" data-action="col-filter" data-group="${view}" data-filter-key="${key}" title="筛选${label}">${icon('search')}</button>`;
    }
    return `<button type="button" class="th-filter ${isOn ? 'on' : ''}" data-action="col-filter" data-group="${view}" data-filter-key="${key}" title="筛选${label}">${icon('search')}</button>`;
  }

  function sortHeader(view, key, label, align = '', filterKey = '') {
    return `<th class="${align}" data-head-key="${esc(key)}" ${filterKey ? `data-head-filter="${esc(filterKey)}"` : ''}><span class="th-line">${label}</span></th>`;
  }

  function sortList(list, view, keyMap = {}) {
    const s = state.sort[view];
    if (!s || !s.key) return list;
    const get = keyMap[s.key] || ((d) => d[s.key]);
    return [...list].sort((a, b) => {
      const av = get(a);
      const bv = get(b);
      let cmp;
      if (typeof av === 'number' || typeof bv === 'number') cmp = n(av) - n(bv);
      else cmp = String(av == null ? '' : av).localeCompare(String(bv == null ? '' : bv), 'zh-CN');
      return cmp * s.dir;
    });
  }

  async function uploadContractLogo(file) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) return toast('请上传 PNG、JPG 或 WebP 图片', 'error');
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = dataUrl;
    });
    state.logoCrop = { img, zoom: 1, ox: 0, oy: 0 };
    openContentModal({
      title: '裁切公司 Logo',
      subtitle: '固定比例 3.5 : 1，拖动图片选择区域，可缩放',
      size: 'sm',
      body: `<div class="logo-crop-body">
        <canvas id="logoCropCanvas" width="560" height="160"></canvas>
        <div class="logo-crop-tools">
          <label>缩放 <input id="logoZoom" type="range" min="1" max="3" step="0.01" value="1"></label>
          <span>拖动图片调整位置</span>
        </div>
        <div class="logo-crop-note">确认后自动压缩为 420×120 JPEG，用于合同页眉，不会超过页眉线。</div>
      </div>`,
      footer: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" data-action="logo-crop-confirm">${icon('check')} 使用此裁切</button>`,
    });
    setTimeout(bindLogoCrop, 30);
  }

  function bindLogoCrop() {
    const canvas = $('#logoCropCanvas');
    const zoom = $('#logoZoom');
    if (!canvas || !state.logoCrop) return;
    drawLogoCrop();
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, ox: state.logoCrop.ox, oy: state.logoCrop.oy };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || !state.logoCrop) return;
      const rect = canvas.getBoundingClientRect();
      const k = canvas.width / rect.width;
      state.logoCrop.ox = drag.ox + (e.clientX - drag.x) * k;
      state.logoCrop.oy = drag.oy + (e.clientY - drag.y) * k;
      drawLogoCrop();
    });
    canvas.addEventListener('pointerup', () => { drag = null; });
    canvas.addEventListener('pointercancel', () => { drag = null; });
    zoom?.addEventListener('input', () => {
      if (!state.logoCrop) return;
      state.logoCrop.zoom = Number(zoom.value) || 1;
      drawLogoCrop();
    });
  }

  function logoCropGeometry() {
    const canvas = $('#logoCropCanvas');
    const c = state.logoCrop;
    if (!canvas || !c) return null;
    const base = Math.max(canvas.width / c.img.width, canvas.height / c.img.height);
    const scale = base * c.zoom;
    const dw = c.img.width * scale;
    const dh = c.img.height * scale;
    const maxX = Math.max(0, (dw - canvas.width) / 2);
    const maxY = Math.max(0, (dh - canvas.height) / 2);
    c.ox = Math.max(-maxX, Math.min(maxX, c.ox));
    c.oy = Math.max(-maxY, Math.min(maxY, c.oy));
    return { canvas, scale, dw, dh, x: (canvas.width - dw) / 2 + c.ox, y: (canvas.height - dh) / 2 + c.oy };
  }

  function drawLogoCrop() {
    const g = logoCropGeometry();
    if (!g) return;
    const { canvas, dw, dh, x, y } = g;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(state.logoCrop.img, x, y, dw, dh);
    ctx.strokeStyle = 'rgba(47,91,234,.85)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);
  }

  function confirmLogoCrop() {
    const g = logoCropGeometry();
    if (!g) return;
    const out = document.createElement('canvas');
    out.width = 420;
    out.height = 120;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 420, 120);
    const k = 420 / g.canvas.width;
    ctx.drawImage(state.logoCrop.img, g.x * k, g.y * k, g.dw * k, g.dh * k);
    state.contractLogoDraft = out.toDataURL('image/jpeg', 0.82);
    const box = $('.contract-logo-box');
    if (box) box.innerHTML = `<img src="${state.contractLogoDraft}" alt="公司 Logo">`;
    closeModal();
    toast('Logo 已裁切并压缩，点击保存设置后生效');
  }

  function clearContractLogo() {
    state.contractLogoDraft = '';
    const box = $('.contract-logo-box');
    if (box) box.innerHTML = '<span>未上传 Logo</span>';
    toast('Logo 已移除，点击保存设置后生效');
  }

  async function uploadContractTemplate(file) {
    if (!file) return;
    if (!/\.docx$/i.test(file.name)) return toast('请上传 .docx 格式的 Word 文档', 'error');
    const dataBase64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const res = await api('/api/contract/parse', { method: 'POST', body: { filename: file.name, dataBase64 } });
    const intro = String(res.text || '').split(/\n+/).map((x) => x.trim()).filter(Boolean);
    const blocks = [{ type: 'brand', text: '' }, { type: 'title', text: '购 销 合 同' }, { type: 'no', text: '合同编号：{{contractNo}}' },
      { type: 'parties', text: '' },
      ...intro.map((line) => ({ type: /^[一二三四五六七八九十]+、/.test(line) ? 'section' : 'paragraph', text: line })),
      { type: 'products', text: '' }, { type: 'invoice', text: '开票信息（甲乙双方）' }, { type: 'signatures', text: '' }, { type: 'footer', text: '{{company}}' }];
    state.contractLayoutKind = 'contract';
    state.contractBlocksDraft = { ...(state.contractBlocksDraft || {}), contract: blocks };
    toast('Word 文字已提取为排版模块，请在编辑排版中确认后保存');
    renderContractLayoutEditor('contract');
  }

  function backupLatestHTML() {
    const b = state.backups[0];
    if (state.backupsLoading) return `<div class="import-hint">正在读取恢复点…</div>`;
    if (!b) return `<div class="import-hint">还没有备份。点击「立即备份」创建第一个恢复点；之后每次重置、导入或恢复前系统也会自动备份。</div>`;
    return `<div class="latest-backup-main">
        <span class="eyebrow">最近恢复点</span>
        <strong>${esc(b.at)}</strong>
        <p>${esc(b.label)} · ${backupCounts(b)} · ${fileSize(b.size)}</p>
      </div>
      <button class="btn primary sm" data-action="restore-backup" data-name="${esc(b.name)}" data-at="${esc(b.at)}">恢复到此时</button>`;
  }

  function backupListHTML() {
    if (state.backupsLoading && !state.backups.length) return `<div class="import-hint">正在读取恢复点…</div>`;
    if (!state.backups.length) return `<div class="import-hint">暂无备份记录。</div>`;
    return `<div class="table-wrap"><table class="data backup-table">
      <thead><tr><th>备份日期</th><th>类型</th><th>数据量</th><th>大小</th><th class="right">操作</th></tr></thead>
      <tbody>${state.backups
        .map(
          (b) => `<tr>
            <td><span class="strong">${esc(b.at)}</span><span class="sub">${esc(b.name)}</span></td>
            <td>${badge(b.label, b.reason === 'manual' ? 'success' : b.reason.startsWith('pre-') ? 'warning' : 'neutral')}</td>
            <td>${backupCounts(b)}</td>
            <td class="num">${fileSize(b.size)}</td>
            <td class="right"><button class="btn sm ghost" data-action="restore-backup" data-name="${esc(b.name)}" data-at="${esc(b.at)}">恢复</button></td>
          </tr>`
        )
        .join('')}</tbody>
    </table></div>`;
  }

  function renderBackupArea() {
    const count = $('#backupCount');
    if (count) count.textContent = `${state.backups.length} 个恢复点`;
    const latest = $('#latestBackup');
    if (latest) latest.innerHTML = backupLatestHTML();
    const list = $('#backupList');
    if (list) list.innerHTML = backupListHTML();
  }

  async function loadBackups() {
    state.backupsLoading = true;
    renderBackupArea();
    try {
      const res = await api('/api/backups');
      state.backups = res.backups || [];
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      state.backupsLoading = false;
      renderBackupArea();
    }
  }

  async function backupNow() {
    try {
      const res = await api('/api/backups', { method: 'POST', body: {} });
      state.backups = res.backups || [];
      renderBackupArea();
      toast(`已创建备份：${res.backup ? res.backup.at : '刚刚'}`);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function restoreBackup(name, at) {
    if (!name) return;
    const ok = await confirmDialog({
      title: '恢复数据备份',
      message: `将把账套恢复为 ${at || name} 的备份。当前数据会先自动备份，不会直接丢失。`,
      confirmText: '继续',
      danger: true,
    });
    if (!ok) return;
    const password = await promptPassword({
      title: '验证登录密码',
      message: '恢复备份会覆盖当前账套，请输入登录密码确认身份',
      confirmText: '验证并恢复',
    });
    if (!password) return;
    try {
      await api(`/api/backups/${encodeURIComponent(name)}/restore`, { method: 'POST', body: { password } });
      await loadData();
      render();
      toast(`已恢复到 ${at || name}`);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function readBackupFile(file) {
    if (!file) return;
    if (!/\.json$/i.test(file.name)) return toast('请选择 .json 格式的账套备份文件', 'error');
    if (file.size > 25 * 1024 * 1024) return toast('文件超过 25MB，请检查是否选错文件', 'error');
    try {
      const [dataBase64, text] = await Promise.all([
        new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = reject;
          reader.readAsDataURL(file);
        }),
        file.text(),
      ]);
      let preview;
      try {
        const parsed = JSON.parse(text);
        // 兼容「版本化信封」与旧版「裸账套」：真实账套在 data 里或在顶层
        const inner = parsed && parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
          ? parsed.data : null;
        const wrapped = !!inner && (inner.settings || Array.isArray(inner.items))
          && !parsed.settings && !Array.isArray(parsed.items);
        const d = wrapped ? inner : parsed;
        if (parsed && parsed.format != null && parsed.format !== 'dingwo-erp-backup') {
          preview = { invalid: true, message: '不支持的备份格式' };
        } else if (!d || !d.settings || !Array.isArray(d.items) || !Array.isArray(d.partners)) {
          preview = { invalid: true };
        } else {
          const orders = ['purchases', 'sales', 'receipts', 'payments', 'invoices']
            .reduce((s, k) => s + (Array.isArray(d[k]) ? d[k].length : 0), 0);
          preview = {
            companyName: String(d.settings.companyName || ''),
            items: d.items.length,
            partners: d.partners.length,
            orders,
            appVersion: String((wrapped && parsed.appVersion) || ''),
            label: String((wrapped && parsed.source) || ''),
          };
        }
      } catch (_) {
        preview = { invalid: true };
      }
      state.backupUpload = { filename: file.name, size: file.size, dataBase64, preview };
      renderBackupUploadArea();
      if (preview.invalid) toast('文件内容不是有效的账套备份，请重新选择', 'error');
    } catch (err) {
      toast(err.message || '读取文件失败', 'error');
    }
  }

  async function uploadBackup() {
    const up = state.backupUpload;
    if (!up) return toast('请先选择备份文件', 'error');
    if (up.preview && up.preview.invalid) return toast('文件内容不是有效的账套备份', 'error');
    const summary = up.preview
      ? `公司「${up.preview.companyName || '未命名'}」，商品 ${n(up.preview.items)} / 往来单位 ${n(up.preview.partners)} / 单据 ${n(up.preview.orders)}`
      : `${fileSize(up.size)}`;
    const ok = await confirmDialog({
      title: '从文件恢复账套',
      message: `将使用「${up.filename}」覆盖当前账套（${summary}）。当前数据会先自动备份，且需要验证登录密码。`,
      confirmText: '继续',
      danger: true,
    });
    if (!ok) return;
    const password = await promptPassword({
      title: '验证登录密码',
      message: '上传恢复会覆盖当前账套，请输入登录密码确认身份',
      confirmText: '验证并恢复',
    });
    if (!password) return;
    try {
      const res = await api('/api/backups/upload', {
        method: 'POST',
        body: { filename: up.filename, dataBase64: up.dataBase64, password },
      });
      state.backupUpload = null;
      await loadData();
      render();
      const imported = res.imported || {};
      const warnings = Array.isArray(imported.warnings) ? imported.warnings : [];
      toast(`已从文件恢复：${imported.companyName || imported.filename || '账套'}${warnings.length ? `（${warnings.join('；')}）` : ''}`);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function exportBackup() {
    const token = readToken();
    const link = document.createElement('a');
    link.href = `/api/backups/export?token=${encodeURIComponent(token)}`;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast('账套文件已开始下载，请妥善保管');
  }

  /* ------------------------------------------------------------
     一键录入：文字 / Excel
     ------------------------------------------------------------ */
  const IMPORT_TEXT = {
    partners:
      '宁波启明智能科技有限公司，联系人 王工，电话 13800001111，地址 浙江省宁波市高新区扬帆路 999 号\n\n杭州云帆科技有限公司，联系人 李经理，电话 13900002222，地址 浙江省杭州市滨江区江陵路 188 号',
    items:
      '智能网关 XG-200，单位 台，分类 智能硬件，进价 680，售价 980，安全库存 10，期初库存 5\n\n工业交换机 IES-8口，单位 台，进价 420，售价 650，安全库存 8',
  };

  function openImportModal(kind = 'partners') {
    importCtx = { kind: kind === 'items' ? 'items' : 'partners', mode: 'text', text: '', file: null, preview: null, defaultType: 'customer' };
    openContentModal({
      title: '一键录入',
      subtitle: '粘贴文字自动识别，或上传 Excel / CSV 批量提取字段；先预览，再确认导入。',
      size: 'lg',
      body: `<div id="importBody">${importBodyHTML()}</div>`,
      footer: `<button class="btn" data-action="close-modal">取消</button>
        <button class="btn" id="importPreviewBtn">解析预览</button>
        <button class="btn primary" id="importCommitBtn" disabled>确认导入</button>`,
    });
    bindImportShell();
    paintImport();
  }

  function importBodyHTML() {
    return `<div class="import-kind" id="importKindTabs">
        <button class="on" data-import-kind="partners">${icon('users')} 客户 / 供应商</button>
        <button data-import-kind="items">${icon('box')} 商品资料</button>
      </div>
      <div class="import-mode" id="importModeTabs">
        <button class="on" data-import-mode="text">${icon('edit')} 文字识别</button>
        <button data-import-mode="excel">${icon('upload')} Excel / CSV</button>
        <a class="import-template" id="importTemplate" href="/api/import/template?kind=partners&token=${encodeURIComponent(readToken())}" download>${icon('doc')} 下载模板</a>
      </div>
      <div id="importFields"></div>
      <div id="importPreview" class="import-preview"></div>`;
  }

  function importFieldsHTML() {
    const isItems = importCtx.kind === 'items';
    if (importCtx.mode === 'excel') {
      return `<div class="file-drop" id="fileDrop">
          <input id="importFile" type="file" accept=".xlsx,.xlsm,.csv" hidden>
          <div class="file-orb">${icon('upload')}</div>
          <strong>选择 Excel 或 CSV 文件</strong>
          <p>支持 .xlsx / .xlsm / .csv，最大 8MB；表头会自动匹配系统字段。</p>
          <button class="btn sm" type="button" id="pickFileBtn">选择文件</button>
          <span class="file-name" id="importFileName">${importCtx.file ? esc(importCtx.file.name) : '尚未选择文件'}</span>
        </div>
        <p class="import-note">首行可以是标题，系统会在前 10 行内寻找表头。下载模板可查看完整字段。</p>`;
    }
    return `<div class="import-grid">
        <label class="field span2"><span>粘贴内容</span>
          <textarea id="importText" rows="7" placeholder="${esc(IMPORT_TEXT[importCtx.kind])}"></textarea>
        </label>
        ${!isItems ? `<label class="field"><span>默认类型</span>
          <select id="importDefaultType">
            <option value="customer" ${importCtx.defaultType === 'customer' ? 'selected' : ''}>客户</option>
            <option value="supplier" ${importCtx.defaultType === 'supplier' ? 'selected' : ''}>供应商</option>
            <option value="both" ${importCtx.defaultType === 'both' ? 'selected' : ''}>客户 + 供应商</option>
          </select>
        </label>` : ''}
      </div>
      <p class="import-note">多条记录用空行分隔；字段可写成「联系人 王工」「电话：138…」。地址会自动识别城市。</p>`;
  }

  function paintImport() {
    const body = $('#importBody');
    if (!body || !importCtx) return;
    $$('#importKindTabs [data-import-kind]').forEach((b) => b.classList.toggle('on', b.dataset.importKind === importCtx.kind));
    $$('#importModeTabs [data-import-mode]').forEach((b) => b.classList.toggle('on', b.dataset.importMode === importCtx.mode));
    const tpl = $('#importTemplate');
    if (tpl) tpl.href = `/api/import/template?kind=${importCtx.kind}&token=${encodeURIComponent(readToken())}`;
    const fields = $('#importFields');
    if (fields) fields.innerHTML = importFieldsHTML();
    const text = $('#importText');
    if (text) {
      text.value = importCtx.text || '';
      text.addEventListener('input', () => { importCtx.text = text.value; });
    }
    const type = $('#importDefaultType');
    if (type) type.addEventListener('change', () => { importCtx.defaultType = type.value; });
    const file = $('#importFile');
    const pick = $('#pickFileBtn');
    const openPicker = () => file && file.click();
    if (pick) pick.addEventListener('click', openPicker);
    if (file) file.addEventListener('change', onImportFile);
    const preview = $('#importPreview');
    if (preview) preview.innerHTML = importPreviewHTML();
    syncImportButtons();
  }

  function onImportFile() {
    const input = $('#importFile');
    const f = input && input.files && input.files[0];
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) {
      toast('文件不能超过 8MB', 'error');
      input.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      importCtx.file = { name: f.name, dataBase64: raw.slice(raw.indexOf(',') + 1) };
      const label = $('#importFileName');
      if (label) label.textContent = f.name;
      importCtx.preview = null;
      const preview = $('#importPreview');
      if (preview) preview.innerHTML = importPreviewHTML();
      syncImportButtons();
    };
    reader.readAsDataURL(f);
  }

  function importPreviewHTML() {
    const p = importCtx && importCtx.preview;
    if (!p) {
      return `<div class="import-hint">${icon('spark')}<span>解析后会在这里显示预览；导入前不会写入任何数据。</span></div>`;
    }
    if (!p.total) return `<div class="import-hint">没有识别到可导入的数据，请检查格式或下载模板。</div>`;
    const rows = p.rows.slice(0, 60);
    return `<div class="import-summary">
        <div><b>${p.total}</b><span>识别条数</span></div>
        <div class="ok"><b>${p.importable}</b><span>可导入</span></div>
        <div class="warn"><b>${p.merges}</b><span>补充角色</span></div>
        <div><b>${p.duplicates}</b><span>重复跳过</span></div>
        <div class="danger"><b>${p.invalid}</b><span>需修正</span></div>
      </div>
      ${p.sheetName ? `<p class="import-sheet">工作表：${esc(p.sheetName)}</p>` : ''}
      <div class="table-wrap import-table-wrap">
        <table class="data import-table">
          <thead><tr><th>状态</th><th>名称 / 商品</th><th>关键信息</th><th>提示</th></tr></thead>
          <tbody>${rows
            .map((r) => {
              const tone = r.status === 'new' ? 'success' : r.status === 'merge' ? 'info' : r.status === 'duplicate' ? 'neutral' : 'danger';
              const label = r.status === 'new' ? '新增' : r.status === 'merge' ? '补充角色' : r.status === 'duplicate' ? '跳过' : '错误';
              const detail =
                importCtx.kind === 'items'
                  ? `${esc(r.code || '系统生成编码')} · ${esc(r.spec || '无规格')} · ${esc(r.unit || '个')} · 进价 ${money(r.purchasePrice)} / 售价 ${money(r.salePrice)}`
                  : `${esc(r.type === 'both' ? '客户+供应商' : r.type === 'supplier' ? '供应商' : '客户')} · ${esc(r.contact || '无联系人')} · ${esc(r.city || '未识别城市')}`;
              return `<tr><td>${badge(label, tone)}</td><td><span class="strong">${esc(r.name || '—')}</span></td><td>${detail}</td><td class="import-row-msg">${esc(r.message || '—')}</td></tr>`;
            })
            .join('')}</tbody>
        </table>
      </div>
      ${p.rows.length > rows.length ? `<p class="import-note">仅展示前 ${rows.length} 条，导入时会处理全部 ${p.rows.length} 条。</p>` : ''}`;
  }

  function syncImportButtons() {
    const p = importCtx && importCtx.preview;
    const btn = $('#importCommitBtn');
    if (!btn) return;
    btn.disabled = !p || !p.importable;
    btn.textContent = p && p.importable ? `确认导入 ${p.importable} 条` : '确认导入';
  }

  async function parseImport() {
    if (!importCtx) return;
    const btn = $('#importPreviewBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '解析中…';
    }
    try {
      const payload = { kind: importCtx.kind, mode: importCtx.mode, defaultType: importCtx.defaultType, text: importCtx.text };
      if (importCtx.mode === 'excel') {
        if (!importCtx.file) throw new Error('请先选择 Excel 或 CSV 文件');
        payload.filename = importCtx.file.name;
        payload.dataBase64 = importCtx.file.dataBase64;
      }
      const p = await api('/api/import/preview', { method: 'POST', body: payload });
      importCtx.preview = p;
      const box = $('#importPreview');
      if (box) box.innerHTML = importPreviewHTML();
      syncImportButtons();
      if (!p.importable) toast('没有可导入的新数据，请检查预览提示', 'error');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '解析预览';
      }
    }
  }

  async function commitImport() {
    const p = importCtx && importCtx.preview;
    if (!p || !p.importable) return;
    const btn = $('#importCommitBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '导入中…';
    }
    try {
      const res = await api('/api/import/commit', { method: 'POST', body: { kind: importCtx.kind, defaultType: importCtx.defaultType, rows: p.rows } });
      toast(`导入完成：新增 ${res.created} 条，补充角色 ${res.merged} 条，跳过 ${res.skipped} 条${res.failed ? `，失败 ${res.failed} 条` : ''}`);
      closeModal();
      await refreshData();
    } catch (err) {
      toast(err.message, 'error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = `确认导入 ${p.importable} 条`;
      }
    }
  }

  function bindImportShell() {
    $$('#importKindTabs [data-import-kind]').forEach((b) =>
      b.addEventListener('click', () => {
        if (importCtx.kind === b.dataset.importKind) return;
        importCtx.kind = b.dataset.importKind;
        importCtx.preview = null;
        importCtx.file = null;
        importCtx.text = '';
        paintImport();
      })
    );
    $$('#importModeTabs [data-import-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        if (importCtx.mode === b.dataset.importMode) return;
        const ta = $('#importText');
        if (ta) importCtx.text = ta.value;
        importCtx.mode = b.dataset.importMode;
        importCtx.preview = null;
        paintImport();
      })
    );
    const prev = $('#importPreviewBtn');
    if (prev) prev.addEventListener('click', parseImport);
    const commit = $('#importCommitBtn');
    if (commit) commit.addEventListener('click', commitImport);
  }

  /* ------------------------------------------------------------
     单据详情
     ------------------------------------------------------------ */
  function findDoc(kind, id) {
    if (kind === 'purchase') return state.data.purchases.find((x) => x.id === id);
    if (kind === 'sale') return state.data.sales.find((x) => x.id === id);
    return null;
  }

  function contractStamp(date = new Date()) {
    const p = (x) => String(x).padStart(2, '0');
    return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  }

  function contractHtml(doc, extraDocs = [], contractNo = '', options = {}) {
    const docs = [doc, ...extraDocs];
    const s = state.data.settings || {};
    const team = s.team || {};
    const partner = (state.data.partners || []).find((p) => p.name === doc.customerName) || {};
    const allLines = docs.flatMap((d) => d.lines || []);
    const total = docs.reduce((sum, d) => sum + n(d.total), 0);
    const tax = docs.reduce((sum, d) => sum + n(d.taxAmount), 0);
    const net = docs.reduce((sum, d) => sum + n(d.netAmount), 0);
    const rates = [...new Set(allLines.map((l) => n(l.taxRate != null ? l.taxRate : doc.taxRate)))].filter((r) => r > 0).sort((a, b) => a - b);
    const taxLabel = rates.length ? rates.map((r) => `${r}%`).join('、') : '13%';
    const rows = allLines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.name)}</td><td>${esc(l.spec || '—')}</td><td>${esc(l.category || l.description || '—')}</td><td>${esc(l.unit)}</td><td class="right">${qtyText(l.qty)}</td><td class="right">${money(l.price)}</td><td class="right">${money(l.amount)}</td></tr>`).join('')
      + `<tr class="contract-sum"><td colspan="6">税额</td><td colspan="2" class="right">${money(tax)}</td></tr>
         <tr class="contract-sum"><td colspan="6">未税金额</td><td colspan="2" class="right">${money(net)}</td></tr>
         <tr class="contract-sum contract-total"><td colspan="6">总价（含税 ${taxLabel} 增值税）</td><td colspan="2" class="right">${money(total)}</td></tr>`;
    const table = `<table class="contract-table contract-products"><colgroup><col style="width:6%"><col style="width:25%"><col style="width:14%"><col style="width:13%"><col style="width:7%"><col style="width:8%"><col style="width:13%"><col style="width:14%"></colgroup><thead><tr><th>序号</th><th>商品名称</th><th>规格型号</th><th>产品描述</th><th>单位</th><th>数量</th><th>单价</th><th>金额</th></tr></thead><tbody>${rows}</tbody></table>`;
    const logo = options.logo !== undefined ? options.logo : (s.contractLogo || '');
    const logoSnippet = logo
      ? `<img class="contract-logo-img" src="${logo}" alt="公司 Logo">`
      : '';
    const chosenBlocks = options.blocks != null ? options.blocks : s.contractBlocks;
    const useBlocks = !options.forceTemplate && Array.isArray(chosenBlocks) && chosenBlocks.length > 0 && options.template == null;
    let html;
    if (useBlocks) {
      html = contractBlocksHtml(normalizeContractBlocks(chosenBlocks), { company: s.companyName || '', contractVersion: options.version || s.contractVersion || 'V1.0', sellerPhone: s.phone || '', __logo: logoSnippet });
      if (html.includes('{{lines}}')) html = html.replace('{{lines}}', table);
    } else {
      const template = String(options.template != null ? options.template : (s.contractTemplate || DEFAULT_CONTRACT_TEMPLATE));
      const isHtml = /<[a-z][\s\S]*>/i.test(template);
      html = isHtml ? template : `<pre class="contract-plain">${esc(template)}</pre>`;
      if (html.includes('{{lines}}')) html = html.replace('{{lines}}', rows);
      else html += table;
      if (logoSnippet) {
        html = html.replace(/\{\{logo\}\}/g, logoSnippet);
        html = html.replace(/<span class="contract-logo">[\s\S]*?<\/span>/, logoSnippet);
      }
    }
    const values = {
      company: s.companyName || '',
      no: doc.no || '',
      customer: doc.customerName || '',
      // v2.4.2：本单收件信息优先，档案兜底——避免合同/报价单带出档案里的老地址
      contact: doc.recipientName || partner.contact || '',
      phone: doc.recipientPhone || partner.phone || '',
      address: doc.recipientAddress || partner.address || '',
      customerTaxNo: partner.taxNo || '—',
      customerBank: partner.bank || '—',
      customerBankAccount: partner.bankAccount || '—',
      sellerTaxNo: s.taxNo || '—',
      sellerAddress: s.address || '—',
      sellerPhone: s.phone || '—',
      sellerBank: s.bank || '—',
      sellerBankAccount: s.bankAccount || '—',
      contractNo: contractNo || `${contractStamp()}${extraDocs.length ? `-M${docs.length}` : ''}`,
      contractVersion: options.version || s.contractVersion || 'V1.0',
      date: doc.date || '',
      total: money(total),
      net: money(net),
      tax: money(tax),
      taxLabel,
      amount: money(total),
      recipient: doc.recipientName || partner.contact || '',
      recipientPhone: doc.recipientPhone || partner.phone || '',
      recipientAddress: doc.recipientAddress || partner.address || '',
      operator: team.operator || '—',
      finance: team.finance || '—',
      warehouse: team.warehouse || '—',
    };
    html = html.replace(/\{\{(\w+)\}\}/g, (_, key) => esc(values[key] == null ? '' : values[key]));
    if (!options.noVersionLine) {
      const versionLine = `<p class="contract-version">合同版本：${esc(values.contractVersion)}　|　编号：${esc(values.contractNo)}</p>`;
      if (/<p class="contract-footer">[\s\S]*?<\/p>/.test(html)) {
        html = html.replace(/(<p class="contract-footer">[\s\S]*?<\/p>)/, `$1${versionLine}`);
      } else {
        html += versionLine;
      }
    }
    return `<div class="contract-preview">${html}</div>`;
  }

  /* ------------------------------------------------------------
     合同导出前编辑：预览可直接改，打印 / 另存 PDF / 导出文件都用改后内容
     草稿只保留在本次会话，不写入账套、不改动单据与模板
     ------------------------------------------------------------ */
  const contractDrafts = new Map();

  function contractInner(fullHtml) {
    return String(fullHtml).replace(/^<div class="contract-preview">/, '').replace(/<\/div>\s*$/, '');
  }

  /** 净化可编辑区里粘贴进来的危险内容，避免带进打印窗口和导出文件 */
  function sanitizeContractHtml(html) {
    const box = document.createElement('div');
    box.innerHTML = String(html);
    box.querySelectorAll('script,iframe,object,embed,link,meta,base,svg,math,form,input,button,textarea,select').forEach((node) => node.remove());
    box.querySelectorAll('*').forEach((node) => {
      [...node.attributes].forEach((attr) => {
        const name = attr.name.toLowerCase();
        const value = String(attr.value).trim().toLowerCase();
        const unsafeUrl = (name === 'href' || name === 'src' || name === 'xlink:href')
          && (value.startsWith('javascript:') || value.startsWith('vbscript:') || value.startsWith('data:text/html'));
        if (name === 'contenteditable' || name === 'draggable' || name.startsWith('on') || unsafeUrl) {
          node.removeAttribute(attr.name);
        }
      });
    });
    return box.innerHTML;
  }

  /** 当前弹窗里被编辑过的合同内容；未编辑返回 null，由调用方按模板重新生成 */
  function currentContractHtml() {
    const cur = state.contractEditor;
    const el = $('#modalRoot .contract-preview');
    if (!cur || !el || !cur.dirty) return null;
    return sanitizeContractHtml(el.innerHTML);
  }

  function saveContractDraft() {
    const cur = state.contractEditor;
    const el = $('#modalRoot .contract-preview');
    if (!cur || !el) return;
    if (cur.dirty) {
      const html = sanitizeContractHtml(el.innerHTML);
      if (cur.persist !== false) contractDrafts.set(cur.key, html);
    } else if (cur.persist !== false) {
      contractDrafts.delete(cur.key);
    }
    updateContractEditBar();
  }

  function updateContractEditBar() {
    const cur = state.contractEditor;
    if (!cur) return;
    const wrap = $('#modalRoot #contractEditorWrap');
    const el = $('#modalRoot .contract-preview');
    const toggle = $('#modalRoot [data-action="contract-edit-toggle"]');
    const flag = $('#modalRoot #contractEditFlag');
    if (el) el.contentEditable = cur.editing ? 'true' : 'false';
    if (wrap) wrap.classList.toggle('editing', cur.editing);
    if (toggle) {
      toggle.innerHTML = cur.editing ? `${icon('check')} 完成编辑` : `${icon('edit')} 编辑内容`;
      toggle.classList.toggle('primary', cur.editing);
    }
    if (flag) {
      flag.textContent = cur.editing
        ? (cur.dirty ? '编辑中 · 已修改' : '编辑中 · 点击文字即可修改')
        : (cur.dirty ? '已修改 · 打印使用修改后内容' : '原始内容');
      flag.className = `contract-edit-flag ${cur.editing ? 'on' : (cur.dirty ? 'dirty' : '')}`;
    }
  }

  function bindContractEditor() {
    const el = $('#modalRoot .contract-preview');
    if (!el) return;
    el.spellcheck = false;
    el.addEventListener('input', () => {
      const cur = state.contractEditor;
      if (!cur) return;
      cur.dirty = true;
      updateContractEditBar();
      clearTimeout(cur.saveTimer);
      cur.saveTimer = setTimeout(saveContractDraft, 260);
    });
    // 粘贴只保留纯文本，避免外部样式/脚本混进合同
    el.addEventListener('paste', (e) => {
      const text = (e.clipboardData || window.clipboardData)?.getData('text/plain');
      if (text == null) return;
      e.preventDefault();
      try { document.execCommand('insertText', false, text); } catch (_) {}
    });
  }

  /* ------------------------------------------------------------
     v2.3.24 合同资料互通：现有客户 / 公司资料直接带入，可编辑后回写档案
     ------------------------------------------------------------ */
  const CONTRACT_INFO_FIELDS = [
    { key: 'customer', label: '客户名称', scope: 'customer' },
    { key: 'contact', label: '联系人', scope: 'customer' },
    { key: 'phone', label: '联系电话', scope: 'customer' },
    { key: 'address', label: '客户地址', scope: 'customer' },
    { key: 'customerTaxNo', label: '客户税号', scope: 'customer' },
    { key: 'customerBank', label: '客户开户行', scope: 'customer' },
    { key: 'customerBankAccount', label: '客户银行账号', scope: 'customer' },
    { key: 'company', label: '公司名称', scope: 'seller' },
    { key: 'sellerTaxNo', label: '公司税号', scope: 'seller' },
    { key: 'sellerAddress', label: '公司地址', scope: 'seller' },
    { key: 'sellerPhone', label: '公司电话', scope: 'seller' },
    { key: 'sellerBank', label: '公司开户行', scope: 'seller' },
    { key: 'sellerBankAccount', label: '公司银行账号', scope: 'seller' },
  ];

  function contractInfoValues(doc) {
    const s = state.data.settings || {};
    const partner = (state.data.partners || []).find((p) => p.name === (doc && doc.customerName) || (p.aliases || []).includes((doc && doc.customerName) || '')) || {};
    return {
      customer: (doc && doc.customerName) || partner.name || '',
      // v2.4.2：本单收件信息优先，档案兜底——与合同/报价单生成口径一致
      contact: (doc && doc.recipientName) || partner.contact || '',
      phone: (doc && doc.recipientPhone) || partner.phone || '',
      address: (doc && doc.recipientAddress) || partner.address || '',
      customerTaxNo: partner.taxNo || '',
      customerBank: partner.bank || '',
      customerBankAccount: partner.bankAccount || '',
      company: s.companyName || '',
      sellerTaxNo: s.taxNo || '',
      sellerAddress: s.address || '',
      sellerPhone: s.phone || '',
      sellerBank: s.bank || '',
      sellerBankAccount: s.bankAccount || '',
    };
  }

  function contractInfoPanelHTML(doc) {
    const v = contractInfoValues(doc);
    const group = (scope, title) => `<div class="ci-group"><h4>${title}</h4><div class="ci-grid">
      ${CONTRACT_INFO_FIELDS.filter((f) => f.scope === scope).map((f) => `
        <label class="ci-field"><span>${f.label}</span><input data-ci-key="${f.key}" value="${esc(v[f.key] || '')}" placeholder="${esc(f.label)}"></label>`).join('')}
    </div></div>`;
    return `<section class="contract-info-panel" id="contractInfoPanel">
      <div class="ci-head" data-action="contract-info-toggle">
        <div><b>资料信息（开票 / 收件）</b><span>自动带入客户与公司档案；在此修改并保存会同步回资料</span></div>
        <span class="ci-caret">${icon('arrow-down')}</span>
      </div>
      <div class="ci-body" hidden>
        ${group('customer', '甲方 / 客户资料')}
        ${group('seller', '乙方 / 本公司资料')}
        <div class="ci-foot">
          <button type="button" class="btn sm" data-action="contract-info-fill">${icon('spark')} 用现有资料重新带入</button>
          <div style="flex:1"></div>
          <button type="button" class="btn sm primary" data-action="contract-info-save">${icon('check')} 保存并同步资料</button>
        </div>
        <p class="ci-hint">税号、电话、银行账号等如位数或格式与常规不一致，会先提醒确认；确认后可强制保存。</p>
      </div>
    </section>`;
  }

  /** 校验资料字段，返回异常提醒数组 */
  function contractInfoWarnings(info) {
    const w = [];
    if (info.customerTaxNo && !validTaxNo(info.customerTaxNo)) w.push(`客户税号「${info.customerTaxNo}」不是 18 位统一社会信用代码`);
    if (info.sellerTaxNo && !validTaxNo(info.sellerTaxNo)) w.push(`公司税号「${info.sellerTaxNo}」不是 18 位统一社会信用代码`);
    if (info.phone && !validContactPhone(info.phone)) w.push(`客户电话「${info.phone}」不是常见手机号或固话格式`);
    if (info.sellerPhone && !validContactPhone(info.sellerPhone)) w.push(`公司电话「${info.sellerPhone}」不是常见手机号或固话格式`);
    for (const k of ['customerBankAccount', 'sellerBankAccount']) {
      const v = String(info[k] || '').replace(/[\s-]/g, '');
      if (v && (!/^\d{8,30}$/.test(v))) w.push(`${k === 'customerBankAccount' ? '客户' : '公司'}银行账号位数或字符不符合常规（一般 8-30 位数字）`);
    }
    return w;
  }

  async function saveContractInfo() {
    const cur = state.contractEditor;
    if (!cur || !cur.doc) return toast('当前合同没有关联单据，无法回写资料', 'error');
    const panel = $('#contractInfoPanel');
    if (!panel) return;
    const info = {};
    $$('[data-ci-key]', panel).forEach((el) => { info[el.dataset.ciKey] = el.value.trim(); });
    const warnings = contractInfoWarnings(info);
    if (warnings.length) {
      const okConfirm = await confirmDialog({
        title: '资料格式提醒',
        message: `${warnings.join('；')}。仍要按填写内容强制保存吗？`,
        confirmText: '仍然保存',
        danger: true,
      });
      if (!okConfirm) return;
    }
    try {
      const partner = await api('/api/partners/sync-info', {
        method: 'POST',
        body: {
          name: info.customer, contact: info.contact, phone: info.phone, address: info.address,
          taxNo: info.customerTaxNo, bank: info.customerBank, bankAccount: info.customerBankAccount,
        },
      });
      await api('/api/settings', {
        method: 'PATCH',
        body: {
          companyName: info.company, taxNo: info.sellerTaxNo, address: info.sellerAddress,
          phone: info.sellerPhone, bank: info.sellerBank, bankAccount: info.sellerBankAccount,
        },
      });
      const idx = state.data.partners.findIndex((p) => p.id === partner.id);
      if (idx >= 0) state.data.partners[idx] = { ...state.data.partners[idx], ...partner };
      Object.assign(state.data.settings, {
        companyName: info.company, taxNo: info.sellerTaxNo, address: info.sellerAddress,
        phone: info.sellerPhone, bank: info.sellerBank, bankAccount: info.sellerBankAccount,
      });
      // 合同正文里的旧值同步替换为新值（保留用户手工编辑过的其它内容）
      const preview = $('#modalRoot .contract-preview');
      if (preview) {
        const map = contractInfoValues(cur.doc);
        const next = info;
        Object.keys(next).forEach((k) => {
          const from = String(map[k] || '').trim();
          const to = String(next[k] || '').trim();
          if (from && to && from !== to) {
            const fromEsc = esc(from), toEsc = esc(to);
            preview.innerHTML = preview.innerHTML.split(fromEsc).join(toEsc).split(from).join(to);
          }
        });
        cur.dirty = true;
        saveContractDraft();
        updateContractEditBar();
      }
      toast('资料已保存并同步到客户与公司档案');
    } catch (err) { toast(err.message || '保存资料失败', 'error'); }
  }

  function fillContractInfoFromData() {
    const cur = state.contractEditor;
    const panel = $('#contractInfoPanel');
    if (!cur || !panel) return;
    const v = contractInfoValues(cur.doc);
    $$('[data-ci-key]', panel).forEach((el) => { el.value = v[el.dataset.ciKey] || ''; });
    toast('已用现有资料重新带入');
  }

  function contractEditorBody(previewHtml, hasDraft, note = '', doc = null) {
    return `${note ? `<div class="notice">${note}</div>` : ''}
      ${doc ? contractInfoPanelHTML(doc) : ''}
      <div class="contract-edit-bar">
        <div class="contract-edit-info">
          <b>${hasDraft ? '已保留上次编辑内容' : '导出前可编辑合同'}</b>
          <span>点击「编辑内容」后可直接修改条款、金额与表格；下载 PDF、打印和导出文件都会使用修改后的内容。修改仅保留在本次会话，不改动账套数据。</span>
        </div>
        <div class="contract-edit-actions">
          <button type="button" class="btn sm" data-action="contract-edit-toggle">${icon('edit')} 编辑内容</button>
          <button type="button" class="btn sm ghost" data-action="contract-edit-reset">${icon('refresh')} 恢复初始</button>
        </div>
        <span class="contract-edit-flag" id="contractEditFlag"></span>
      </div>
      <div class="contract-editor-wrap" id="contractEditorWrap">${previewHtml}</div>`;
  }

  function openContractEditor({ key, base, title, subtitle, printAction, printId = '', exportTitle = '合同', kind = '合同', persist = true, note = '', doc = null }) {
    const draft = persist ? contractDrafts.get(key) : null;
    const previewHtml = draft ? `<div class="contract-preview">${draft}</div>` : base;
    state.contractEditor = { key, base, dirty: !!draft, editing: false, persist, title: exportTitle, kind, doc, saveTimer: null };
    openContentModal({
      title,
      subtitle,
      size: 'lg',
      body: contractEditorBody(previewHtml, !!draft, note, doc),
      footer: docFootHTML([
        {
          label: '文件下载',
          buttons: [
            `<button class="btn subtle" data-action="export-contract-html">${icon('upload')} 导出 HTML</button>`,
            `<button class="btn" data-action="${printAction}" ${printId ? `data-id="${printId}"` : ''}>${icon('doc')} 打印 / 另存 PDF</button>`,
            `<button class="btn primary" data-action="download-contract-pdf">${icon('doc')} 下载 PDF</button>`,
          ],
        },
        { label: '完成', buttons: [`<button class="btn" data-action="close-modal">关闭</button>`] },
      ]),
    });
    bindContractEditor();
    updateContractEditBar();
  }

  /** 把当前（可能已编辑的）合同导出为独立 HTML，Word / 浏览器都能打开 */
  function exportContractFile() {
    const el = $('#modalRoot .contract-preview');
    if (!el) return toast('合同内容不存在', 'error');
    const cur = state.contractEditor;
    const inner = currentContractHtml() ?? sanitizeContractHtml(el.innerHTML);
    const title = (cur && cur.title) || '合同';
    const safe = String(title).replace(/[\\/:*?"<>|]/g, '_');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>${CONTRACT_PRINT_CSS}\nbody{padding:6mm}</style></head><body>${inner}</body></html>`;
    const url = URL.createObjectURL(new Blob(['\ufeff', html], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `合同_${safe}_${contractStamp()}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    toast('已导出 HTML 文件（可用 Word 打开）');
  }

  /** 用当前编辑内容直接生成 A4 PDF 文件下载（前端渲染，离线单机版同样可用） */
  async function downloadContractPdf(title, innerHtml) {
    if (!window.html2canvas || !window.jspdf || !window.jspdf.jsPDF) {
      return toast('PDF 组件未加载，请刷新页面后重试', 'error');
    }
    const safe = String(title || '文档').replace(/[\\/:*?"<>|]/g, '_');
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:-10000px;top:0;width:188mm;background:#fff;z-index:-1;';
    box.innerHTML = `<div class="contract-doc-pdf">${innerHtml}</div>`;
    const style = document.createElement('style');
    style.textContent = CONTRACT_PRINT_CSS.replace(/@page\s*\{[^}]*\}/g, '') + '\n.contract-doc-pdf{width:100%;background:#fff;color:#111}';
    document.head.appendChild(style);
    document.body.appendChild(box);
    let pages = 0;
    try {
      const imgs = [...box.querySelectorAll('img')];
      await Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((resolve) => {
        img.onload = img.onerror = resolve;
        setTimeout(resolve, 3000);
      })));
      const canvas = await window.html2canvas(box, {
        scale: 2, backgroundColor: '#fff', logging: false, useCORS: true, imageTimeout: 5000,
      });
      if (!canvas.width || !canvas.height) throw new Error('内容为空');
      const pdf = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      const pageW = 188, pageH = 279, marginX = 10, marginY = 9;
      const slicePx = Math.max(1, Math.floor(pageH / pageW * canvas.width));
      let y = 0;
      while (y < canvas.height) {
        const h = Math.min(slicePx, canvas.height - y);
        const part = document.createElement('canvas');
        part.width = canvas.width;
        part.height = h;
        const ctx = part.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, part.width, part.height);
        ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
        if (pages) pdf.addPage();
        pdf.addImage(part.toDataURL('image/jpeg', 0.94), 'JPEG', marginX, marginY, pageW, h / canvas.width * pageW);
        y += h;
        pages += 1;
      }
      pdf.save(`${safe}_${contractStamp()}.pdf`);
      toast(`已生成 PDF（${pages} 页），可直接下载`);
    } catch (err) {
      console.error('PDF 生成失败', err);
      toast(`PDF 生成失败：${err.message || err}`, 'error');
    } finally {
      box.remove();
      style.remove();
    }
  }

  function downloadCurrentContractPdf() {
    const cur = state.contractEditor;
    const el = $('#modalRoot .contract-preview');
    if (!cur || !el) return toast('内容不存在', 'error');
    const inner = currentContractHtml() ?? sanitizeContractHtml(el.innerHTML);
    downloadContractPdf(`${cur.kind || '合同'}_${cur.title || ''}`.replace(/_+/g, '_'), inner);
  }

  function printContractHtml(title, innerHtml) {
    const w = window.open('', '_blank');
    if (!w) return toast('浏览器拦截了打印窗口，请允许弹窗后重试', 'error');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>${CONTRACT_PRINT_CSS}</style></head><body>${innerHtml}</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  }

  function openContract(doc) {
    state.contractNo = contractStamp();
    openContractEditor({
      key: `sale:${doc.id}`,
      base: contractHtml(doc, [], state.contractNo),
      title: '合同预览 · 可编辑后打印',
      subtitle: `${doc.no} · ${doc.customerName} · 可先修改内容，再下载 PDF / 打印 / 导出文件`,
      printAction: 'print-contract',
      printId: doc.id,
      exportTitle: `${doc.no}-合同`,
      kind: '合同',
      doc: doc,
    });
  }

  function printContract(id) {
    const doc = (state.data.sales || []).find((d) => d.id === id);
    if (!doc) return toast('单据不存在', 'error');
    printContractDocs([doc], state.contractNo || contractStamp());
  }

  /** 报价单：只报价格与交期，不走合同条款，可直接下载 PDF */
  function openQuote(doc) {
    const s = state.data.settings || {};
    openContractEditor({
      key: `quote:${doc.id}`,
      base: contractHtml(doc, [], `${doc.no}-报价`, { blocks: Array.isArray(s.quoteBlocks) && s.quoteBlocks.length ? s.quoteBlocks : defaultContractBlocks('quote'), noVersionLine: true }),
      title: '报价单 · 可编辑后下载',
      subtitle: `${doc.no} · ${doc.customerName} · 可先修改报价说明与明细，再下载 PDF`,
      printAction: 'print-quote',
      exportTitle: `${doc.no}-报价单`,
      kind: '报价单',
      doc: doc,
    });
  }

  function printQuote() {
    const el = $('#modalRoot .contract-preview');
    if (!el) return toast('报价单内容不存在', 'error');
    const edited = currentContractHtml();
    printContractHtml('报价单', edited != null ? edited : sanitizeContractHtml(el.innerHTML));
  }

  function openQuoteTemplatePreview() {
    const s = state.data.settings || {};
    const qb = Array.isArray(s.quoteBlocks) && s.quoteBlocks.length ? s.quoteBlocks : defaultContractBlocks('quote');
    openContractEditor({
      key: 'quote-template-preview',
      persist: false,
      base: contractHtml(contractSampleDoc(), [], `预览-${contractStamp()}`, {
        blocks: qb,
        logo: state.contractLogoDraft != null ? state.contractLogoDraft : (s.contractLogo || ''),
        noVersionLine: true,
      }),
      title: '报价单模板预览 · 可编辑后下载',
      subtitle: '示例客户与示例商品 · 用于检查报价单版式',
      printAction: 'print-quote-preview',
      exportTitle: '报价单模板预览',
      kind: '报价单',
    });
  }

  function printQuotePreview() {
    const el = $('#modalRoot .contract-preview');
    if (!el) return toast('预览内容不存在', 'error');
    const edited = currentContractHtml();
    printContractHtml('报价单预览', edited != null ? edited : sanitizeContractHtml(el.innerHTML));
  }

  /** 简单出库单据：含收件公司 / 收件人 / 电话 / 地址，不走合同条款 */
  function openDeliveryNote(doc) {
    const s = state.data.settings || {};
    const db = Array.isArray(s.deliveryBlocks) && s.deliveryBlocks.length ? s.deliveryBlocks : defaultContractBlocks('delivery');
    openContractEditor({
      key: `delivery:${doc.id}`,
      base: contractHtml(doc, [], doc.no || '', { blocks: db, noVersionLine: true }),
      title: '出库单 · 可编辑后打印',
      subtitle: `${doc.no} · ${doc.customerName} · 收件信息随单据带出`,
      printAction: 'print-delivery-note',
      exportTitle: `${doc.no}-出库单`,
      kind: '出库单',
      doc: doc,
    });
  }

  function printDeliveryNote() {
    const el = $('#modalRoot .contract-preview');
    if (!el) return toast('出库单内容不存在', 'error');
    const edited = currentContractHtml();
    printContractHtml('出库单', edited != null ? edited : sanitizeContractHtml(el.innerHTML));
  }

  const CONTRACT_PRINT_CSS = `
        @page{size:A4;margin:9mm 12mm 9mm 10mm}
        body{font-family:"Microsoft YaHei",SimSun,serif;color:#111;margin:0;line-height:1.38;font-size:10px}
        p{margin:2px 0}
        h1{text-align:center;font-size:20px;letter-spacing:5px;margin:2px 0 8px}
        .contract-brand{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #333;padding-bottom:4px;font-size:9px}
        .contract-brand small{display:block;color:#666}
        .contract-logo{font-weight:800;font-size:14px}
        .contract-logo-img{max-height:26px;max-width:160px;object-fit:contain;display:block}
        .contract-parties{display:grid;grid-template-columns:1fr 1fr;gap:4px 22px;margin:7px 0;font-size:9.5px;line-height:1.55}
        .contract-section{font-weight:700;margin:6px 0 2px;font-size:10.5px}
        .contract-table{width:98%;border-collapse:collapse;margin:5px auto;table-layout:fixed;box-sizing:border-box}
        .contract-table th,.contract-table td{border:1px solid #333;padding:2px 3px;text-align:left;font-size:8.5px;word-break:break-word;overflow-wrap:anywhere}
        .contract-table th{background:#f2f2f2}
        .contract-products td:nth-child(1),.contract-products th:nth-child(1),
        .contract-products td:nth-child(5),.contract-products th:nth-child(5),
        .contract-products td:nth-child(6),.contract-products th:nth-child(6){text-align:center}
        .contract-signatures{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:9px;font-size:9.5px;line-height:1.6}
        .contract-footer{margin-top:6px;border-top:1px solid #ccc;padding-top:3px;text-align:center;color:#555;font-size:8px}
        .contract-version{margin-top:2px;text-align:center;color:#666;font-size:8px}
        .contract-no{text-align:right;color:#555;margin-bottom:4px}
        .contract-plain{white-space:pre-wrap;font-family:inherit}
        .contract-sum td{font-weight:600}`;

  /** 合同模板预览用的示例单据：优先取账套里的真实客户与商品，空账套也有兜底示例 */
  function contractSampleDoc() {
    const customer = (state.data.partners || []).find((p) => partnerInType(p, 'customer')) || {};
    const fallback = [
      { name: '智能网关 XG-200', spec: 'XG-200', category: '智能设备', unit: '台', salePrice: 980, taxRate: 13 },
      { name: '工业传感器 IS-30', spec: 'IS-30', category: '智能设备', unit: '只', salePrice: 1580, taxRate: 13 },
    ];
    const samples = (state.data.items || []).slice(0, 3).map((i) => ({
      ...i,
      salePrice: n(i.salePrice) > 0 ? n(i.salePrice) : (n(i.purchasePrice) > 0 ? round2(n(i.purchasePrice) * 1.2) : 980),
    }));
    const lines = (samples.length ? samples : fallback).map((i, idx) => {
      const qty = idx + 1;
      const price = n(i.salePrice);
      return {
        name: i.name, spec: i.spec || '—', category: i.category || '—', unit: i.unit || '件',
        qty, price, amount: round2(price * qty), taxRate: n(i.taxRate != null ? i.taxRate : 13),
      };
    });
    const total = round2(lines.reduce((s, l) => s + l.amount, 0));
    const tax = round2(lines.reduce((s, l) => s + (l.amount - l.amount / (1 + l.taxRate / 100)), 0));
    return {
      no: '示例出货单',
      customerName: customer.name || '示例客户有限公司',
      date: (state.data.metrics && state.data.metrics.today) || beijingNowISO().slice(0, 10),
      recipientName: customer.contact || '张经理',
      recipientPhone: customer.phone || '13800000000',
      recipientAddress: customer.address || '浙江省杭州市示例路 1 号',
      taxRate: lines[0] ? lines[0].taxRate : 13,
      lines, total, taxAmount: tax, netAmount: round2(total - tax),
    };
  }

  function openContractTemplatePreview() {
    const s = state.data.settings || {};
    const versionInput = $('#contractVersionInput');
    const draft = state.contractBlocksDraft || {};
    const blocks = draft.contract || (Array.isArray(s.contractBlocks) && s.contractBlocks.length ? s.contractBlocks : null);
    const options = {
      version: (versionInput && versionInput.value) || s.contractVersion || 'V1.0',
      logo: state.contractLogoDraft != null ? state.contractLogoDraft : (s.contractLogo || ''),
    };
    if (blocks) options.blocks = blocks;
    else options.forceTemplate = true;
    openContractEditor({
      key: 'template-preview',
      persist: false,
      base: contractHtml(contractSampleDoc(), [], `预览-${contractStamp()}`, options),
      title: '合同模板预览 · 可编辑后打印',
      subtitle: '示例客户与示例商品 · 用于检查版式与占位符',
      printAction: 'print-template-preview',
      exportTitle: '合同模板预览',
      note: '<span>以下为示例数据预览，占位符已替换为示例内容；使用编辑器中<b>当前尚未保存</b>的模板、版本号与 Logo。可直接修改预览内容后打印，确认效果后点击「保存合同模板」即可生效。</span>',
    });
  }

  function openDeliveryTemplatePreview() {
    const s = state.data.settings || {};
    const db = Array.isArray(s.deliveryBlocks) && s.deliveryBlocks.length ? s.deliveryBlocks : defaultContractBlocks('delivery');
    openContractEditor({
      key: 'delivery-template-preview',
      persist: false,
      base: contractHtml(contractSampleDoc(), [], `预览-${contractStamp()}`, {
        blocks: db,
        logo: state.contractLogoDraft != null ? state.contractLogoDraft : (s.contractLogo || ''),
        noVersionLine: true,
      }),
      title: '出库单模板预览 · 可编辑后打印',
      subtitle: '示例客户与示例商品 · 用于检查出库单版式',
      printAction: 'print-delivery-template-preview',
      exportTitle: '出库单模板预览',
      kind: '出库单',
    });
  }

  function printTemplatePreview() {
    const el = $('#modalRoot .contract-preview');
    if (!el) return toast('预览内容不存在', 'error');
    const edited = currentContractHtml();
    printContractHtml('合同模板预览', edited != null ? edited : sanitizeContractHtml(el.innerHTML));
  }

  function printContractDocs(docs, contractNo = '') {
    const doc = docs[0];
    if (!doc) return toast('单据不存在', 'error');
    const title = docs.length > 1 ? `合并合同（${docs.length} 张出库单）` : `${doc.no} 合同`;
    const edited = currentContractHtml();
    const inner = edited != null ? edited : contractInner(contractHtml(doc, docs.slice(1), contractNo));
    printContractHtml(title, inner);
  }

  function openMergedContract(docs) {
    state.mergedContract = docs;
    state.contractNo = `${contractStamp()}-M${docs.length}`;
    openContractEditor({
      key: `merge:${docs.map((d) => d.id).sort().join(',')}`,
      base: contractHtml(docs[0], docs.slice(1), state.contractNo),
      title: '合并合同预览 · 可编辑后下载',
      subtitle: `${docs[0].customerName} · ${docs.length} 张出库单 · 可先修改内容再下载 PDF / 打印`,
      printAction: 'print-merged-contract',
      exportTitle: `合并合同-${docs[0].customerName}`,
      kind: '合并合同',
      doc: docs && docs.length ? docs[0] : null,
    });
  }

  function openMergeContracts() {
    const list = (state.data.sales || []).filter((s) => s.status === 'approved').sort((a, b) => `${b.date}`.localeCompare(`${a.date}`));
    if (list.length < 2) return toast('至少需要两张已出库单才能合并', 'error');
    const groups = [...new Set(list.map((s) => s.customerId))].map((id) => {
      const rows = list.filter((s) => s.customerId === id);
      return { id, name: rows[0].customerName, rows };
    });
    const body = `<div class="merge-contract-note">勾选同一客户的多张出库单，合并为一份合同；不同客户不能合并。</div>
      ${groups.map((g) => `<div class="merge-group"><div class="merge-group-head"><b>${esc(g.name)}</b><span class="muted">${g.rows.length} 张</span></div>
        ${g.rows.map((s) => `<label class="merge-row"><input type="checkbox" data-merge-sale value="${s.id}"> <span>${esc(s.no)}</span><span class="muted">${esc(s.date)}</span><span class="strong">${money(s.total)}</span></label>`).join('')}
      </div>`).join('')}`;
    openContentModal({
      title: '合并生成合同',
      subtitle: '选择同一客户的多张出库单',
      size: 'lg',
      body,
      footer: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" data-action="merge-generate">生成合并合同</button>`,
    });
  }

  function generateMergedContract() {
    const ids = $$('[data-merge-sale]:checked').map((x) => x.value);
    if (ids.length < 2) return toast('请至少选择两张出库单', 'error');
    const docs = ids.map((id) => state.data.sales.find((s) => s.id === id)).filter(Boolean);
    if (!docs.length) return toast('单据不存在', 'error');
    if (new Set(docs.map((d) => d.customerId)).size > 1) return toast('只能合并同一客户的出库单', 'error');
    closeModal();
    openMergedContract(docs);
  }

  function openDoc(kind, id, nested = false) {
    const doc = findDoc(kind, id);
    if (!doc) return toast('单据不存在或已删除', 'error');
    const isP = kind === 'purchase';
    const partner = isP ? doc.supplierName : doc.customerName;
    const paid = isP ? n(doc.paidAmount) : n(doc.receivedAmount);
    const locked = paid > 0 || n(doc.invoicedAmount) > 0;
    const editBlocker = doc.editBlocker || (locked ? '已有收付款或开票记录' : '');
    const canEdit = doc.canEdit === false ? false : !editBlocker;
    const editTitle = editBlocker ? `该单据${editBlocker}，需先删除下游单据或反审核后再修改` : '';
    const open = Math.max(0, n(doc.total) - paid);
    const status = doc.status === 'draft' ? (isP ? '待审核（未入库）' : '待审核（未出库）') : isP ? '已审核 · 已入库' : '已审核 · 已出库';
    const team = (state.data.settings && state.data.settings.team) || {};
    const rateList = [...new Set((doc.lines || []).map((l) => Number(l.taxRate != null ? l.taxRate : doc.taxRate)))];
    const rateLabel = rateList.length > 1 ? rateList.map((r) => `${r}%`).join(' / ') : `${rateList[0] != null ? rateList[0] : doc.taxRate}%`;

    const body = `
      <div class="doc-status-line">${docBadge(kind, doc)}<span class="muted tiny">${status}</span><span class="line"></span><span class="muted tiny">创建于 ${esc((doc.createdAt || '').replace('T', ' '))}</span></div>
      <section class="doc-panel">
        <div class="doc-panel-head"><h3>基本信息</h3><span>${esc(doc.no)}</span></div>
        <div class="doc-meta">
        <div><span>单据编号</span><strong class="mono">${esc(doc.no)}</strong></div>
        ${isP && doc.convertedSaleNo ? `<div><span>下推出库单</span><strong class="mono">${esc(doc.convertedSaleNo)}</strong></div>` : ''}
        ${!isP && doc.sourcePurchaseNo ? `<div><span>来源进货单</span><strong class="mono">${esc(doc.sourcePurchaseNo)}</strong></div>` : ''}
        <div><span>${isP ? '供应商' : '客户'}</span><strong>${esc(partner)}</strong></div>
        <div><span>单据日期</span><strong>${esc(doc.date)}</strong></div>
        <div><span>计价方式</span><strong>${esc(doc.priceModeText || '含税价')} · ${rateLabel}</strong></div>
        <div><span>仓库</span><strong>${esc(doc.warehouseName || '主仓')}</strong></div>
        ${!isP ? `<div><span>收件人</span><strong>${esc(doc.recipientName || '—')} · ${esc(doc.recipientPhone || '—')}</strong></div>
        <div><span>收件地址</span><strong class="doc-recipient-address">${esc(doc.recipientAddress || '—')}</strong></div>` : ''}
        <div><span>操作人</span><strong>${esc(team.operator || '—')}</strong></div>
        <div><span>财务</span><strong>${esc(team.finance || '—')}</strong></div>
        <div><span>仓库负责人</span><strong>${esc(team.warehouse || '—')}</strong></div>
        <div><span>商品项数</span><strong>${doc.lineCount} 项 / ${qtyText(doc.totalQty)} 件</strong></div>
        <div><span>备注</span><strong>${esc(doc.remark || '—')}</strong></div>
        </div>
      </section>
      <section class="doc-panel">
        <div class="doc-panel-head"><h3>商品明细</h3><span>${doc.lineCount} 项 / ${qtyText(doc.totalQty)} 件</span></div>
        <div class="table-wrap">
        <table class="data doc-lines">
          <thead><tr><th>商品</th><th class="right">数量</th><th class="right">单价</th><th class="right">税率</th><th class="right">不含税金额</th><th class="right">税额</th><th class="right">价税合计</th></tr></thead>
          <tbody>${doc.lines
            .map((l) => {
              const rate = Number(l.taxRate != null ? l.taxRate : doc.taxRate) || 13;
              const net = l.netAmount != null ? l.netAmount : round2(l.amount / (1 + rate / 100));
              const tax = l.taxAmount != null ? l.taxAmount : round2(l.amount - net);
              const remarkNote = l.remark ? `<span class="sub line-remark-note">备注：${esc(l.remark)}</span>` : '';
              return `<tr><td><span class="strong">${esc(l.name)}</span><span class="sub">${esc(l.spec || '')}</span>${remarkNote}</td>
                <td class="right num">${qtyText(l.qty)} ${esc(l.unit)}</td>
                <td class="right num">${money(l.price)}</td>
                <td class="right num">${rate}%</td>
                <td class="right num">${money(net)}</td>
                <td class="right num">${money(tax)}</td>
                <td class="right amount">${money(l.amount)}</td></tr>`;
            })
            .join('')}</tbody>
        </table>
      </div>
      </section>
      <section class="doc-panel">
        <div class="doc-panel-head"><h3>金额汇总</h3><span>价税合计 ${money(doc.total)}</span></div>
        <div class="doc-summary">
        <table>
          <tr><td>不含税金额</td><td>${money(doc.netAmount)}</td></tr>
          ${!isP ? `<tr><td>销项税额（${rateLabel}）</td><td>${money(doc.taxAmount)}</td></tr>` : ''}
          <tr class="grand"><td>价税合计</td><td>${money(doc.total)}</td></tr>
          ${!isP ? `<tr><td>不含税成本</td><td>${money(doc.costNet)}</td></tr>
          <tr><td>成本来源</td><td>${esc(doc.costSourceText || '参考进价')}${doc.linkedPurchaseId ? ` · ${esc((state.data.purchases || []).find((p) => p.id === doc.linkedPurchaseId)?.no || '')}` : ''}</td></tr>
          <tr><td>税赋（${state.data.settings.taxBurdenRate || 1}%）</td><td>${money(doc.taxBurden)}</td></tr>
          <tr><td>商品毛利</td><td style="color:${n(doc.goodsNet) - n(doc.costAmount) >= 0 ? 'var(--green)' : 'var(--red)'}">${money(n(doc.goodsNet) - n(doc.costAmount))}</td></tr>
          ${n(doc.serviceNet) > 0 ? (() => {
            const alloc = serviceAllocForSale(doc.id);
            const tail = !alloc ? '<span class="sub">（月底结算后归集）</span>'
              : alloc.mode === 'group'
                ? `<span class="sub">（参与整组合并毛利 ${money(alloc.groupGrossProfit)}）</span>`
                : `<span class="sub">（已抵扣服务费 ${money(alloc.amount)}${alloc.mode === 'single' ? ' · 全抵扣' : ''}，抵扣后 ${money(n(doc.serviceNet) - n(alloc.amount))}）</span>`;
            return `<tr><td>技术服务毛利</td><td style="color:var(--muted)">${money(doc.serviceNet)} ${tail}</td></tr>`;
          })() : ''}
          <tr><td>毛利合计</td><td style="color:${n(doc.grossProfit) >= 0 ? 'var(--green)' : 'var(--red)'}">${money(doc.grossProfit)}</td></tr>
          <tr><td>毛利率</td><td>${n(doc.grossMargin).toFixed(1)}%</td></tr>
          <tr><td>进项税收益</td><td style="color:var(--green)">${money(doc.taxProfit)}</td></tr>` : ''}
          <tr><td>${isP ? '已付款' : '已收款'}</td><td>${money(paid)}</td></tr>
          <tr><td>未结金额</td><td style="color:${open > 0 ? 'var(--red)' : 'var(--green)'}">${money(open)}</td></tr>
          <tr><td>开票状态</td><td>${badge(doc.invoiceStatusText || '未开票', doc.invoiceTone || 'warning')}</td></tr>
          <tr><td>已开票金额</td><td>${money(doc.invoicedAmount || 0)}</td></tr>
          <tr><td>未开票金额</td><td style="color:${n(doc.invoiceOpenAmount) > 0 ? 'var(--red)' : 'var(--green)'}">${money(doc.invoiceOpenAmount || 0)}</td></tr>
        </table>
        </div>
      </section>`;

    const canDelete = doc.canDelete !== false;
    const delTitle = canDelete
      ? (doc.status === 'draft' ? '删除草稿' : '删除单据（同时冲回库存与 SN）')
      : `该单据${doc.deleteReason || '已关联下游单据'}，不能删除`;
    const primaryAction = doc.status === 'draft'
      ? `<button class="btn primary" data-action="approve-doc" data-kind="${kind}" data-id="${doc.id}">${icon('check')} 审核${isP ? '入库' : '出库'}</button>`
      : doc.invoiceable
        ? `<button class="btn primary" data-action="invoice-doc" data-kind="${kind}" data-id="${doc.id}">${icon('receipt')} 开具发票</button>`
        : '';
    const footer = docFootHTML([
      {
        label: '单据管理',
        buttons: [
          `<button class="btn danger" data-action="delete-doc" data-kind="${kind}" data-id="${doc.id}" ${canDelete ? '' : `disabled title="${esc(delTitle)}"`}>${icon('trash')} ${doc.status === 'draft' ? '删除草稿' : '删除单据'}</button>`,
          isP ? `<button class="btn subtle" data-action="convert-purchase" data-id="${doc.id}" ${doc.canConvert === false ? `disabled title="已下推出库单 ${esc(doc.convertedSaleNo || '')}"` : ''}>${icon('arrow-right')} ${doc.canConvert === false ? '已下推' : '下推出库单'}</button>` : '',
          canEdit ? `<button class="btn" data-action="edit-doc" data-kind="${kind}" data-id="${doc.id}">${icon('edit')} 修改</button>` : `<button class="btn" data-action="edit-pricing" data-kind="${kind}" data-id="${doc.id}" title="已关联下游，仅可调整单价与税率（数量/库存/下游不变）">${icon('edit')} 调价</button>`,
          `<button class="btn ghost" data-action="trace-doc" data-kind="${kind}" data-id="${doc.id}" title="查看上下游关联的所有单据">${icon('search')} 上下游</button>`,
          doc.canUnapprove ? `<button class="btn ghost" data-action="unapprove-doc" data-kind="${kind}" data-id="${doc.id}" title="退回草稿，冲回库存，便于修改">${icon('arrow-down')} 反审核</button>` : '',
        ],
      },
      {
        label: '业务办理',
        buttons: [
          doc.status === 'approved' && n(doc.outstanding) > 0.009
            ? `<button class="btn subtle" data-action="doc-fund" data-kind="${kind}" data-id="${doc.id}">${icon('wallet')} ${isP ? '直接付款' : '直接收款'}</button>`
            : '',
          ...(isP ? [] : [
            `<button class="btn subtle" data-action="generate-contract" data-id="${doc.id}">${icon('doc')} 生成合同</button>`,
            `<button class="btn subtle" data-action="generate-quote" data-id="${doc.id}" title="生成客户报价单，可直接下载 PDF">${icon('doc')} 生成报价单</button>`,
            `<button class="btn subtle" data-action="print-delivery-note-doc" data-id="${doc.id}" title="打印简单出库单据（含收件公司与人员信息）">${icon('doc')} 打印出库单</button>`,
          ]),
        ],
      },
      {
        label: '完成',
        buttons: [
          `<button class="btn" data-action="close-modal">关闭</button>`,
          primaryAction,
        ],
      },
    ]);

    openContentModal({ title: isP ? '进货单详情' : '出货单详情', subtitle: `${doc.no} · ${partner}`, body, footer, size: 'lg' }, { nested });
  }

  function openReceipt(kind, id) {
    const isR = kind === 'receipt';
    const list = isR ? state.data.receipts : state.data.payments;
    const doc = list.find((x) => x.id === id);
    if (!doc) return toast('单据不存在', 'error');
    const body = `
      <div class="doc-status-line">${badge(isR ? '收款单' : '付款单', isR ? 'success' : 'violet')}<span class="line"></span><span class="muted tiny">${esc((doc.createdAt || '').replace('T', ' '))}</span></div>
      <div class="doc-meta">
        <div><span>单据编号</span><strong class="mono">${esc(doc.no)}</strong></div>
        <div><span>${isR ? '客户' : '供应商'}</span><strong>${esc(doc.partnerName)}</strong></div>
        <div><span>日期</span><strong>${esc(doc.date)}</strong></div>
        <div><span>结算方式</span><strong>${esc(doc.method)}</strong></div>
        <div><span>结算账户</span><strong>${esc(doc.account || '—')}</strong></div>
        <div><span>财务</span><strong>${esc((state.data.settings.team || {}).finance || '—')}</strong></div>
        <div><span>备注</span><strong>${esc(doc.remark || '—')}</strong></div>
      </div>
      <div class="table-wrap">
        <table class="data doc-lines">
          <thead><tr><th>核销单据 <span class="muted tiny">点击单号查看明细</span></th><th class="right">核销金额</th></tr></thead>
          <tbody>${(doc.allocations || [])
            .map((a) => `<tr><td><button type="button" class="alloc-link" data-action="open-alloc-bill" data-kind="${isR ? 'sale' : 'purchase'}" data-id="${esc(a.billId || '')}" ${a.billId ? '' : 'disabled'} title="点击查看单据明细">${esc(a.billNo || '—')}<span class="alloc-arrow">›</span></button></td><td class="right amount">${money(a.amount)}</td></tr>`)
            .join('') || `<tr><td colspan="2" class="muted">无核销单据，全额记入${isR ? '预收' : '预付'}账款。</td></tr>`}</tbody>
        </table>
      </div>
      <div class="doc-summary"><table>
        <tr><td>${isR ? '收款' : '付款'}金额</td><td>${money(doc.amount)}</td></tr>
        <tr><td>已核销</td><td>${money(doc.allocated)}</td></tr>
        <tr class="grand"><td>${isR ? '预收' : '预付'}余额</td><td>${money(doc.unallocated)}</td></tr>
      </table></div>`;
    openContentModal({
      title: isR ? '收款单详情' : '付款单详情',
      subtitle: `${doc.no} · ${doc.partnerName}`,
      body,
      footer: docFootHTML([
        {
          label: '收付款单管理',
          buttons: [
            `<button class="btn" data-action="edit-fund-doc" data-kind="${kind}" data-id="${doc.id}">${icon('edit')} 修改</button>`,
            !isR && doc.unallocated > 0 ? `<button class="btn subtle" data-action="open-prepay-allocate" data-id="${doc.id}">${icon('check')} 抵扣预付</button>` : '',
            `<button class="btn ghost" data-action="trace-doc" data-kind="${kind}" data-id="${doc.id}">${icon('link')} 上下游</button>`,
            `<button class="btn danger" data-action="delete-fund-doc" data-kind="${kind}" data-id="${doc.id}">${icon('trash')} 删除${isR ? '收款单' : '付款单'}</button>`,
          ],
        },
        { label: '完成', buttons: [`<button class="btn" data-action="close-modal">关闭</button>`] },
      ]),
      size: 'lg',
    });
  }

  // v2.3.10：付款单预付余额按进货单抵扣
  function openPrepayAllocate(id) {
    const doc = state.data.payments.find((x) => x.id === id);
    if (!doc) return toast('付款单不存在', 'error');
    if (n(doc.unallocated) <= 0.009) return toast('该付款单没有可用预付余额', 'error');
    const bills = state.data.purchases
      .filter((p) => p.supplierId === doc.partnerId && p.status === 'approved' && n(p.outstanding) > 0.009)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.no).localeCompare(String(b.no)));
    if (!bills.length) return toast('该供应商暂无可抵扣的未结进货单', 'error');
    const rows = bills.map((b) => `
      <tr class="prepay-alloc-row" data-bill-id="${esc(b.id)}">
        <td class="mono">${esc(b.no)}</td>
        <td>${esc(b.date)}</td>
        <td class="right">${money(b.outstanding)}</td>
        <td class="right"><input type="number" min="0" step="0.01" value="0" data-prepay-amount></td>
      </tr>`).join('');
    openContentModal({
      title: '抵扣预付余额',
      subtitle: `${doc.no} · ${doc.partnerName} · 可用 ${money(doc.unallocated)}`,
      body: `
        <div class="notice">${icon('spark')}<span>可只抵扣一部分；未抵扣部分继续保留为预付余额。抵扣后可在付款单详情和上下游里看到核销明细。</span></div>
        <div class="table-wrap"><table class="data"><thead><tr><th>进货单号</th><th>日期</th><th class="right">未结金额</th><th class="right">本次抵扣</th></tr></thead><tbody>${rows}</tbody></table></div>`,
      footer: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" data-action="save-prepay-allocate" data-id="${doc.id}">${icon('check')} 保存抵扣</button>`,
      size: 'lg',
    });
  }

  async function savePrepayAllocate(id) {
    const doc = state.data.payments.find((x) => x.id === id);
    if (!doc) return toast('付款单不存在', 'error');
    const allocations = $$('#modalRoot .prepay-alloc-row').map((row) => ({
      billId: row.dataset.billId,
      amount: n(row.querySelector('[data-prepay-amount]')?.value || 0),
    })).filter((x) => x.amount > 0);
    if (!allocations.length) return toast('请填写要抵扣的金额', 'error');
    const total = sum(allocations, (x) => x.amount);
    if (total > n(doc.unallocated) + 0.009) return toast('抵扣金额超过可用预付余额', 'error');
    try {
      const res = await api(`/api/payments/${encodeURIComponent(id)}/allocate`, {
        method: 'POST',
        body: { allocations },
      });
      closeModal();
      toast(`${res.no} 已抵扣 ${money(total)}，剩余预付 ${money(res.unallocated)}`);
      await refreshData();
      openReceipt('payment', id);
    } catch (err) {
      toast(err.message || '抵扣失败', 'error');
    }
  }

  function openInvoice(id) {
    const doc = state.data.invoices.find((x) => x.id === id);
    if (!doc) return toast('发票不存在', 'error');
    const body = `
      <div class="doc-status-line">${badge(doc.typeText, doc.type === 'purchase' ? 'teal' : 'info')}${badge('已开票', 'success')}<span class="line"></span><span class="muted tiny">${esc((doc.createdAt || '').replace('T', ' '))}</span></div>
      <div class="doc-meta">
        <div><span>发票编号</span><strong class="mono">${esc(doc.no)}</strong></div>
        <div><span>发票号码</span><strong class="mono">${esc(doc.invoiceNo)}</strong></div>
        <div><span>${doc.type === 'purchase' ? '供应商' : '客户'}</span><strong>${esc(doc.partnerName)}</strong></div>
        <div><span>开票日期</span><strong>${esc(doc.date)}</strong></div>
        <div><span>税率</span><strong>${doc.taxRate}%</strong></div>
        <div><span>关联单据</span><strong>${esc(doc.orderNo || '未关联')}</strong></div>
        <div><span>税负率</span><strong>${doc.type === 'sales' && doc.taxBurden != null ? `${n(doc.taxBurden).toFixed(2)}%` : '—'}</strong></div>
        <div><span>财务</span><strong>${esc((state.data.settings.team || {}).finance || '—')}</strong></div>
        <div><span>备注</span><strong>${esc(doc.remark || '—')}</strong></div>
      </div>
      <div class="table-wrap">
        <table class="data doc-lines">
          <thead><tr><th>关联单据</th><th class="right">开票金额</th></tr></thead>
          <tbody>${(doc.allocations || [])
            .map((a) => `<tr><td><span class="doc-no">${esc(a.billNo)}</span></td><td class="right amount">${money(a.amount)}</td></tr>`)
            .join('')}</tbody>
        </table>
      </div>
      <div class="doc-summary"><table>
        <tr><td>价税合计</td><td>${money(doc.amount)}</td></tr>
        <tr><td>不含税金额</td><td>${money(doc.netAmount != null ? doc.netAmount : n(doc.amount) - n(doc.taxAmount))}</td></tr>
        <tr><td>${doc.type === 'purchase' ? '进项税额' : '销项税额'}</td><td>${money(doc.taxAmount)}</td></tr>
        <tr><td>税负率</td><td>${doc.type === 'sales' && doc.taxBurden != null ? `${n(doc.taxBurden).toFixed(2)}%` : '—'}</td></tr>
        <tr class="grand"><td>税价关系</td><td>${doc.type === 'purchase' ? '可抵扣进项' : '销项税额'}</td></tr>
      </table></div>`;
    openContentModal({
      title: '发票详情',
      subtitle: `${doc.no} · ${doc.partnerName}`,
      body,
      footer: docFootHTML([
        { label: '发票管理', buttons: [`<button class="btn danger" data-action="delete-invoice" data-id="${doc.id}">${icon('trash')} 删除发票</button>`] },
        {
          label: '完成',
          buttons: [
            `<button class="btn" data-action="close-modal">关闭</button>`,
            `<button class="btn primary" data-action="edit-invoice" data-id="${doc.id}">${icon('edit')} 修改发票</button>`,
          ],
        },
      ]),
      size: 'lg',
    });
  }

  function showTodos() {
    const todos = state.data.todos || [];
    const body = `<div class="todo-list" style="margin:-10px -22px -18px">
      ${todos.map(todoHTML).join('') || `<div class="table-empty">今天没有待办事项</div>`}
    </div>`;
    openContentModal({
      title: '待办事项',
      subtitle: `${todos.length} 项需要处理`,
      body,
      footer: `<button class="btn" data-action="close-modal">关闭</button>`,
    });
  }

  /* ------------------------------------------------------------
     开单 / 资料表单
     ------------------------------------------------------------ */
  function partnerOptions(type, selected = '', withEmpty = true) {
    const list = state.data.partners
      .filter((p) => (Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type]).includes(type))
      .sort((a, b) => a.code.localeCompare(b.code));
    return `${withEmpty ? '<option value="">请选择</option>' : ''}${list
      .map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`)
      .join('')}`;
  }

  function warehouseOptions(selected = '') {
    return state.data.warehouses
      .map((w) => `<option value="${w.id}" ${w.id === selected ? 'selected' : ''}>${esc(w.name)}</option>`)
      .join('');
  }

  // 已审核进货单下拉（用于订货单/出库单关联成本来源）
  function purchaseOptions(selected = '') {
    const list = (state.data.purchases || [])
      .filter((p) => p.status === 'approved')
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return `<option value="">按近期入库价自动取成本</option>${list
      .map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.no)} · ${esc(p.supplierName || '')} · ${esc(p.date)}</option>`)
      .join('')}`;
  }

  function itemOptions(kind, selected = '') {
    return `<option value="">选择商品</option>${state.data.items
      .map((i) => {
        const price = kind === 'purchase' ? i.purchasePrice : i.salePrice;
        return `<option value="${i.id}" data-price="${price}" ${i.id === selected ? 'selected' : ''}>${esc(i.name)} ${esc(i.spec || '')}（库存 ${qtyText(i.stock)} ${esc(i.unit)}）</option>`;
      })
      .join('')}`;
  }

  function partnerPickerItem(p) {
    const roles = Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type];
    const roleText = roles.includes('customer') && roles.includes('supplier') ? '客户/供应商' : roles.includes('supplier') ? '供应商' : '客户';
    return {
      id: p.id,
      label: p.name,
      meta: `${p.code || ''} · ${roleText}${p.contact ? ` · ${p.contact}` : ''}${p.phone ? ` · ${p.phone}` : ''}${p.city ? ` · ${p.city}` : ''}`,
      search: `${p.name} ${p.code || ''} ${p.contact || ''} ${p.phone || ''} ${p.city || ''} ${p.address || ''}`.toLowerCase(),
      searchFields: [p.name, p.code, p.contact, p.phone, p.city, p.address],
      price: null,
    };
  }

  function pickerItems(kind, role, priceKind, includeAll = false) {
    if (kind === 'partner') {
      return state.data.partners
        .filter((p) => includeAll || (Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type]).includes(role))
        .sort((a, b) => String(a.code).localeCompare(String(b.code)))
        .map((p) => {
          const roles = Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type];
          const roleText = roles.includes('customer') && roles.includes('supplier') ? '客户/供应商' : roles.includes('supplier') ? '供应商' : '客户';
          return {
            id: p.id,
            label: p.name,
            meta: `${p.code} · ${roleText}${p.contact ? ` · ${p.contact}` : ''}${p.phone ? ` · ${p.phone}` : ''}${p.city ? ` · ${p.city}` : ''}`,
            search: `${p.name} ${p.code} ${p.contact || ''} ${p.phone || ''} ${p.city || ''} ${p.address || ''}`.toLowerCase(),
            searchFields: [p.name, p.code, p.contact, p.phone, p.city, p.address],
            price: null,
          };
        });
    }
    return state.data.items
      .slice()
      .sort((a, b) => String(a.code).localeCompare(String(b.code)))
      .map((i) => {
        const price = priceKind === 'purchase' ? i.purchasePrice : i.salePrice;
        return {
          id: i.id,
          label: `${i.name}${i.spec ? ` ${i.spec}` : ''}`,
          meta: `${i.manageStock === false ? '不管理库存' : `库存 ${qtyText(i.stock)} ${i.unit || ''}`}${i.code ? ` · ${i.code}` : ''} · 税率 ${i.taxRate ?? 13}%`,
          search: `${i.name} ${i.spec || ''} ${i.code || ''} ${i.category || ''} ${(i.aliases || []).join(' ')}`.toLowerCase(),
          searchFields: [i.name, i.spec, i.code, i.category, ...(i.aliases || [])],
          price,
          taxRate: i.taxRate ?? 13,
        };
      });
  }

  function pickerHTML(kind, role, selectedId, priceKind, selectedTaxRate = null, includeAll = false, suffixHTML = '') {
    const items = pickerItems(kind, role, priceKind, includeAll);
    let selected = items.find((x) => x.id === selectedId);
    // 预填项即使不在当前角色筛选内也要带出名称：例如往来单位档案未勾「供应商」，
    // 但历史进货单引用了它，打开付款表单时仍应显示单位名称而不是空白。
    if (!selected && selectedId && kind === 'partner') {
      const p = (state.data.partners || []).find((x) => x.id === selectedId);
      if (p) selected = partnerPickerItem(p);
    }
    const isPartner = kind === 'partner';
    const effectiveTaxRate = selectedTaxRate != null ? selectedTaxRate : selected && selected.taxRate;
    const placeholder = isPartner
      ? role === 'supplier' ? '输入供应商名称、编码、电话检索' : '输入客户名称、编码、电话检索'
      : '输入商品名称、编码、规格检索';
    return `<div class="picker" data-picker="${kind}" data-role="${role || ''}" data-price-kind="${priceKind || ''}" data-picker-all="${includeAll ? '1' : ''}">
      <div class="picker-control">
        ${icon('search')}
        <input class="picker-input" type="text" autocomplete="off" placeholder="${placeholder}" value="${selected ? esc(selected.label) : ''}" data-picker-input>
        <input type="hidden" ${isPartner ? 'name="partnerId" data-partner-select' : 'class="line-item"'} data-picker-value value="${selected ? selected.id : ''}" ${selected && selected.price != null ? `data-price="${selected.price}"` : ''} ${!isPartner && effectiveTaxRate != null ? `data-tax-rate="${effectiveTaxRate}"` : ''}>
        ${suffixHTML}
        <button type="button" class="picker-clear" data-picker-clear title="清除" aria-label="清除">${icon('close')}</button>
      </div>
      <div class="picker-menu" data-picker-menu hidden></div>
    </div>`;
  }

  function partnerPickerHTML(role, selectedId = '', includeAll = false, looseRole = false) {
    // looseRole：收付款/开票场景允许选择任意往来单位。业务上可能存在单位已发生
    // 进货/付款但档案角色未及时勾选「供应商」的情况，不应因此选不到该单位。
    return pickerHTML('partner', looseRole ? '' : role, selectedId, '', null, includeAll || looseRole);
  }

  function itemPickerHTML(kind, selectedId = '', selectedTaxRate = null, suffixHTML = '') {
    return pickerHTML('item', '', selectedId, kind, selectedTaxRate, false, suffixHTML);
  }

  function pickerParts(input) {
    const box = input.closest('.picker');
    return {
      box,
      hidden: box ? box.querySelector('[data-picker-value]') : null,
      menu: box ? box.querySelector('[data-picker-menu]') : null,
    };
  }

  function pickerMatchItems(input) {
    const box = input.closest('.picker');
    return pickerItems(box.dataset.picker, box.dataset.role, box.dataset.priceKind, box.dataset.pickerAll === '1');
  }

  function pickerMenuHTML(input, query = '') {
    const q = String(query || '').trim().toLowerCase();
    const items = pickerMatchItems(input);
    const matched = q ? items.filter((x) => matchText(x.searchFields || [x.search], q)) : items;
    const box = input.closest('.picker');
    const isItem = box && box.dataset.picker === 'item';
    const addBtn = isItem
      ? `<button type="button" class="picker-option picker-new-item" data-action="quick-add-item" data-kind="${esc(box.dataset.priceKind || 'sale')}">${icon('plus')} 新增商品</button>`
      : '';
    if (!matched.length) {
      return `<div class="picker-empty">${items.length ? '没有匹配结果，换个关键词试试' : '暂无档案，请先在对应资料页新增'}</div>${addBtn}`;
    }
    return matched
      .slice(0, 40)
      .map((x) => `<button type="button" class="picker-option" data-picker-option data-id="${esc(x.id)}" data-price="${x.price == null ? '' : x.price}">
        <span>${esc(x.label)}</span><small>${esc(x.meta)}</small>
      </button>`)
      .join('') + addBtn;
  }

  function openPicker(input, all = false) {
    const { menu } = pickerParts(input);
    if (!menu) return;
    menu.innerHTML = pickerMenuHTML(input, all ? '' : input.value);
    menu.hidden = false;
    const selected = input.closest('.picker').querySelector('.picker-option');
    if (selected) selected.classList.add('on');
  }

  function closePicker(input) {
    const { menu } = pickerParts(input);
    if (menu) menu.hidden = true;
  }

  function setPickerItem(input, item) {
    const { hidden } = pickerParts(input);
    if (!hidden) return;
    if (!item) {
      input.value = '';
      hidden.value = '';
      hidden.removeAttribute('data-price');
      input.setCustomValidity('');
    } else {
      input.value = item.label;
      hidden.value = item.id;
      if (item.price != null) hidden.dataset.price = item.price;
      else hidden.removeAttribute('data-price');
      if (item.taxRate != null) {
        hidden.dataset.taxRate = item.taxRate;
        const lineRate = input.closest('tr')?.querySelector('.line-rate');
        if (lineRate) lineRate.value = item.taxRate;
      } else hidden.removeAttribute('data-tax-rate');
      input.setCustomValidity('');
    }
    closePicker(input);
    hidden.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function syncPickerFromInput(input, exactOnly = true) {
    const items = pickerMatchItems(input);
    const value = input.value.trim();
    const exact = items.find((x) => x.label === value);
    if (exact) {
      setPickerItem(input, exact);
      return true;
    }
    const { hidden } = pickerParts(input);
    if (hidden && hidden.value) {
      hidden.value = '';
      hidden.removeAttribute('data-price');
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (!exactOnly && value) {
      const matches = items.filter((x) => matchText(x.searchFields || [x.search], value));
      if (matches.length === 1) {
        setPickerItem(input, matches[0]);
        return true;
      }
    }
    return false;
  }

  function selectPickerById(form, id) {
    const box = form && form.querySelector('[data-picker="partner"]');
    if (!box || !id) return;
    const input = box.querySelector('[data-picker-input]');
    const item = pickerMatchItems(input).find((x) => x.id === id);
    if (item) setPickerItem(input, item);
  }

  function filterPicker(input) {
    const { hidden, menu } = pickerParts(input);
    if (!menu) return;
    const value = input.value.trim();
    const items = pickerMatchItems(input);
    const exact = items.find((x) => x.label === value);
    if (exact) {
      if (hidden && hidden.value !== exact.id) {
        hidden.value = exact.id;
        if (exact.price != null) hidden.dataset.price = exact.price;
        else hidden.removeAttribute('data-price');
        if (exact.taxRate != null) hidden.dataset.taxRate = exact.taxRate;
        else hidden.removeAttribute('data-tax-rate');
        hidden.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else if (hidden && hidden.value) {
      hidden.value = '';
      hidden.removeAttribute('data-price');
      hidden.removeAttribute('data-tax-rate');
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
    }
    menu.innerHTML = pickerMenuHTML(input, value);
    menu.hidden = false;
  }

  function docLineHTML(kind, line = null, defaultRate = 13) {
    const lineRate = line && line.taxRate != null ? line.taxRate : defaultRate;
    const snCapable = kind === 'purchase' || kind === 'sale';
    const uid = `sn_${++state.snDraftSeq}`;
    const initialSn = line && line.useSn ? { enabled: true, list: (line.snList || []).slice() } : { enabled: false, list: [] };
    state.snDrafts[uid] = initialSn;
    const snBtn = snCapable
      ? `<button type="button" class="sn-line-btn" data-action="edit-line-sn" data-uid="${uid}" title="录入 / 选择 SN 序列号">${icon('box')} <span>SN</span></button>`
      : '';
    const rowRemark = line && line.remark ? String(line.remark) : '';
    return `<tr data-sn-uid="${uid}">
      <td class="line-insert-cell"><button type="button" class="line-insert" data-action="insert-doc-line" data-kind="${kind}" title="在此行下方插入一行" aria-label="在此行下方插入一行">${icon('plus')}</button></td>
      <td><div class="line-item-row">${itemPickerHTML(kind, line ? line.itemId : '', line ? line.taxRate : null, snBtn)}<button type="button" class="line-add-item" data-action="quick-add-item" data-kind="${kind}" title="直接新增商品并选中本行" aria-label="新增商品">${icon('plus')}</button></div></td>
      <td><input class="line-qty" type="number" min="0.001" step="0.001" value="${line ? line.qty : 1}" required></td>
      <td><input class="line-price" type="number" min="0" step="0.01" value="${line ? line.price : ''}" placeholder="0.00" required><span class="price-hint"></span></td>
      <td class="rate-cell"><input class="line-rate" type="number" min="0" max="100" step="1" value="${lineRate}">%</td>
      <td class="net-cell">¥0.00</td>
      <td class="tax-cell">¥0.00</td>
      <td class="amount-cell">¥0.00</td>
      <td><input class="line-remark" type="text" maxlength="120" value="${esc(rowRemark)}" placeholder="本行备注（选填）" title="本行商品备注"></td>
      <td><button type="button" class="del-line" data-action="remove-line" title="删除行">${icon('trash')}</button></td>
    </tr>`;
  }

  /** 行内 SN 按钮文案：显示是否已启用及录入数量。 */
  function refreshSnButtons(form) {
    if (!form) return;
    $$('.sn-line-btn', form).forEach((btn) => {
      const d = state.snDrafts[btn.dataset.uid];
      const label = btn.querySelector('span');
      if (!label || !d) return;
      label.textContent = d.enabled ? `SN ${d.list.length}` : 'SN';
      btn.classList.toggle('on', !!d.enabled);
    });
  }

  /** 打开行内 SN 编辑弹层：入库录入 SN，出库勾选/搜索 SN。 */
  function openLineSnEditor(btn) {
    const form = btn.closest('form[data-form="doc"]');
    if (!form) return;
    const uid = btn.dataset.uid;
    const row = btn.closest('tr');
    const itemId = row.querySelector('.line-item')?.value || '';
    const item = state.data.items.find((i) => i.id === itemId);
    if (!item) return toast('请先选择商品，再录入 SN', 'error');
    const qty = n(row.querySelector('.line-qty')?.value);
    if (!(qty > 0)) return toast('请先填写正确的商品数量', 'error');
    const kind = form.dataset.kind;
    const isP = kind === 'purchase';
    const draft = state.snDrafts[uid] || { enabled: false, list: [] };
    const inStock = (state.data.serials || []).filter(
      (s) => s.itemId === itemId && s.status === 'inStock'
    );
    const picked = new Set(draft.list);
    const body = `
      <div class="sn-editor" data-uid="${uid}" data-kind="${kind}" data-qty="${qty}">
        <div class="sn-editor-head">
          <label class="sn-enable"><input type="checkbox" data-sn-enable ${draft.enabled ? 'checked' : ''}> <b>录入 SN 序列号</b></label>
          <span class="sn-meta">${esc(item.name)} ${esc(item.spec || '')} · 数量 ${qty} ${esc(item.unit || '')}</span>
        </div>
        ${isP ? `
          <p class="sn-tip">按数量录入 SN（<b>可以少于商品数量</b>，未录 SN 的部分按普通库存管理），可用逗号、空格或换行分隔，连续编号可直接粘贴。审核入库后 SN 自动进入在库台账；库存总数仍按商品数量增加。</p>
          <textarea class="sn-input" data-sn-text rows="6" placeholder="例如：SN001, SN002, SN003 或每行一个">${esc(draft.list.join('\n'))}</textarea>
          <div class="sn-count">已录入 <b data-sn-count>${draft.list.length}</b> / 最多 <b>${qty}</b></div>
        ` : `
          <p class="sn-tip">在库 SN 共 <b>${inStock.length}</b> 件。可勾选要出库的 SN（<b>可以少于出库数量</b>），未选具体 SN 时按入库先后自动核销；SN 只是可选标记，库存数量始终按出库数量扣减，保持总数一致。</p>
          <div class="sn-search-row"><input type="search" data-sn-search placeholder="搜索 SN 或入库单号" autocomplete="off"><button type="button" class="btn sm subtle" data-action="sn-select-all">全选 / 清空</button></div>
          <div class="sn-list" data-sn-list>${inStock.length
            ? inStock.map((s) => `<label class="sn-item" data-sn="${esc(s.sn)}"><input type="checkbox" data-sn-pick value="${esc(s.sn)}" ${picked.has(s.sn) ? 'checked' : ''}><span class="sn-item-no">${esc(s.sn)}</span><span class="sn-item-sub">${esc(s.inDocNo || '')} · ${esc(s.inDate || '')}</span></label>`).join('')
            : `<div class="sn-empty">该商品暂无在库 SN。本行会按普通数量出库，库存数量同步减少。</div>`}</div>
          <div class="sn-count">已选择 <b data-sn-count>${draft.list.length}</b> / 最多 <b>${qty}</b></div>
        `}
      </div>`;
    openContentModal({
      title: isP ? '入库 SN 录入' : '出库 SN 选择',
      subtitle: `${item.name} · 一个 SN 对应一件商品`,
      body,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="button" class="btn primary" data-action="save-line-sn">保存 SN</button>`,
    }, { nested: true });
    const layer = $('#modalRoot .modal-layer.nested:last-child') || $('#modalRoot');
    const editor = $('[data-sn-editor], .sn-editor', layer);
    const enable = $('[data-sn-enable]', layer);
    const setDisabled = () => {
      $$('[data-sn-text], [data-sn-search], [data-sn-pick], [data-action="sn-select-all"]', layer)
        .forEach((el) => { el.disabled = !enable.checked; });
    };
    setDisabled();
    enable.addEventListener('change', setDisabled);
    const countEl = $('[data-sn-count]', layer);
    const text = $('[data-sn-text]', layer);
    if (text) {
      text.addEventListener('input', () => {
        const list = parseSnText(text.value);
        countEl.textContent = list.length;
      });
    }
    const search = $('[data-sn-search]', layer);
    if (search) {
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        $$('.sn-item', layer).forEach((el) => {
          el.hidden = !!q && !el.dataset.sn.toLowerCase().includes(q) && !(el.textContent || '').toLowerCase().includes(q);
        });
      });
    }
    editor.dataset.uid = uid;
    state.snEditor = { uid, form };
  }

  function parseSnText(text) {
    return String(text || '').split(/[,，;；\s]+/).map((x) => x.trim()).filter(Boolean);
  }

  async function saveLineSn() {
    const editor = state.snEditor;
    if (!editor) return;
    const layer = $('#modalRoot .modal-layer.nested:last-child') || $('#modalRoot');
    const enable = $('[data-sn-enable]', layer);
    const qty = n($('.sn-editor', layer)?.dataset.qty);
    let list = [];
    if (enable.checked) {
      const text = $('[data-sn-text]', layer);
      if (text) list = parseSnText(text.value);
      else list = $$('[data-sn-pick]:checked', layer).map((el) => el.value);
      if (new Set(list).size !== list.length) return toast('SN 有重复，请检查后重试', 'error');
      // v1.8.1：SN 可少于商品数量，只需不超过数量；留空表示不追踪 SN / 出库自动核销
      if (list.length > qty) {
        return toast(`SN 数量（${list.length}）不能多于商品数量（${qty}）`, 'error');
      }
    }
    state.snDrafts[editor.uid] = { enabled: !!enable.checked, list };
    closeModal();
    refreshSnButtons(editor.form);
    toast(enable.checked ? `已录入 ${list.length} 个 SN` : '已取消本行 SN 录入');
  }

  function openQuickPartner(role) {
    document.querySelector('.quick-partner-overlay')?.remove();
    const label = role === 'supplier' ? '供应商' : '客户';
    const wrap = document.createElement('div');
    wrap.className = 'quick-partner-overlay';
    wrap.innerHTML = `<form class="quick-partner-box" data-form="quick-partner" data-role="${role}">
      <div class="quick-partner-head"><div><h3>新增${label}</h3><p>不用离开当前单据，保存后自动选中</p></div><button type="button" class="icon-btn" data-action="close-quick-partner">${icon('close')}</button></div>
      <div class="form-grid">
        <div class="field span2"><label>${label}名称 <em>*</em></label><input name="name" required autofocus></div>
        <div class="field"><label>联系人 <em>*</em></label><input name="contact" required></div>
        <div class="field"><label>联系电话 <em>*</em></label><input name="phone" required placeholder="手机或带区号固定电话"></div>
        <div class="field span2"><label>地址 <em>*</em></label><input name="address" placeholder="填写地址后自动识别城市" required></div>
        <div class="field"><label>城市</label><input name="city"></div>
        <div class="field"><label>税号 <em>*</em></label><input name="taxNo" maxlength="18" placeholder="18 位统一社会信用代码" required></div>
        <div class="field"><label>开户行 <em>*</em></label><input name="bank" placeholder="开户银行" required></div>
        <div class="field"><label>银行账号 <em>*</em></label><input name="bankAccount" placeholder="银行帐号" required></div>
        <div class="field"><label>信用额度</label><input name="creditLimit" type="number" min="0" step="0.01" value="0"></div>
      </div>
      <div class="quick-partner-foot"><button type="button" class="btn" data-action="close-quick-partner">取消</button><button type="submit" class="btn primary">保存并选中</button></div>
    </form>`;
    document.body.appendChild(wrap);
    setTimeout(() => wrap.querySelector('input[name="name"]')?.focus(), 30);
  }

  async function saveQuickPartner(form) {
    const payload = {
      type: form.dataset.role || 'customer',
      name: form.elements.name.value.trim(),
      contact: form.elements.contact.value.trim(),
      phone: form.elements.phone.value.trim(),
      address: form.elements.address.value.trim(),
      city: form.elements.city.value.trim(),
      taxNo: form.elements.taxNo.value.trim().toUpperCase(),
      bank: form.elements.bank ? form.elements.bank.value.trim() : '',
      bankAccount: form.elements.bankAccount ? form.elements.bankAccount.value.trim() : '',
      requireBankInfo: true,
      creditLimit: n(form.elements.creditLimit.value),
    };
    if (!payload.name) throw new Error('请填写单位名称');
    if (!payload.contact) throw new Error('请填写联系人');
    if (!validContactPhone(payload.phone)) throw new Error('联系电话格式不正确，请填写手机号或带区号的固定电话');
    if (!payload.address) throw new Error('请填写地址');
    if (!validTaxNo(payload.taxNo)) throw new Error('税号应为 18 位统一社会信用代码');
    if (!payload.bank) throw new Error('请填写开户行');
    if (!payload.bankAccount) throw new Error('请填写银行账号');
    const partner = await api('/api/partners', { method: 'POST', body: payload });
    state.data.partners.push(partner);
    const docForm = findFormByFormName('doc');
    if (docForm) selectPickerById(docForm, partner.id);
    form.closest('.quick-partner-overlay')?.remove();
    toast(`「${partner.name}」已新增并选中`);
  }

  // v1.8.6：收集某客户用过的收件地址（出库单/订货单历史，去重后按日期倒序）
  function collectRecipientHistory(customerId) {
    if (!customerId) return [];
    const map = new Map();
    const push = (d, kind) => {
      const name = String(d.recipientName || '').trim();
      const phone = String(d.recipientPhone || '').trim();
      const address = String(d.recipientAddress || '').trim();
      if (!name && !phone && !address) return;
      const key = `${name}|${phone}|${address}`;
      const date = String(d.date || '');
      if (!map.has(key)) map.set(key, { name, phone, address, date, no: String(d.no || ''), kind });
      else {
        const prev = map.get(key);
        if (date > prev.date) { prev.date = date; prev.no = String(d.no || ''); prev.kind = kind; }
      }
    };
    (state.data.sales || []).filter((s) => s.customerId === customerId).forEach((s) => push(s, '出库单'));
    (state.data.orders || []).filter((o) => o.customerId === customerId && o.status !== 'cancelled').forEach((o) => push(o, '订货单'));
    return [...map.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);
  }

  function applyRecipient(form, info) {
    if (!form || !info) return;
    const set = (name, value) => { const el = form.elements[name]; if (el) el.value = value || ''; };
    set('recipientName', info.name);
    set('recipientPhone', info.phone);
    set('recipientAddress', info.address);
  }

  // 默认收件信息：优先该客户最近一次历史，其次客户档案
  function defaultRecipient(customerId, partner) {
    const list = collectRecipientHistory(customerId);
    if (list.length) return list[0];
    if (partner) return { name: partner.contact || '', phone: partner.phone || '', address: partner.address || '' };
    return null;
  }

  /** 客户的收件人档案条目（含历史，去重）：档案在前，历史在后 */
  function collectRecipientOptions(customerId, partner) {
    const list = [];
    const seen = new Set();
    const push = (r, src) => {
      const name = String(r.name || '').trim();
      const phone = String(r.phone || '').trim();
      const address = String(r.address || '').trim();
      if (!name && !phone && !address) return;
      const key = `${name}|${phone}|${address}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ name, phone, address, tag: String(r.tag || '').trim(), source: src, date: String(r.date || '') });
    };
    if (partner && Array.isArray(partner.recipients)) partner.recipients.forEach((r) => push(r, '档案'));
    collectRecipientHistory(customerId).forEach((r) => push(r, r.kind || '历史'));
    if (!list.length && partner) push({ name: partner.contact, phone: partner.phone, address: partner.address, tag: '默认' }, '档案');
    return list.slice(0, 30);
  }

  // 一键填写：用该客户最近一次的收件信息覆盖三个字段
  function autofillRecipient() {
    const form = findFormByFormName('doc');
    if (!form) return;
    const customerId = formPartnerId(form);
    if (!customerId) return toast('请先选择客户', 'error');
    const customer = state.data.partners.find((p) => p.id === customerId);
    const best = defaultRecipient(customerId, customer);
    if (!best || (!best.name && !best.phone && !best.address)) return toast('该客户暂无可用收件信息', 'error');
    applyRecipient(form, best);
    toast('已带入最近的收件信息');
  }

  // 历史地址下拉：展示该客户用过的地址，点击直接代入
  /** 把单据里当前收件信息保存为客户档案的常用收件人 */
  function saveCurrentRecipient() {
    const form = findFormByFormName('doc');
    if (!form) return;
    const customerId = formPartnerId(form);
    if (!customerId) return toast('请先选择客户', 'error');
    const val = (n) => { const e = form.elements[n]; return e ? String(e.value || '').trim() : ''; };
    const info = { name: val('recipientName'), phone: val('recipientPhone'), address: val('recipientAddress') };
    if (!info.name && !info.phone && !info.address) return toast('请先填写收件信息', 'error');
    const partner = (state.data.partners || []).find((p) => p.id === customerId);
    if (!partner) return toast('客户档案不存在', 'error');
    openFormModal({
      title: '存为常用收件人',
      subtitle: `${partner.name || ''} · 保存后可随时在单据中下拉选用`,
      body: `<div class="form-grid settings-form">
        <div class="field"><label>备注名称</label><input name="tag" placeholder="例如：仓库 / 办公室 / 张经理家" maxlength="20"></div>
        <div class="field"><label>收件人</label><input name="rName" value="${esc(info.name)}"></div>
        <div class="field"><label>电话</label><input name="rPhone" value="${esc(info.phone)}"></div>
        <div class="field span2"><label>地址</label><textarea name="rAddress" rows="2">${esc(info.address)}</textarea></div>
      </div>`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn primary">${icon('check')} 保存</button>`,
      nested: true,
    });
    const forms = $$('#modalRoot form');
    const mf = forms.length ? forms[forms.length - 1] : null;
    if (!mf) return;
    mf.onsubmit = async (e) => {
      e.preventDefault();
      const v = (n) => { const el = mf.elements[n]; return el ? el.value.trim() : ''; };
      const recipients = collectRecipientOptions(customerId, partner)
        .filter((r) => r.source === '档案')
        .map((r, i) => ({ id: r.id || `rc_${i}`, name: r.name, phone: r.phone, address: r.address, tag: r.tag }));
      recipients.push({ id: `rc_${Date.now()}`, name: v('rName'), phone: v('rPhone'), address: v('rAddress'), tag: v('tag') });
      try {
        const updated = await api(`/api/partners/${encodeURIComponent(customerId)}`, { method: 'PATCH', body: { recipients } });
        const idx = state.data.partners.findIndex((p) => p.id === customerId);
        if (idx >= 0) state.data.partners[idx] = { ...state.data.partners[idx], ...updated };
        closeModal();
        toast('已保存到客户档案，下次可直接选择');
      } catch (err) { toast(err.message || '保存失败', 'error'); }
    };
  }

  function toggleRecipientHistory(btn) {
    const form = btn.closest('form');
    if (!form) return;
    const wrap = form.querySelector('.recipient-history-wrap');
    const menu = wrap && wrap.querySelector('.recipient-history-menu');
    if (!menu) return;
    if (!menu.hidden) { menu.hidden = true; return; }
    const customerId = formPartnerId(form);
    if (!customerId) { toast('请先选择客户', 'error'); return; }
    const partner = (state.data.partners || []).find((p) => p.id === customerId);
    const list = collectRecipientOptions(customerId, partner);
    if (!list.length) { toast('该客户暂无历史地址，请点「一键粘贴地址」添加', 'error'); return; }
    const curAddr = form.elements.recipientAddress ? String(form.elements.recipientAddress.value || '').trim() : '';
    menu.innerHTML = list.map((h, i) => `<button type="button" class="recipient-history-item${curAddr && curAddr === String(h.address || '').trim() ? ' selected' : ''}" data-recipient-index="${i}">
      <span class="rh-name">${esc(h.name || '—')} · ${esc(h.phone || '—')}${h.tag ? ' · ' + esc(h.tag) : ''}</span>
      <span class="rh-addr">${esc(h.address || '—')}</span>
      <small>${esc(h.source)}${h.no ? ' · ' + esc(h.no) : ''}${h.date ? ' · ' + esc(h.date) : ''}</small>
    </button>`).join('');
    menu.hidden = false;
    $$('.recipient-history-item', menu).forEach((item) => {
      item.addEventListener('click', () => {
        const h = list[Number(item.dataset.recipientIndex)];
        applyRecipient(form, h);
        menu.hidden = true;
        toast('已代入历史地址');
      });
    });
  }

  /**
   * 解析粘贴的收件文本：支持「姓名 电话 地址」连写、标签式、换行分隔。
   * 返回 { name, phone, address, hits }，任一项可能为空。
   */
  const ADDR_HINTS = /[省自治区市区县镇街道村路街巷弄大道号栋幢单元室楼层组园区大厦广场中心]/;
  // 地址强特征：命中越多越可能是地址；用于多规则打分，而非单一规则判定
  const ADDR_STRONG = /(省|自治区|市|区|县|镇|街道|路|街|大道|巷|弄|号|栋|幢|单元|室|楼层|大厦|广场|园区)/g;
  const NAME_TOKENS = /(先生|女士|小姐|同学|师傅|老师)/;

  /** 从乱序文本里挑出地址片段：优先省级开头，其次用路/号等特征定位连续片段 */
  function pickAddressChunk(text) {
    const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return '';
    // 省/自治区/直辖市开头：一直取到末尾（末尾通常是门牌），用电话/姓名锚点截断）
    let m = /([\u4e00-\u9fa5]{2,8}(?:省|自治区|特别行政区)|(?:北京|上海|天津|重庆)市)/.exec(clean);
    let start = m ? m.index : -1;
    if (start < 0) {
      // 无省级：找市/区/路/号特征，取特征前最多 2 个汉字作为城市起点
      m = /([\u4e00-\u9fa5]{2,6}(?:市|区|县))/.exec(clean);
      if (m) start = Math.max(0, m.index - 2);
      else {
        m = /([\u4e00-\u9fa5]{2,8}(?:路|街|大道|巷|弄))/.exec(clean);
        if (m) start = m.index;
      }
    }
    if (start < 0) return '';
    let end = clean.length;
    // 若地址后面还有「姓名/先生/女士」或多余分隔，截到姓名前
    const tail = /[\s,，;；]+([\u4e00-\u9fa5]{2,4})(?:先生|女士)?\s*$/.exec(clean.slice(start));
    if (tail && !ADDR_HINTS.test(tail[1])) end = start + tail.index;
    return clean.slice(start, end).trim();
  }

  /** 从乱序文本里挑出姓名：去掉地址特征片段和电话后，取 2~4 位汉字（可带先生/女士） */
  function pickNameChunk(text, address) {
    let rest = String(text || '');
    if (address) rest = rest.split(address).join(' ');
    rest = rest
      .replace(/(?:\+?86[-\s]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}/g, ' ')
      .replace(/0\d{2,3}[-\s]?\d{7,8}/g, ' ');
    const m = /([\u4e00-\u9fa5·]{2,4})(?:\s*(?:先生|女士))?/u.exec(rest);
    if (!m) return '';
    if (/[省市区县镇村路街号栋幢单元室楼层组园区]/.test(m[1])) return '';
    return m[1].trim();
  }

  // 地址打分：强特征出现次数 + 长度 + 门牌收尾，越高越像地址
  function addressScore(s) {
    const str = String(s || '');
    if (!str) return -999;
    const matches = str.match(ADDR_STRONG);
    let score = (matches ? matches.length : 0) * 3;
    score += Math.min(20, str.length / 6);
    if (/\d+\s*(号|栋|幢|室|楼|单元)/.test(str)) score += 8;
    if (/^(?:北京|上海|天津|重庆|[一-龥]{2,8}(省|自治区))/.test(str)) score += 6;
    return score;
  }
  // 姓名判定：2~4 位汉字（可带称谓/间隔号），不含地址特征字
  function looksLikeName(s) {
    const v = String(s || '').replace(/\s+/g, '');
    if (!/^[\u4e00-\u9fa5·]{2,4}(先生|女士|小姐|同学|师傅|老师)?$/.test(v)) return false;
    return !ADDR_HINTS.test(v);
  }
  function cleanName(s) {
    return String(s || '').replace(NAME_TOKENS, '').replace(/\s+/g, '').slice(0, 20);
  }

  function parseRecipientText(raw) {
    let text = String(raw || '').replace(/\r/g, '\n').trim();
    if (!text) return { name: '', phone: '', address: '', hits: [] };
    const hits = [];
    const cut = (re) => {
      const m = re.exec(text);
      if (!m) return '';
      text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
      hits.push(m[1] ? m[1].trim() : m[0].trim());
      return (m[1] || m[0]).trim();
    };

    /* 1. 带标签的字段先取走（标签可乱序，冒号可省略） */
    let name = cleanName(cut(/(?:收件人|收货人|联系人|姓名)\s*[:：]?\s*([\u4e00-\u9fa5A-Za-z·\s]{2,12}?)(?=\s*(?:联系电话|手机号|手机号码|电话|手机|详细地址|收货地址|地址|收件人|收货人|联系人|姓名|$|\n))/));
    let phone = cut(/(?:联系电话|手机号|手机号码|电话|手机)\s*[:：]?\s*([0-9+()\-—\s]{7,24}?)(?=\s*(?:详细地址|收货地址|地址|姓名|收件人|收货人|联系人|电话|手机|$|\n))/);
    let address = cut(/(?:详细地址|收货地址|地址)\s*[:：]?\s*([^\n]{4,300})/i);

    /* 2. 无标签：找手机号/座机（允许空格/横线分段） */
    if (!phone) {
      const m = /(?:\+?86[-\s]?)?(1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}|0\d{2,3}[-\s]?\d{7,8})/.exec(text);
      if (m) {
        phone = m[1].replace(/[-\s]/g, '');
        hits.push(phone);
        text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
      }
    }

    /* 3. 多规则分析剩余文本：不再只靠单一顺序规则 */
    const rest = String(text).replace(/[\n\r]+/g, ' ').replace(/^[,，。;；:：\-—\s]+|[,，。;；:：\-—\s]+$/g, '').trim();
    if (!address || !name) {
      // 候选地址片段：a) 强特征定位  b) 去掉疑似姓名后的整段
      const cands = [];
      const chunk = pickAddressChunk(rest);
      if (chunk) cands.push(chunk);
      if (rest.length >= 4) cands.push(rest);
      const scored = cands.map((c) => ({ text: c.trim(), score: addressScore(c) }))
        .filter((c) => c.text)
        .sort((a, b) => b.score - a.score);

      // 对每种地址候选，枚举姓名位置：开头 / 末尾 / 独立片段，打分取最优组合
      let best = null;
      for (const cand of scored) {
        const addr = cand.text;
        const remainder = rest.split(addr).join(' ').replace(/\s+/g, ' ').trim();
        const variants = [];
        // 姓名在地址前面
        const head = /^([\u4e00-\u9fa5·]{2,4}(?:先生|女士|小姐|老师|师傅)?)\s*$/.exec(remainder.split(addr)[0] || remainder);
        // 用更通用的方式：从 remainder 中找所有 2~4 字汉字片段
        const pieces = remainder.match(/[\u4e00-\u9fa5·]{2,4}(?:先生|女士|小姐|同学|师傅|老师)?/g) || [];
        pieces.forEach((p) => { if (looksLikeName(p)) variants.push({ name: p, addr, score: cand.score + 5 }); });
        // 名字紧贴地址末尾（无分隔）：从地址串尾部剥离 2~4 字姓名
        const tail = /^(.*?)([\u4e00-\u9fa5·]{2,4}(?:先生|女士|小姐|老师|师傅)?)$/.exec(addr);
        if (tail && looksLikeName(tail[2]) && addressScore(tail[1]) > 6) {
          variants.push({ name: tail[2], addr: tail[1].trim(), score: addressScore(tail[1]) + 8 });
        }
        // 名字紧贴地址开头（无分隔）：从地址串头部剥离 2~4 字姓名
        const lead = /^([\u4e00-\u9fa5·]{2,4}(?:先生|女士|小姐|老师|师傅)?)(.*)$/.exec(addr);
        if (lead && looksLikeName(lead[1]) && addressScore(lead[2]) > 6) {
          variants.push({ name: lead[1], addr: lead[2].trim(), score: addressScore(lead[2]) + 8 });
        }
        variants.forEach((v) => {
          const total = v.score + (name && cleanName(v.name) === name ? 6 : 0);
          if (!best || total > best.total) best = { ...v, total, name: cleanName(v.name) };
        });
      }
      if (best) {
        if (!name && best.name) { name = best.name; hits.push(best.name); }
        if (!address) { address = best.addr; hits.push(best.addr); }
      }
    }

    /* 4. 兜底：仍无姓名时取开头 2~4 字；仍无地址时取剩余清洗文本 */
    if (!name) {
      const m = /^\s*([\u4e00-\u9fa5]{2,4})(?:\s*(?:先生|女士))?\s*/u.exec(rest);
      if (m && looksLikeName(m[1])) { name = cleanName(m[1]); }
    }
    if (!address) {
      address = rest
        .replace(/(?:\+?86[-\s]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}/g, ' ')
        .replace(/0\d{2,3}[-\s]?\d{7,8}/g, ' ');
    }
    // 最后清洗：若地址里仍残留姓名（开头或结尾），剥离一次
    if (address && name) {
      const a = String(address).trim();
      const reHead = new RegExp('^' + name + '[\\s,，]*');
      const reTail = new RegExp('[\\s,，]*' + name + '$');
      if (reHead.test(a) && addressScore(a.replace(reHead, '')) > 6) address = a.replace(reHead, '');
      else if (reTail.test(a) && addressScore(a.replace(reTail, '')) > 6) address = a.replace(reTail, '');
    }
    address = String(address || '')
      .replace(/[\n\r]+/g, ' ')
      .replace(/^(?:[,，。;；:：\-—\s]+)/, '')
      .replace(/[,，;；\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 500);
    if (name) name = String(name).replace(/\s+/g, '').slice(0, 20);
    if (phone) phone = String(phone).replace(/[^\d+\-()]/g, '').slice(0, 24);
    return { name, phone, address, hits };
  }

  // 粘贴地址 → 解析 → 预览 → 填入表单
  function openRecipientPasteForm() {
    const form = findFormByFormName('doc');
    if (!form) return;
    if (!formPartnerId(form)) return toast('请先选择客户', 'error');
    openFormModal({
      title: '一键粘贴地址',
      subtitle: '把微信 / 快递单 / 聊天记录里的收件信息整段粘贴进来，自动识别姓名、电话和地址',
      body: `<div class="form-grid settings-form">
        <div class="field span2"><label>粘贴收件信息 <em>*</em></label>
          <textarea name="raw" rows="5" placeholder="例如：张三 13800138000 浙江省杭州市西湖区文三路 100 号 5 幢 301&#10;也支持：收件人：张三  电话：13800138000  地址：浙江省杭州市…"></textarea>
          <p class="field-hint">支持「姓名 电话 地址」、标签格式、换行分隔，也支持姓名在地址后面或顺序打乱的文本；系统会自动分析正确拆分。</p></div>
        <div class="field span2"><label>识别结果 <span class="field-hint-inline">可直接修改后再填入</span></label>
          <div class="recipient-parse-preview recipient-parse-editable" id="recipientParsePreview">
            <div><span>收件人</span><input name="pName" placeholder="收件人姓名"></div>
            <div><span>电话</span><input name="pPhone" placeholder="手机 / 带区号固话"></div>
            <div><span>地址</span><textarea name="pAddress" rows="2" placeholder="详细地址"></textarea></div>
          </div>
          <p class="field-hint">自动识别仅供参考；拆分有误可直接在上框里改正，再点「填入出库单」。</p></div>
      </div>`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 填入出库单</button>`,
      nested: true,
    });
    const forms = $$('#modalRoot form');
    const pasteForm = forms.length ? forms[forms.length - 1] : null;
    const raw = pasteForm && pasteForm.elements.raw;
    const preview = pasteForm ? $('#recipientParsePreview', pasteForm) : null;
    const setParsed = (r) => {
      const set = (n, v) => { const el = pasteForm && pasteForm.elements[n]; if (el) el.value = v || ''; };
      set('pName', r.name);
      set('pPhone', r.phone);
      set('pAddress', r.address);
      if (preview) preview._parsed = r;
    };
    const paint = () => {
      if (!pasteForm) return;
      setParsed(parseRecipientText(raw ? raw.value : ''));
    };
    if (raw) raw.addEventListener('input', paint);
    paint();
    if (raw) setTimeout(() => raw.focus(), 60);
    pasteForm.onsubmit = async (e) => {
      e.preventDefault();
      const val = (n) => { const el = pasteForm.elements[n]; return el ? el.value.trim() : ''; };
      const parsed = { name: val('pName'), phone: val('pPhone'), address: val('pAddress') };
      if (!parsed.name && !parsed.phone && !parsed.address) return toast('没有识别到收件信息，请检查粘贴内容，或直接在识别结果里填写', 'error');
      applyRecipient(form, parsed);
      closeModal();
      toast('已识别并填入收件信息');
    };
  }

  /* 手动修改：自动带入 / 粘贴识别不准时，逐项编辑当前收件信息 */
  function openRecipientManualForm() {
    const form = findFormByFormName('doc');
    if (!form) return;
    const cur = {
      name: form.elements.recipientName ? form.elements.recipientName.value : '',
      phone: form.elements.recipientPhone ? form.elements.recipientPhone.value : '',
      address: form.elements.recipientAddress ? form.elements.recipientAddress.value : '',
    };
    openFormModal({
      title: '编辑收件信息',
      subtitle: '在这里修改当前收件人、电话和地址',
      body: `<div class="form-grid settings-form">
        <div class="field"><label>收件人姓名 <em>*</em></label><input name="mName" value="${esc(cur.name)}" placeholder="收件人姓名"></div>
        <div class="field"><label>收件人电话 <em>*</em></label><input name="mPhone" value="${esc(cur.phone)}" placeholder="手机或带区号固话"></div>
        <div class="field span2"><label>收件地址 <em>*</em></label>
          <textarea name="mAddress" rows="3" class="recipient-address-input" placeholder="省 / 市 / 区 / 街道门牌 / 楼栋单元">${esc(cur.address)}</textarea>
          <p class="field-hint">地址较长可换行填写或向下拉伸输入框，保存后单据里会完整显示。</p></div>
      </div>`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 保存到单据</button>`,
      nested: true,
    });
    const forms = $$('#modalRoot form');
    const mf = forms.length ? forms[forms.length - 1] : null;
    if (!mf) return;
    mf.onsubmit = (e) => {
      e.preventDefault();
      const info = {
        name: mf.elements.mName.value.trim(),
        phone: mf.elements.mPhone.value.trim(),
        address: mf.elements.mAddress.value.trim(),
      };
      if (!info.name || !info.phone || !info.address) return toast('收件人姓名、电话和地址都要填写', 'error');
      if (!validContactPhone(info.phone)) return toast('收件人联系电话格式不正确，请填写 11 位手机号或带区号的固定电话', 'error');
      applyRecipient(form, info);
      closeModal();
      toast('收件信息已手动更新');
    };
    const addr = mf.elements.mAddress;
    if (addr) setTimeout(() => addr.focus(), 60);
  }

  function openDocForm(kind, doc = null, prefillPartnerId = '') {
    const isP = kind === 'purchase';
    const isOrder = kind === 'order';
    const edit = !!doc;
    const defaultRate = edit ? doc.taxRate : state.data.settings.taxRate || 13;
    const priceMode = edit ? doc.priceMode || 'taxInclusive' : 'taxInclusive';
    const partnerId = edit ? (isP ? doc.supplierId : doc.customerId) : (prefillPartnerId || '');
    const prefillPartner = !edit && prefillPartnerId ? state.data.partners.find((p) => p.id === prefillPartnerId) : null;
    // v1.8.6：新建出库单默认带出该客户最近一次的收件信息（历史优先，其次客户档案）
    const recDefault = !edit && !isP ? defaultRecipient(partnerId, prefillPartner) : null;
    const linesHTML = edit && doc.lines && doc.lines.length
      ? doc.lines.map((line) => docLineHTML(kind, line, defaultRate)).join('')
      : docLineHTML(kind, null, defaultRate);
    const body = `
      <div class="form-grid">
        <div class="field field-partner">
          <label>${isP ? '供应商' : '客户'} <em>*</em></label>
          <div class="partner-picker-row">${partnerPickerHTML(isP ? 'supplier' : 'customer', partnerId, isP)}<button type="button" class="btn sm ghost quick-partner-btn" data-action="quick-add-partner" data-role="${isP ? 'supplier' : 'customer'}">${icon('plus')} 新增</button></div>
        </div>
        <div class="field field-date"><label>单据日期</label><input name="date" type="date" value="${edit ? esc(doc.date) : localISO()}" required></div>
        ${!isP ? `<div class="field"><label>收件人姓名 <em>*</em></label><input name="recipientName" value="${esc(edit ? doc.recipientName || '' : recDefault && recDefault.name || '')}" required></div>
        <div class="field"><label>收件人电话 <em>*</em></label><input name="recipientPhone" value="${esc(edit ? doc.recipientPhone || '' : recDefault && recDefault.phone || '')}" required></div>
        <div class="field span2 recipient-address-field"><label>收件地址 <em>*</em> <span class="recipient-tools">
          <button type="button" class="link-btn" data-action="recipient-paste" title="粘贴一段收件信息，自动识别姓名、电话和地址">${icon('edit')} 一键粘贴地址</button>
          <button type="button" class="link-btn" data-action="recipient-manual" title="修改当前收件人、电话和地址">${icon('edit')} 编辑</button>
        </span></label>
        <div class="recipient-history-wrap"><textarea name="recipientAddress" rows="2" class="recipient-address-input recipient-address-select" readonly data-action="recipient-history" title="点击选择历史地址；如需修改请点「编辑」" placeholder="点击选择或粘贴地址" required>${esc(edit ? doc.recipientAddress || '' : recDefault && recDefault.address || '')}</textarea>
          <div class="recipient-history-menu" hidden></div>
        </div>
        <span class="field-hint">地址默认带出最近一次收件信息；点击地址框可下拉选择该客户的历史地址，选中的地址如需修改请点「编辑」。</span></div>` : ''}
        <div class="field field-select"><label>仓库</label><select name="warehouseId">${warehouseOptions(edit ? doc.warehouseId : 'wh_main')}</select></div>
        ${!isP ? `<div class="field span2"><label>成本来源 · 关联进货单 <span class="field-hint-inline">选填</span></label>
          <select name="linkedPurchaseId">${purchaseOptions(edit ? doc.linkedPurchaseId || '' : '')}</select>
          <span class="field-hint">选定后本单商品成本按该进货单价计算；留空则按各商品最近一次入库价；技术服务类商品成本为 0，毛利月底结算后归集。</span></div>` : ''}
        <div class="field field-select"><label>计价方式</label>
          <select name="priceMode" data-price-mode>
            <option value="taxInclusive" ${priceMode === 'taxInclusive' ? 'selected' : ''}>含税价（价税合计开单）</option>
            <option value="taxExclusive" ${priceMode === 'taxExclusive' ? 'selected' : ''}>不含税价（${isP ? '另计进项税' : '另加销项税'}）</option>
          </select></div>
        <div class="field field-rate"><label>默认税率</label>
          <div class="rate-field"><input name="taxRate" type="number" min="0" step="0.01" value="${defaultRate}" required><span>%</span></div></div>
        ${!isP ? `<div class="field"><label>税负率</label><input value="${state.data.settings.taxBurdenRate || 1}% · 计入成本" disabled></div>` : ''}
      </div>
      <div class="section-label"><span>商品明细</span></div>
      <table class="line-table" id="docLines">
        <thead><tr><th style="width:30px"></th><th style="width:22%">商品</th><th style="width:8%">数量</th><th style="width:11%">单价（<span id="priceModeLabel">${priceMode === 'taxExclusive' ? '不含税' : '含税'}</span>）</th><th style="width:9%">税率</th><th style="width:12%;text-align:right">不含税金额</th><th style="width:9%;text-align:right">税额</th><th style="width:11%;text-align:right">价税合计</th><th style="width:18%">备注</th><th></th></tr></thead>
        <tbody>${linesHTML}</tbody>
      </table>
      <div class="doc-total-bar">
        <span class="subtotal">不含税金额 <b id="docNet">¥0.00</b></span>
        <span class="subtotal">税额 <b id="docTax">¥0.00</b></span>
        <span class="grand">价税合计 <b id="docTotal">¥0.00</b></span>
      </div>
      <div class="doc-profit" id="docProfit"></div>
      <div class="field" style="margin-top:14px"><label>备注</label><textarea name="remark" placeholder="选填，例如合同号、发货要求">${edit ? esc(doc.remark || '') : ''}</textarea></div>`;
    openFormInTab({
      title: isOrder ? (edit ? '修改订货单' : '新建订货单') : edit ? `修改${isP ? '进货单' : '出货单'}` : isP ? '新建进货单' : '新建出货单',
      subtitle: isOrder
        ? '先登记客户订货，保存后可一键生成出库草稿；不扣减库存'
        : edit
          ? '保存后立即重算金额与库存；已收付款或已开票的单据需先处理关联记录'
          : isP
            ? '审核后增加库存；税率可按商品逐行设置，税额统一在发票管理中核算'
            : '审核后扣减库存；可按不含税单价出货，毛利已扣除税赋',
      body,
      formAttrs: `data-form="doc" data-kind="${kind}" data-price-mode="${priceMode}"${edit ? ` data-edit-id="${doc.id}"` : ''}`,
      footer: edit
        ? `<button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn primary">保存修改</button>`
        : isOrder
          ? `<button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn primary">保存订货单</button>`
          : `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn" data-approve="0">保存草稿</button>
        <button type="submit" class="btn primary" data-approve="1">保存并${isP ? '入库' : '出库'}</button>`,
    });
    const form = activeForm();
    form.addEventListener('change', (e) => {
      if (!isP && e.target.name === 'partnerId') {
        const customer = state.data.partners.find((p) => p.id === e.target.value);
        const best = defaultRecipient(e.target.value, customer);
        // 换客户后重新带出该客户最近一次的收件信息（历史优先，其次客户档案）
        applyRecipient(form, best || { name: '', phone: '', address: '' });
      }
      if (e.target.classList.contains('line-item')) {
        const row = e.target.closest('tr');
        // 更换商品后，原 SN 属于另一商品，清空本行 SN 选择
        if (row && row.dataset.snUid) {
          state.snDrafts[row.dataset.snUid] = { enabled: false, list: [] };
          refreshSnButtons(form);
        }
        const base = n(e.target.dataset.price);
        if (row && base) {
          const mode = form.elements.priceMode.value;
          const rate = n(form.elements.taxRate.value) || defaultRate;
          row.querySelector('.line-price').value = round2(mode === 'taxExclusive' ? base / (1 + rate / 100) : base);
        }
        recalcDocTotal(form);
      }
      if (e.target.name === 'priceMode') {
        const label = $('#priceModeLabel', form);
        const prev = form.dataset.priceMode || 'taxInclusive';
        const next = e.target.value;
        const rate = n(form.elements.taxRate.value) || defaultRate;
        if (label) label.textContent = next === 'taxExclusive' ? '不含税' : '含税';
        if (prev !== next) {
          $$('.line-price', form).forEach((input) => {
            const value = n(input.value);
            input.value = value ? round2(next === 'taxExclusive' ? value / (1 + rate / 100) : value * (1 + rate / 100)) : '';
          });
          form.dataset.priceMode = next;
        }
        recalcDocTotal(form);
      }
      if (e.target.name === 'taxRate') {
        const nextRate = n(e.target.value) || 0;
        $$('.line-rate', form).forEach((input) => { input.value = nextRate; });
        recalcDocTotal(form);
      }
    });
    form.addEventListener('input', (e) => {
      if (e.target.matches('.line-qty, .line-price, .line-rate')) recalcDocTotal(form);
    });
    recalcDocTotal(form);
    refreshSnButtons(form);
  }

  // v1.9.1 受限调价：单据已有下游依赖时，仅允许调整单价/税率/金额；
  // 商品、数量、往来单位、库存、SN 与所有下游单据保持不动。
  function openPricingForm(kind, doc) {
    const isP = kind === 'purchase';
    const isOrder = kind === 'order';
    const label = isP ? '进货单' : isOrder ? '订货单' : '出货单';
    const defaultRate = doc.taxRate != null ? doc.taxRate : (state.data.settings.taxRate || 13);
    const priceMode = doc.priceMode || 'taxInclusive';
    // 复用明细行结构，但商品/数量只读、无 SN/删行/加行按钮
    const linesHTML = (doc.lines || []).map((line) => {
      const lineRate = line.taxRate != null ? line.taxRate : defaultRate;
      const entered = round2((Number(line.qty) || 0) * (Number(line.price) || 0));
      const net = priceMode === 'taxExclusive' ? entered : round2(entered / (1 + lineRate / 100));
      const tax = priceMode === 'taxExclusive' ? round2(entered * lineRate / 100) : round2(entered - net);
      const total = priceMode === 'taxExclusive' ? round2(entered + tax) : entered;
      return `<tr data-item-id="${esc(line.itemId)}" data-orig-qty="${line.qty}">
        <td><div class="line-item-row"><select class="line-item" disabled><option value="${esc(line.itemId)}">${esc(line.name || '')} ${esc(line.spec || '')}</option></select></div></td>
        <td><input class="line-qty" type="number" value="${line.qty}" readonly disabled></td>
        <td><input class="line-price" type="number" min="0" step="0.01" value="${line.price}" required></td>
        <td class="rate-cell"><input class="line-rate" type="number" min="0" max="100" step="1" value="${lineRate}">%</td>
        <td class="net-cell">${money(net)}</td>
        <td class="tax-cell">${money(tax)}</td>
        <td class="amount-cell">${money(total)}</td>
        <td><span class="line-remark-static">${esc(line.remark || '')}</span></td>
        <td></td>
      </tr>`;
    }).join('');
    const body = `
      <div class="notice" style="background:rgba(92,124,255,.1);border:1px solid rgba(92,124,255,.3);border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:13px;line-height:1.6">
        ${icon('spark')} <b>受限调价</b>：该单据已关联下游业务，为不影响库存与下游数据，<b>商品、数量不可修改</b>；仅可调整单价与税率，金额将自动重算。已收付款/已开票的核销金额保持原样，差额可在后续结算中处理。
      </div>
      <div class="doc-meta" style="margin-bottom:12px">
        <div><span>单据</span><strong>${esc(doc.no)}</strong></div>
        <div><span>${isP ? '供应商' : '客户'}</span><strong>${esc(doc.supplierName || doc.customerName || '—')}</strong></div>
        <div><span>日期</span><strong>${esc(doc.date)}</strong></div>
      </div>
      <table class="line-table" id="docLines">
        <thead><tr><th style="width:22%">商品</th><th style="width:8%">数量</th><th style="width:11%">单价</th><th style="width:9%">税率</th><th style="width:12%;text-align:right">不含税金额</th><th style="width:9%;text-align:right">税额</th><th style="width:11%;text-align:right">价税合计</th><th style="width:18%">备注</th><th></th></tr></thead>
        <tbody>${linesHTML}</tbody>
      </table>
      <div class="doc-total-bar">
        <span class="subtotal">不含税金额 <b id="docNet">¥0.00</b></span>
        <span class="subtotal">税额 <b id="docTax">¥0.00</b></span>
        <span class="grand">价税合计 <b id="docTotal">¥0.00</b></span>
      </div>
      <div class="field" style="margin-top:14px"><label>备注</label><textarea name="remark" placeholder="选填">${esc(doc.remark || '')}</textarea></div>`;
    openFormInTab({
      title: `调整价格 · ${doc.no}`,
      subtitle: `${label} · 仅改单价与税率，数量/库存/下游单据不变`,
      body,
      formAttrs: `data-form="pricing" data-kind="${kind}" data-edit-id="${esc(doc.id)}" data-price-mode="${priceMode}"`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn primary">保存价格调整</button>`,
    });
    const form = activeForm();
    // 隐藏字段供 recalcDocTotal 使用（只读，不参与编辑）
    form.insertAdjacentHTML('afterbegin', `<input type="hidden" name="taxRate" value="${defaultRate}"><input type="hidden" name="priceMode" value="${priceMode}">`);
    form.addEventListener('input', (e) => {
      if (e.target.matches('.line-price, .line-rate')) recalcDocTotal(form);
    });
    recalcDocTotal(form);
  }

  async function submitPricing(form) {
    const kind = form.dataset.kind;
    const id = form.dataset.editId;
    const lines = $$('#docLines tbody tr', form).map((row) => ({
      itemId: row.dataset.itemId,
      qty: Number(row.dataset.origQty),
      price: n(row.querySelector('.line-price').value),
      taxRate: Number(row.querySelector('.line-rate').value),
      remark: String(row.querySelector('.line-remark-static')?.textContent || '').trim().slice(0, 120),
    }));
    const payload = { lines, taxRate: Number(form.elements.taxRate.value), remark: form.elements.remark.value };
    const base = kind === 'purchase' ? '/api/purchases' : kind === 'order' ? '/api/orders' : '/api/sales';
    const doc = await api(`${base}/${encodeURIComponent(id)}/pricing`, { method: 'PATCH', body: payload });
    await closeFormAndReturn();
    toast(`${kind === 'purchase' ? '进货单' : kind === 'order' ? '订货单' : '出货单'} ${doc.no} 价格已调整`);
    await refreshData();
  }

  function round2(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  function addDocLine(kind, afterRow = null) {
    const form = activeForm();
    if (!form) return;
    const tbody = form.querySelector('#docLines tbody');
    const html = docLineHTML(kind, null, Number(form.elements.taxRate.value) || 13);
    if (afterRow && afterRow.parentElement === tbody) afterRow.insertAdjacentHTML('afterend', html);
    else tbody.insertAdjacentHTML('beforeend', html);
  }

  function updatePriceHint(form, row) {
    const hint = row.querySelector('.price-hint');
    const itemInput = row.querySelector('.line-item');
    const priceInput = row.querySelector('.line-price');
    if (!hint || !itemInput || !priceInput) return;
    const itemId = itemInput.value;
    if (!itemId) {
      hint.textContent = '';
      return;
    }
    const isP = form.dataset.kind === 'purchase';
    const partnerId = formPartnerId(form);
    const docs = isP ? state.data.purchases : [...state.data.sales, ...(state.data.orders || [])];
    const rows = [];
    for (const doc of docs) {
      if (doc.status === 'draft' || doc.status === 'void') continue;
      const pid = isP ? doc.supplierId : doc.customerId;
      if (partnerId && pid !== partnerId) continue;
      for (const line of doc.lines || []) {
        if (line.itemId === itemId) rows.push({ date: doc.date, price: n(line.price) });
      }
    }
    if (!rows.length) {
      hint.textContent = '';
      return;
    }
    rows.sort((a, b) => b.date.localeCompare(a.date));
    const last = rows[0];
    const prices = rows.map((x) => x.price).filter((x) => x > 0);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const current = n(priceInput.value);
    let judge = '';
    let cls = '';
    if (current > 0 && current > last.price + 0.009) { judge = '高于上次'; cls = 'high'; }
    else if (current > 0 && current < last.price - 0.009) { judge = '低于上次'; cls = 'low'; }
    hint.className = `price-hint ${cls}`;
    hint.textContent = `上次 ${money(last.price)}（${last.date}） · 历史 ${money(min)}–${money(max)}${judge ? ` · ${judge}` : ''}`;
  }

  // 服务类商品识别（与后端 isServiceItem 同口径）
  const FRONT_SERVICE_CAT_RE = /服务|技术|咨询|维保|运维|实施|培训|安装|调试|研发|设计/;
  const FRONT_SERVICE_NAME_RE = /技术服务|安装调试|调试安装|服务费|服务|调试|维保|运维|咨询|培训|实施|研发|设计/;
  function isServiceLine(item, name) {
    if (item && FRONT_SERVICE_CAT_RE.test(String(item.category || ''))) return true;
    const nm = String(name || (item && item.name) || '').replace(/[（(][^）)]*[）)]/g, '');
    return FRONT_SERVICE_NAME_RE.test(nm) && !/服务器/.test(nm);
  }
  // 从关联进货单取某商品单价（成本已确认）
  function linkedPurchasePrice(linkedId, itemId) {
    if (!linkedId) return null;
    const p = (state.data.purchases || []).find((x) => x.id === linkedId);
    if (!p) return null;
    const line = (p.lines || []).find((l) => l.itemId === itemId && Number(l.price) > 0);
    return line ? Number(line.price) : null;
  }
  // 最近一次已审核进货单价（模拟后端 recentPurchasePrice）
  function recentPurchasePrice(itemId) {
    let best = null;
    for (const p of (state.data.purchases || [])) {
      if (p.status !== 'approved') continue;
      for (const line of (p.lines || [])) {
        if (line.itemId !== itemId || !(Number(line.price) > 0)) continue;
        const key = `${String(p.date || '')}${String(p.createdAt || '')}`;
        if (!best || key > best.key) best = { key, price: Number(line.price) };
      }
    }
    return best ? best.price : null;
  }

  /** 计算出库单成本信息：关联进货单价→最近进货价→服务类成本0（未算成本）。
   *  返回 { costNet, serviceNet, hasService, allService, matched, source } */
  function frontSaleCost(form, rows) {
    const linkedId = form.elements.linkedPurchaseId ? form.elements.linkedPurchaseId.value : '';
    const costRate = Number(state.data.settings.taxRate) || 13;
    let costNet = 0;
    let serviceNet = 0;
    let goodsCount = 0;
    let serviceCount = 0;
    let linkedCount = 0;
    let recentCount = 0;
    rows.forEach((row) => {
      const q = n(row.querySelector('.line-qty') && row.querySelector('.line-qty').value);
      const itemId = row.querySelector('.line-item') ? row.querySelector('.line-item').value : '';
      const item = state.data.items.find((i) => i.id === itemId);
      const isService = isServiceLine(item, item ? item.name : '');
      const lineNet = n(row.querySelector('.net-cell') && row.querySelector('.net-cell').textContent.replace(/[^\d.-]/g, ''));
      // v2.4.1：关联进货单里已有进价时，服务类也按该进价结算成本，不再等月底结算
      const linkedUnit = linkedPurchasePrice(linkedId, itemId);
      if (isService && linkedUnit == null) {
        serviceNet += lineNet;
        serviceCount += 1;
        return;
      }
      goodsCount += 1;
      let unitCost = linkedUnit;
      if (unitCost != null) linkedCount += 1;
      else {
        unitCost = recentPurchasePrice(itemId);
        if (unitCost != null) recentCount += 1;
      }
      if (unitCost == null) unitCost = 0;
      costNet += q * unitCost / (1 + costRate / 100);
    });
    costNet = round2(costNet);
    let source = 'none';
    if (linkedCount) source = 'linked';
    else if (recentCount) source = 'recent';
    else if (goodsCount && !serviceCount) source = 'none';
    else if (!goodsCount && serviceCount) source = 'service';
    return { costNet, serviceNet, hasService: serviceCount > 0, allService: !goodsCount && serviceCount > 0, matched: linkedCount + recentCount, source, goodsCount, serviceCount };
  }

  function recalcDocTotal(form) {
    if (!form) return;
    const kind = form.dataset.kind;
    const isP = kind === 'purchase';
    const mode = form.elements.priceMode ? form.elements.priceMode.value : 'taxInclusive';
    const rate = Number(form.elements.taxRate ? form.elements.taxRate.value : state.data.settings.taxRate) || 0;
    const costRate = Number(state.data.settings.taxRate) || 13;
    const burdenRate = Number(state.data.settings.taxBurdenRate) || 1;
    let net = 0;
    let tax = 0;
    let total = 0;
    const rows = $$('#docLines tbody tr', form);
    rows.forEach((row) => {
      const q = n(row.querySelector('.line-qty') && row.querySelector('.line-qty').value);
      const p = n(row.querySelector('.line-price') && row.querySelector('.line-price').value);
      const itemId = row.querySelector('.line-item') ? row.querySelector('.line-item').value : '';
      const rowRate = Number(row.querySelector('.line-rate')?.value);
      const fallbackRate = Number(row.querySelector('.line-item')?.dataset.taxRate);
      const lineRate = Number.isFinite(rowRate) ? rowRate : Number.isFinite(fallbackRate) ? fallbackRate : rate;
      const entered = round2(q * p);
      let lineNet;
      let lineTax;
      let lineTotal;
      if (mode === 'taxExclusive') {
        lineNet = entered;
        lineTax = round2(lineNet * lineRate / 100);
        lineTotal = round2(lineNet + lineTax);
      } else {
        lineTotal = entered;
        lineNet = round2(lineTotal / (1 + lineRate / 100));
        lineTax = round2(lineTotal - lineNet);
      }
      net += lineNet;
      tax += lineTax;
      total += lineTotal;
      const netCell = row.querySelector('.net-cell');
      const taxCell = row.querySelector('.tax-cell');
      const amountCell = row.querySelector('.amount-cell');
      if (netCell) netCell.textContent = money(lineNet);
      if (taxCell) taxCell.textContent = money(lineTax);
      if (amountCell) amountCell.textContent = money(lineTotal);
      updatePriceHint(form, row);
    });
    net = round2(net);
    tax = round2(tax);
    total = round2(total);
    const info = isP ? null : frontSaleCost(form, rows);
    const costNet = isP ? 0 : info.costNet;
    const burden = round2(costNet * burdenRate / 100);
    const cost = round2(costNet + burden);
    const gross = round2(net - cost);
    const margin = net ? round2((gross / net) * 100) : 0;
    const taxProfit = isP ? tax : round2(costNet * costRate / 100);
    const srcText = { linked: '关联进货单(成本已确认)', recent: '近期入库价', service: '技术服务(待结算)', none: '未匹配到成本', mixed: '多种来源' }[info && info.source] || '—';

    const netEl = $('#docNet', form);
    const taxEl = $('#docTax', form);
    const totalEl = $('#docTotal', form);
    if (netEl) netEl.textContent = money(net);
    if (taxEl) taxEl.textContent = money(tax);
    if (totalEl) totalEl.textContent = money(total);

    const profitEl = $('#docProfit', form);
    if (profitEl) {
      if (isP) {
        profitEl.hidden = true;
        profitEl.innerHTML = '';
      } else {
        profitEl.hidden = false;
        const svcNote = info.hasService
          ? `<div class="cost-note">技术服务类商品成本为 0，未算成本毛利 ${money(info.serviceNet)}（月底服务费结算后归集）。</div>` : '';
        const noCostNote = (!info.allService && info.goodsCount && info.matched < info.goodsCount)
          ? `<div class="cost-note">有 ${info.goodsCount - info.matched} 项商品未匹配到进货成本，毛利可能偏高。</div>` : '';
        profitEl.innerHTML = `
          <div><span>成本来源</span><b>${esc(srcText)}</b></div>
          <div><span>不含税成本</span><b>${money(costNet)}</b></div>
          <div><span>税赋（${burdenRate}%）</span><b>${money(burden)}</b></div>
          <div><span>毛利</span><b class="${gross >= 0 ? 'pos' : 'neg'}">${money(gross)}</b></div>
          <div><span>毛利率</span><b class="${gross >= 0 ? 'pos' : 'neg'}">${margin.toFixed(1)}%</b></div>
          <div><span>销项税额</span><b>${money(tax)}</b></div>
          <div><span>进项税收益</span><b class="pos">${money(taxProfit)}</b></div>${svcNote}${noCostNote}`;
      }
    }
  }

  function fundAccountOptionsHTML(selectedId) {
    const list = masterFundAccounts();
    const def = list.find((a) => a.isDefault) || list[0];
    const picked = selectedId != null ? selectedId : (def && def.id);
    return `<select name="accountId">
      <option value="">暂不指定</option>
      ${list.map((a) => `<option value="${esc(a.id)}" ${picked && a.id === picked ? 'selected' : ''}>[${esc(a.type || '银行')}] ${esc(a.label || a.name)}</option>`).join('')}
    </select>`;
  }

  function prepaidPaymentsFor(pid) {
    return (state.data.payments || [])
      .filter((p) => p.partnerId === pid && n(p.unallocated) > 0.009)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.no).localeCompare(String(b.no)));
  }

  // v2.3.9: 供应商结算时若已有可用预付单，弹窗提示可抵扣；同一表单对同一单位只提示一次。
  async function maybePromptPrepaidPayments(form) {
    if (!form || form.dataset.kind !== 'payment') return;
    const pid = formPartnerId(form);
    if (!pid || form.dataset.prepayPrompted === pid) return;
    const docs = prepaidPaymentsFor(pid);
    const total = sum(docs, (d) => n(d.unallocated));
    if (total <= 0.009) return;
    form.dataset.prepayPrompted = pid;
    const partner = (state.data.partners || []).find((x) => x.id === pid);
    const shown = docs.slice(0, 3).map((d) => `${d.no}（${money(d.unallocated)}）`).join('、');
    const more = docs.length > 3 ? ` 等 ${docs.length} 张预付单` : '';
    await confirmDialog({
      title: '发现可用预付单',
      message: `${partner ? partner.name : '该供应商'} 已有预付余额 ${money(total)}（${shown}${more}）。可在本次付款中优先抵扣，是否继续新建付款？`,
      confirmText: '继续付款',
    });
  }

  function openReceiptForm(kind, options = {}) {
    const isR = kind === 'receipt';
    const editDoc = options.editDoc || null;
    const edit = !!editDoc;
    const body = `
      <div class="form-grid">
        <div class="field"><label>${isR ? '客户' : '供应商'} <em>*</em></label>
          ${partnerPickerHTML(isR ? 'customer' : 'supplier', options.partnerId || '', false, true)}</div>
        <div class="field"><label>${isR ? '收款' : '付款'}日期</label><input name="date" type="date" value="${options.date || localISO()}" required></div>
        <div class="field"><label>${isR ? '收款' : '付款'}金额 <em>*</em></label>
          <input name="amount" type="number" min="0.01" step="0.01" value="${options.amount != null ? n(options.amount).toFixed(2) : ''}" placeholder="0.00" required></div>
        <div class="field"><label>结算方式</label>
          <select name="method">${PAY_METHODS.map((m) => `<option ${edit && editDoc.method === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
        <div class="field span2"><label>结算账户</label>
          ${fundAccountOptionsHTML(edit ? editDoc.accountId : undefined)}
          <div class="field-hint">账户来自「系统设置 → 资金账户」，在此维护银行、支付宝、微信等收款信息。</div></div>
        ${isR
          ? `<div class="field span2"><label>对应出库单 <span class="muted tiny">可多选，仅限同一客户；不选则按日期自动核销</span></label>
          <div id="receiptBills" class="bill-picker"></div></div>`
          : `<div class="field span2"><label>对应进货单 <span class="muted tiny">可多选，仅限同一供应商；不选则按日期自动核销；点「明细」查看单据内容</span></label>
          <div id="paymentBills" class="bill-picker"></div></div>`}
        <div class="field span2"><div class="notice" id="formHint">${icon('spark')}<span>选择${isR ? '客户' : '供应商'}后，将显示当前未结${isR ? '应收' : '应付'}金额。</span></div></div>
        <div class="field span2"><label>备注</label><textarea name="remark" placeholder="选填">${options.remark ? esc(options.remark) : ''}</textarea></div>
      </div>`;
    openFormInTab({
      title: edit ? `修改${isR ? '收款单' : '付款单'} · ${editDoc.no}` : (options.sourceNo ? `${isR ? '登记收款' : '登记付款'} · ${options.sourceNo}` : (isR ? '登记收款' : '登记付款')),
      subtitle: edit
        ? `${editDoc.partnerName} · 修改后同步冲回并重算上下游核销金额`
        : (options.sourceNo
          ? `已带入${isR ? '客户' : '供应商'}、未结金额与对应单据 ${options.sourceNo}，核对后确认${isR ? '收款' : '付款'}`
          : (isR ? '可选择对应出库单核销，也可由系统按日期自动核销' : '按单据日期自动核销应付账款，多余金额记预付')),
      body,
      formAttrs: `data-form="${kind}" data-kind="${kind}"${edit ? ` data-edit-id="${editDoc.id}"` : ''}`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} ${edit ? '保存修改' : `确认${isR ? '收款' : '付款'}`}</button>`,
    });
    const form = activeForm();
    const preIds = edit && Array.isArray(editDoc.allocations) && editDoc.allocations.length
      ? editDoc.allocations.map((a) => a.billId)
      : (options.billIds && options.billIds.length
        ? options.billIds
        : (options.billId ? [options.billId] : []));
    if (isR) renderReceiptBills(form, preIds);
    else renderPaymentBills(form, preIds);
    updateFormHint(form);
    if (!isR) maybePromptPrepaidPayments(form);
  }

  function renderReceiptBills(form, selectedIds = []) {
    const wrap = $('#receiptBills', form);
    if (!wrap) return;
    const pid = formPartnerId(form);
    const current = selectedIds.length ? selectedIds : $$('input[name="receiptBill"]:checked', form).map((x) => x.value);
    if (!pid) {
      wrap.innerHTML = '<div class="bill-empty">先选择客户，再选择该客户的未结出库单</div>';
      return;
    }
    const partnerNames = (state.data.partners || []).filter((p) => p.id === pid).map((p) => p.name);
    const bills = state.data.sales
      .filter((s) => s.status === 'approved' && (s.customerId === pid || partnerNames.includes(s.customerName)) && n(s.outstanding) > 0.009)
      .sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
    if (!bills.length) {
      wrap.innerHTML = '<div class="bill-empty">该客户暂无可核销的未结出库单</div>';
      return;
    }
    wrap.innerHTML = bills.map((b) => `
      <label class="bill-option">
        <input type="checkbox" name="receiptBill" value="${esc(b.id)}" ${current.includes(b.id) ? 'checked' : ''}>
        <span><strong>${esc(b.no)}</strong><em>${esc(b.date)} · 未结 ${money(b.outstanding)}</em></span>
      </label>`).join('');
    syncReceiptSelection(form);
  }

  function syncReceiptSelection(form) {
    if (!form) return;
    const selected = $$('input[name="receiptBill"]:checked', form);
    if (!selected.length) return;
    const total = selected.reduce((s, x) => {
      const bill = state.data.sales.find((b) => b.id === x.value);
      return s + (bill ? n(bill.outstanding) : 0);
    }, 0);
    const amount = form.elements.amount;
    if (amount) amount.value = total.toFixed(2);
    const hint = $('#formHint', form);
    if (hint) hint.innerHTML = `${icon('spark')}<span>已选择 <b>${selected.length}</b> 张出库单，合计未结 <b>${money(total)}</b>；收款金额可按实际到账修改。</span>`;
  }

  function renderPaymentBills(form, selectedIds = []) {
    const wrap = $('#paymentBills', form);
    if (!wrap) return;
    const pid = formPartnerId(form);
    const current = selectedIds.length ? selectedIds : $$('input[name="paymentBill"]:checked', form).map((x) => x.value);
    if (!pid) {
      wrap.innerHTML = '<div class="bill-empty">先选择供应商，再选择该供应商的未结进货单</div>';
      return;
    }
    const partnerNames = (state.data.partners || []).filter((p) => p.id === pid).map((p) => p.name);
    const bills = state.data.purchases
      .filter((p) => p.status === 'approved' && (p.supplierId === pid || partnerNames.includes(p.supplierName)) && n(p.outstanding) > 0.009)
      .sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
    if (!bills.length) {
      wrap.innerHTML = '<div class="bill-empty">该供应商暂无可核销的未结进货单</div>';
      return;
    }
    wrap.innerHTML = bills.map((b) => `
      <label class="bill-option">
        <input type="checkbox" name="paymentBill" value="${esc(b.id)}" ${current.includes(b.id) ? 'checked' : ''}>
        <span><strong>${esc(b.no)}</strong><em>${esc(b.date)} · 未结 ${money(b.outstanding)}</em></span>
        <button type="button" class="btn sm subtle bill-detail" data-action="bill-detail" data-kind="purchase" data-id="${b.id}">明细</button>
      </label>`).join('');
    syncPaymentSelection(form);
  }

  function syncPaymentSelection(form) {
    if (!form) return;
    const selected = $$('input[name="paymentBill"]:checked', form);
    if (!selected.length) return;
    const total = selected.reduce((s, x) => {
      const bill = state.data.purchases.find((b) => b.id === x.value);
      return s + (bill ? n(bill.outstanding) : 0);
    }, 0);
    const amount = form.elements.amount;
    if (amount) amount.value = total.toFixed(2);
    const hint = $('#formHint', form);
    if (hint) hint.innerHTML = `${icon('spark')}<span>已选择 <b>${selected.length}</b> 张进货单，合计未结 <b>${money(total)}</b>；付款金额可按实际支付修改。</span>`;
  }

  function updateFormHint(form) {
    if (!form) return;
    const hint = $('#formHint', form);
    if (!hint) return;
    const kind = form.dataset.kind;
    const pid = form.elements.partnerId ? form.elements.partnerId.value : '';
    const isR = kind === 'receipt';

    if (kind === 'invoice') {
      const type = form.elements.type ? form.elements.type.value : 'sales';
      syncInvoiceOrders(form);
      if (!pid) {
        hint.innerHTML = `${icon('spark')}<span>选择${type === 'sales' ? '客户' : '供应商'}后，将显示可开票金额；不勾单据、直接填金额可只登记发票。</span>`;
        return;
      }
      const docs = type === 'sales' ? state.data.sales : state.data.purchases;
      const key = type === 'sales' ? 'customerId' : 'supplierId';
      const open = sum(
        docs.filter((d) => d.status === 'approved' && d[key] === pid),
        (d) => Math.max(0, n(d.total) - n(d.invoicedAmount))
      );
      const picked = $$('input[name="invoiceBill"]:checked', form).map((x) => String(x.value).split(':').pop());
      const pickedOpen = picked.length
        ? sum(docs.filter((d) => picked.includes(String(d.id))), (d) => Math.max(0, n(d.total) - n(d.invoicedAmount)))
        : 0;
      hint.innerHTML = picked.length
        ? `${icon('spark')}<span>已选 <b>${picked.length}</b> 张单据，待开票合计 <b>${money(pickedOpen)}</b>（该单位总可开 ${money(open)}）；金额将按单据顺序分摊核销。</span>`
        : `${icon('spark')}<span>该单位当前可开票金额 <b>${money(open)}</b>；勾选单据可合并开票，不勾则直接填写金额仅登记税额与税负。</span>`;
      return;
    }

    const ptype = isR ? 'customer' : 'supplier';
    if (!pid) {
      if (isR) renderReceiptBills(form);
      else renderPaymentBills(form);
      hint.innerHTML = `${icon('spark')}<span>选择${ptype === 'customer' ? '客户' : '供应商'}后，将显示当前未结${isR ? '应收' : '应付'}金额。</span>`;
      return;
    }
    if (isR) {
      renderReceiptBills(form);
      const picked = $$('input[name="receiptBill"]:checked', form);
      if (picked.length) return;
    } else {
      renderPaymentBills(form);
      const picked = $$('input[name="paymentBill"]:checked', form);
      if (picked.length) return;
    }
    const docs = isR ? state.data.sales : state.data.purchases;
    const key = isR ? 'customerId' : 'supplierId';
    const bills = docs.filter((d) => d.status === 'approved' && d[key] === pid && n(d.outstanding) > 0.009);
    const open = sum(bills, (d) => d.outstanding);
    hint.innerHTML = `${icon('spark')}<span>该单位未结${isR ? '应收' : '应付'} <b>${money(open)}</b>，共 ${bills.length} 张单据。将按单据日期自动核销。</span>`;
  }

  function invoiceOrderOptions(type, partnerId, selected = '', includeNone = true) {
    const isSales = type === 'sales';
    const key = isSales ? 'customerId' : 'supplierId';
    const open = (d) => n(d.total) - n(d.invoicedAmount) > 0.009;
    const keep = (d) => String(selected || '') && (String(selected) === d.id || String(selected).endsWith(':' + d.id));
    const rows = [];
    if (isSales) {
      (state.data.sales || [])
        .filter((d) => d[key] === partnerId && d.status === 'approved' && d.invoiceable !== false && (open(d) || keep(d)))
        .sort((a, b) => b.date.localeCompare(a.date))
        .forEach((d) => rows.push({ value: `sale:${d.id}`, label: `出库单 ${d.no} · ${d.date} · 待开 ${money(n(d.total) - n(d.invoicedAmount))}` }));
    } else {
      (state.data.purchases || [])
        .filter((d) => d[key] === partnerId && d.status === 'approved' && d.invoiceable !== false && (open(d) || keep(d)))
        .sort((a, b) => b.date.localeCompare(a.date))
        .forEach((d) => rows.push({ value: `purchase:${d.id}`, label: `进货单 ${d.no} · ${d.date} · 待开 ${money(n(d.total) - n(d.invoicedAmount))}` }));
    }
    const sel = String(selected || '');
    return `${includeNone ? '<option value="">不关联单据</option>' : '<option value="">请选择单据</option>'}${rows
      .map((r) => `<option value="${esc(r.value)}" ${r.value === sel || r.value.split(':')[1] === sel ? 'selected' : ''}>${esc(r.label)}</option>`)
      .join('')}`;
  }

  // v2.0-prep：开票「关联单据」多选列表——同一往来单位的多张出库单/进货单可一并关联到一张发票。
  // 选中项按单据 id 收集为 billIds 数组，后端 createInvoice 已支持 allocations 分摊核销。
  function invoiceBillRows(type, partnerId, selectedIds = []) {
    const isSales = type === 'sales';
    const key = isSales ? 'customerId' : 'supplierId';
    const picked = new Set((selectedIds || []).map((x) => String(x).split(':').pop()));
    const docs = isSales ? state.data.sales : state.data.purchases;
    return (docs || [])
      .filter((d) => d[key] === partnerId && d.status === 'approved' && d.invoiceable !== false &&
        (n(d.total) - n(d.invoicedAmount) > 0.009 || picked.has(String(d.id))))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.no).localeCompare(String(b.no)));
  }

  function invoiceBillPickerHTML(type, partnerId, selectedIds = []) {
    const rows = invoiceBillRows(type, partnerId, selectedIds);
    if (!rows.length) return '<div class="bill-empty">该往来单位暂无可开票的已审核单据</div>';
    const picked = new Set((selectedIds || []).map((x) => String(x).split(':').pop()));
    const prefix = type === 'sales' ? 'sale' : 'purchase';
    return rows.map((d) => `
      <label class="bill-option">
        <input type="checkbox" name="invoiceBill" value="${prefix}:${esc(d.id)}" ${picked.has(String(d.id)) ? 'checked' : ''}>
        <span><strong>${esc(d.no)}</strong><em>${esc(d.date)} · 待开 ${money(n(d.total) - n(d.invoicedAmount))}</em></span>
      </label>`).join('');
  }

  /* ------------------------------------------------------------
     发票批量识别录入
     ------------------------------------------------------------ */
  function pickInvoiceFiles() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf,.pdf';
    input.multiple = true;
    input.style.display = 'none';
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (files.length) recognizeInvoiceFiles(files);
    };
    document.body.appendChild(input);
    input.click();
    setTimeout(() => input.remove(), 0);
  }

  function readFileBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, data: String(reader.result || '') });
      reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
      reader.readAsDataURL(file);
    });
  }

  async function recognizeInvoiceFiles(files) {
    const big = files.find((f) => f.size > 8 * 1024 * 1024);
    if (big) return toast(`${big.name} 超过 8MB，请拆分后再试`, 'error');
    const total = files.reduce((s, f) => s + f.size, 0);
    if (total > 24 * 1024 * 1024) return toast('单次上传总大小请控制在 24MB 以内，可分批识别', 'error');
    if (files.length > 50) return toast('单次最多识别 50 张，请分批上传', 'error');
    openContentModal({
      title: '正在识别发票',
      subtitle: `共 ${files.length} 张 PDF`,
      body: `<div class="ocr-loading"><div class="ocr-spinner"></div><p>正在解析票面并匹配往来单位，请稍候…</p></div>`,
      footer: '',
      size: 'sm',
    });
    try {
      const payload = await Promise.all(files.map(readFileBase64));
      const res = await api('/api/invoices/recognize', { method: 'POST', body: { files: payload } });
      const results = (res.results || []).map((r) => ({
        ...r,
        partnerId: r.match ? r.match.id : '',
        fields: r.fields || {},
      }));
      if (!results.length) throw new Error('没有可识别的发票');
      state.ocrRows = results;
      renderOcrReview();
    } catch (err) {
      closeModal();
      toast(err.message || '识别失败', 'error');
    }
  }

  function ocrPartnerOptions(row) {
    const role = row.type === 'sales' ? 'customer' : 'supplier';
    const list = state.data.partners
      .filter((p) => (Array.isArray(p.roles) && p.roles.length ? p.roles : [p.type]).includes(role))
      .sort((a, b) => a.code.localeCompare(b.code));
    const name = ocrPartnerName(row);
    const head = `<option value="__new__" ${row.partnerId ? '' : 'selected'}>新建「${esc(name || '票面对手')}」</option>`;
    return head + list
      .map((p) => `<option value="${p.id}" ${p.id === row.partnerId ? 'selected' : ''}>${esc(p.name)}</option>`)
      .join('');
  }

  function ocrPartnerName(row) {
    const f = row.fields || {};
    const name = row.type === 'sales' ? (f.buyerName || row.partnerName) : (f.sellerName || row.partnerName);
    return String(name || '').trim();
  }

  function ocrPartnerTax(row) {
    const f = row.fields || {};
    return row.type === 'sales' ? (f.buyerTaxNo || '') : (f.sellerTaxNo || '');
  }

  function ocrRowHTML(row, idx) {
    if (!row.ok) {
      return `<tr data-ocr-row data-idx="${idx}">
        <td><span class="strong">${esc(row.file)}</span><span class="sub" style="color:var(--red)">${esc(row.error || '识别失败')}</span></td>
        <td colspan="6" class="sub">请手动录入该张发票</td>
        <td class="right"><button class="btn sm ghost" data-action="ocr-remove" data-idx="${idx}">移除</button></td>
      </tr>`;
    }
    const f = row.fields || {};
    const name = ocrPartnerName(row);
    const hint = row.match && row.match.id === row.partnerId
      ? `<span class="sub">${esc(row.match.method)} ${row.match.score}%</span>`
      : (row.duplicate ? '' : '<span class="sub">未匹配，可新建或选择</span>');
    return `<tr data-ocr-row data-idx="${idx}">
      <td><span class="strong">${esc(row.file).slice(0, 28)}</span>
        ${row.duplicate ? `<span class="ocr-badge warn">已登记 ${esc(row.duplicate)}</span>` : ''}
        ${f.kind ? `<span class="sub">${esc(f.kind)}</span>` : ''}</td>
      <td><input class="ocr-input mono" data-ocr-no value="${esc(f.invoiceNo || '')}" placeholder="发票号码"></td>
      <td><input class="ocr-input" data-ocr-date type="date" value="${esc(f.date || localISO())}"></td>
      <td><select class="ocr-input" data-ocr-type>
        <option value="sales" ${row.type === 'sales' ? 'selected' : ''}>销项</option>
        <option value="purchase" ${row.type === 'purchase' ? 'selected' : ''}>进项</option>
      </select></td>
      <td><select class="ocr-input" data-ocr-partner>${ocrPartnerOptions(row)}</select>${hint}</td>
      <td class="right"><input class="ocr-input num" data-ocr-total type="number" step="0.01" value="${n(f.total).toFixed(2)}"></td>
      <td class="right"><input class="ocr-input num" data-ocr-tax type="number" step="0.01" value="${n(f.taxAmount).toFixed(2)}"></td>
      <td class="right"><button class="btn sm ghost" data-action="ocr-remove" data-idx="${idx}">移除</button></td>
    </tr>`;
  }

  function renderOcrReview() {
    const rows = state.ocrRows || [];
    const valid = rows.filter((r) => r.ok);
    const matched = valid.filter((r) => r.partnerId).length;
    const dup = valid.filter((r) => r.duplicate).length;
    const body = `
      <div class="notice">${icon('spark')}<span>已识别 <b>${valid.length}</b> 张（共 ${rows.length} 个文件），自动匹配往来单位 <b>${matched}</b> 张${dup ? `，其中 <b>${dup}</b> 张票号已在系统登记` : ''}。核对后可一次登记，发票号码、日期、金额、税额会自动带入。</span></div>
      <div class="table-wrap" style="margin-top:12px">
        <table class="data ocr-table">
          <thead><tr><th>文件 / 类型</th><th>发票号码</th><th>开票日期</th><th>收/付</th><th>往来单位</th><th class="right">价税合计</th><th class="right">税额</th><th></th></tr></thead>
          <tbody>${rows.map((r, i) => ocrRowHTML(r, i)).join('') || emptyTable(8, '没有待导入的发票')}</tbody>
        </table>
      </div>
      <p class="field-hint" style="margin-top:10px">识别结果如与票面不符，可直接在上表中修改；选“新建”会在往来单位里自动建档并补齐税号。</p>`;
    openContentModal({
      title: '批量识别结果',
      subtitle: `待登记 ${valid.length} 张发票`,
      body,
      footer: `<button class="btn" data-action="close-modal">取消</button>
        <button class="btn primary" data-action="ocr-import" ${valid.length ? '' : 'disabled'}>${icon('check')} 确认导入 ${valid.length} 张</button>`,
      size: 'xl',
    });
    bindOcrRows();
  }

  function bindOcrRows() {
    $$('[data-ocr-row]').forEach((tr) => {
      const idx = Number(tr.dataset.idx);
      const row = (state.ocrRows || [])[idx];
      if (!row) return;
      const typeSel = tr.querySelector('[data-ocr-type]');
      if (typeSel) {
        typeSel.onchange = () => {
          row.type = typeSel.value === 'sales' ? 'sales' : 'purchase';
          row.partnerId = '';
          renderOcrReview();
        };
      }
      const partnerSel = tr.querySelector('[data-ocr-partner]');
      if (partnerSel) {
        partnerSel.onchange = () => {
          row.partnerId = partnerSel.value === '__new__' ? '' : partnerSel.value;
        };
      }
      const bindInput = (sel, field) => {
        const el = tr.querySelector(sel);
        if (!el) return;
        el.oninput = () => {
          row[field] = el.value;
          row.fields = row.fields || {};
          if (field === 'invoiceNo') row.fields.invoiceNo = el.value;
          if (field === 'date') row.fields.date = el.value;
          if (field === 'total') row.fields.total = Number(el.value) || 0;
          if (field === 'taxAmount') row.fields.taxAmount = Number(el.value) || 0;
        };
      };
      bindInput('[data-ocr-no]', 'invoiceNo');
      bindInput('[data-ocr-date]', 'date');
      bindInput('[data-ocr-total]', 'total');
      bindInput('[data-ocr-tax]', 'taxAmount');
    });
  }

  function removeOcrRow(idx) {
    state.ocrRows = (state.ocrRows || []).filter((_, i) => i !== idx);
    if (!state.ocrRows.length) return closeModal();
    renderOcrReview();
  }

  async function importOcrInvoices() {
    const rows = (state.ocrRows || []).filter((r) => r.ok);
    if (!rows.length) return toast('没有可导入的发票', 'error');
    const items = [];
    for (const row of rows) {
      const amount = round2(Number(row.fields && row.fields.total) || 0);
      const taxAmount = round2(Number(row.fields && row.fields.taxAmount) || 0);
      const invoiceNo = String((row.fields && row.fields.invoiceNo) || '').trim();
      if (!(amount > 0)) return toast(`${invoiceNo || row.file} 的价税合计无效`, 'error');
      if (taxAmount < 0 || taxAmount >= amount) return toast(`${invoiceNo || row.file} 的税额应小于价税合计`, 'error');
      const name = ocrPartnerName(row);
      if (!row.partnerId && !name) return toast(`${invoiceNo || row.file} 缺少往来单位`, 'error');
      items.push({
        type: row.type,
        partnerId: row.partnerId || '',
        partnerName: name,
        partnerTaxNo: ocrPartnerTax(row),
        date: (row.fields && row.fields.date) || localISO(),
        invoiceNo,
        amount,
        taxAmount,
        remark: row.fields && row.fields.kind ? `识别导入 · ${row.fields.kind}` : '批量识别导入',
      });
    }
    const btn = $('[data-action="ocr-import"]');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/invoices/import', { method: 'POST', body: { items } });
      const created = res.created || [];
      const failed = res.failed || [];
      closeModal();
      state.ocrRows = [];
      await refreshData();
      if (created.length && !failed.length) toast(`已导入 ${created.length} 张发票`);
      else if (created.length) toast(`导入 ${created.length} 张，失败 ${failed.length} 张：${failed[0].error}`, 'error');
      else toast(`导入失败：${failed.length ? failed[0].error : '未知错误'}`, 'error');
    } catch (err) {
      if (btn) btn.disabled = false;
      toast(err.message || '导入失败', 'error');
    }
  }

  function openInvoiceForm(type = 'sales', partnerId = '', bill = null, invoice = null) {
    const edit = !!invoice;
    const taxMode = invoice && invoice.taxMode === 'amount' ? 'amount' : 'rate';
    const body = `
      <div class="form-grid">
        <div class="field"><label>发票类型</label>
          <select name="type" data-invoice-type ${edit ? 'disabled' : ''}>
            <option value="sales" ${type === 'sales' ? 'selected' : ''}>销项发票（开给客户）</option>
            <option value="purchase" ${type === 'purchase' ? 'selected' : ''}>进项发票（供应商开来）</option>
          </select></div>
        <div class="field"><label>开票日期</label><input name="date" type="date" value="${invoice ? esc(invoice.date) : localISO()}" required></div>
        <div class="field"><label>发票号码</label><input name="invoiceNo" placeholder="留空则自动生成" value="${invoice ? esc(invoice.invoiceNo || '') : ''}"><p class="field-hint">不填将自动生成发票号；如已有机打票号可在此手动录入。</p></div>
        <div class="field span2"><label>往来单位 <em>*</em></label>
          ${partnerPickerHTML(type === 'sales' ? 'customer' : 'supplier', partnerId, false, true)}</div>
        <select name="linkMode" data-invoice-link style="display:none"><option value="auto" selected>auto</option></select>
        <div class="field span2" data-order-field><label>关联单据 <span class="muted tiny">可多选，同一往来单位的多张单据合并开一张票</span></label>
          <div class="bill-picker invoice-bill-picker" data-invoice-bills>${bill ? invoiceBillPickerHTML(type, partnerId, [bill.id]) : (invoice ? invoiceBillPickerHTML(type, partnerId, (invoice.billIds || []).concat(invoice.orderId ? [invoice.orderId] : [])) : invoiceBillPickerHTML(type, partnerId, []))}</div>
          <p class="field-hint">勾选一张或多张单据；不选则按下方金额只登记发票。开票金额默认取所选单据待开票合计，可修改但不能超过合计。</p></div>
        <div class="field"><label>开票金额</label>
          <input name="amount" type="number" min="0.01" step="0.01" value="${invoice ? n(invoice.amount).toFixed(2) : (bill ? n(bill.invoiceOpenAmount).toFixed(2) : '')}" placeholder="留空表示全额开具"></div>
        <div class="field"><label>计税方式</label>
          <select name="taxMode" data-invoice-tax>
            <option value="rate" ${taxMode === 'rate' ? 'selected' : ''}>按税率计算</option>
            <option value="amount" ${taxMode === 'amount' ? 'selected' : ''}>直接输入税额</option>
          </select></div>
        <div class="field" data-tax-rate-field style="${taxMode === 'rate' ? '' : 'display:none'}"><label>税率 %</label>
          <input name="taxRate" type="number" min="0" max="100" step="0.01" value="${invoice ? n(invoice.taxRate) : (state.data.settings.taxRate || 13)}"></div>
        <div class="field" data-tax-amount-field style="${taxMode === 'amount' ? '' : 'display:none'}"><label>发票税额</label>
          <input name="taxAmount" type="number" min="0" step="0.01" value="${invoice ? n(invoice.taxAmount) : ''}" placeholder="直接输入税额"></div>
        <div class="field span2"><div class="notice" id="formHint">${icon('spark')}<span>${edit ? '修改后将重新计算税额与关联单据额度。' : '不关联单据时填写金额即可，系统只记录发票税额与税负，不占用单据开票额度。'}</span></div></div>
        <div class="field span2"><label>备注</label><textarea name="remark" placeholder="选填">${invoice ? esc(invoice.remark || '') : (bill ? esc(`对应单据 ${bill.no}`) : '')}</textarea></div>
      </div>`;
    openFormInTab({
      title: edit ? '修改发票' : '开具发票',
      subtitle: edit ? `${invoice.no} · 修改后同步税额与关联额度` : (bill ? `已带入单据 ${bill.no} 的客户与未开票金额 ${money(bill.invoiceOpenAmount)}，核对后确认开票` : '可关联单据，也可不关联，只登记税额与税负'),
      body,
      formAttrs: `data-form="invoice" data-kind="invoice" data-bill-id="${bill ? bill.id : ''}" data-id="${invoice ? invoice.id : ''}"`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} ${edit ? '保存修改' : '确认开票'}</button>`,
    });
    const form = activeForm();
    // 初始化时保留 body 里已预选的勾选（如从单据详情开票传入的 bill）
    toggleInvoiceFields(form);
    updateFormHint(form);
  }

  function syncInvoiceForm(form) {
    if (!form) return;
    const type = form.elements.type.value;
    const keep = form.elements.partnerId ? form.elements.partnerId.value : '';
    const box = form.querySelector('[data-picker="partner"]');
    if (!box) return;
    box.outerHTML = partnerPickerHTML(type === 'sales' ? 'customer' : 'supplier', keep, false, true);
    toggleInvoiceFields(form);
    syncInvoiceOrders(form, '');
    updateFormHint(form);
  }

  // 重新渲染可关联单据多选列表；保留当前已勾选的项
  function syncInvoiceOrders(form, selected) {
    const wrap = form.querySelector('[data-invoice-bills]');
    if (!wrap) return;
    const type = form.elements.type.value;
    const pid = form.elements.partnerId ? form.elements.partnerId.value : '';
    const kept = selected || $$('input[name="invoiceBill"]:checked', form).map((x) => x.value);
    wrap.innerHTML = invoiceBillPickerHTML(type, pid, kept);
  }

  function toggleInvoiceFields(form) {
    if (!form) return;
    const taxByAmount = form.elements.taxMode && form.elements.taxMode.value === 'amount';
    $$('[data-tax-rate-field]', form).forEach((el) => { el.style.display = taxByAmount ? 'none' : ''; });
    $$('[data-tax-amount-field]', form).forEach((el) => { el.style.display = taxByAmount ? '' : 'none'; });
  }

  // 单据里直接复用商品资料页的「新增商品」原表单（不重写字段）
  function quickAddItemFromDoc(kind, row) {
    const docForm = findFormByFormName('doc');
    if (!docForm) return openItemForm();
    const rows = Array.from(docForm.querySelectorAll('#docLines tbody tr'));
    state.docItemTarget = { kind, rowIndex: row ? rows.indexOf(row) : -1 };
    openItemForm(null, { nested: true, fromDoc: true });
  }

  function applyNewItemToDoc(item, target) {
    const form = findFormByFormName('doc');
    if (!form) return;
    const tbody = form.querySelector('#docLines tbody');
    if (!tbody) return;
    let row = target && target.rowIndex >= 0 ? tbody.children[target.rowIndex] : null;
    if (!row) row = Array.from(tbody.children).find((tr) => !tr.querySelector('.line-item')?.value);
    if (!row) {
      const rate = Number(form.elements.taxRate && form.elements.taxRate.value) || 13;
      tbody.insertAdjacentHTML('beforeend', docLineHTML(form.dataset.kind || 'sale', null, rate));
      row = tbody.lastElementChild;
    }
    const input = row.querySelector('[data-picker-input]');
    if (!input) return;
    const picked = pickerMatchItems(input).find((x) => x.id === item.id);
    if (picked) setPickerItem(input, picked);
    recalcDocTotal(form);
    toast(`「${item.name}」已加入商品明细`);
  }

  function openItemForm(item = null, options = {}) {
    const edit = !!item;
    const pre = !edit && options.prefill ? options.prefill : {};
    const cats = Array.from(new Set(state.data.items.map((i) => i.category).filter(Boolean)));
    const body = `
      <div class="form-grid">
        <div class="field"><label>商品名称 <em>*</em></label><input name="name" value="${edit ? esc(item.name) : esc(pre.name || '')}" placeholder="例如：智能网关" required></div>
        <div class="field"><label>商品编码</label><input name="code" value="${edit ? esc(item.code) : ''}" placeholder="留空自动生成"></div>
        <div class="field"><label>规格型号</label><input name="spec" value="${edit ? esc(item.spec) : esc(pre.spec || '')}" placeholder="例如：XG-200"></div>
        <div class="field"><label>分类</label><input name="category" list="catOptions" value="${edit ? esc(item.category) : esc(pre.category || '')}" placeholder="例如：智能硬件"></div>
        <div class="field"><label>单位</label><input name="unit" value="${edit ? esc(item.unit) : esc(pre.unit || '个')}"></div>
        <div class="field"><label>安全库存</label><input name="safetyStock" type="number" min="0" step="1" value="${edit ? n(item.safetyStock) : n(pre.safetyStock) || 0}"></div>
        <div class="field"><label>税率</label>
          <select name="taxRate">
            ${[0, 6, 9, 13].map((r) => `<option value="${r}" ${(edit ? (item.taxRate == null ? 13 : n(item.taxRate)) : 13) === r ? 'selected' : ''}>${r}%</option>`).join('')}
          </select>
        </div>
        <div class="field span2"><label class="check-line"><input name="manageStock" type="checkbox" ${!edit || item.manageStock !== false ? 'checked' : ''}> 启用库存管理（技术服务等商品可关闭）</label></div>
        <div class="field"><label>参考进价</label><input name="purchasePrice" type="number" min="0" step="0.01" value="${edit ? n(item.purchasePrice) : n(pre.purchasePrice) || 0}"></div>
        <div class="field"><label>参考售价</label><input name="salePrice" type="number" min="0" step="0.01" value="${edit ? n(item.salePrice) : n(pre.salePrice) || 0}"></div>
        ${edit ? '' : `<div class="field"><label>期初库存</label><input name="openingStock" type="number" min="0" step="1" value="${n(pre.openingStock) || 0}"></div>`}
        <div class="field span2"><label>备注</label><textarea name="note" placeholder="选填">${edit ? esc(item.note || '') : esc(pre.note || '')}</textarea></div>
      </div>
      <datalist id="catOptions">${cats.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>`;
    const formOpts = {
      title: edit ? '编辑商品' : '新增商品',
      subtitle: edit
        ? item.code
        : options.fromDoc
          ? '与商品资料页相同的新增表单；保存后自动带回单据并选中，单据已填内容会保留'
          : '商品资料将用于开单与库存管理',
      body,
      formAttrs: `data-form="item" data-id="${edit ? item.id : ''}"${options.fromDoc ? ' data-from-doc="1"' : ''}`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} ${options.fromDoc ? '保存并带回单据' : '保存'}</button>`,
    };
    // 单据里新增商品用浮窗，保留下方单据表单与已填内容；商品资料页仍用标签页
    if (options.nested) openFormModal({ ...formOpts, nested: true, size: 'lg' });
    else openFormInTab(formOpts);
  }

  function openPartnerForm(partner = null, options = {}) {
    const edit = !!partner;
    const pre = !edit && options.prefill ? options.prefill : {};
    const type = partner ? partner.type : pre.type || state.filters.partners.type;
    const body = `
      <div class="partner-quick">
        <textarea id="partnerQuickText" rows="3" placeholder="粘贴一段客户/供应商文字，例如：宁波启明智能科技有限公司，联系人 王工，电话 13800001111，地址 浙江省宁波市高新区扬帆路 999 号"></textarea>
        <button type="button" class="btn sm subtle" data-action="parse-partner-text">${icon('spark')} 一键代入</button>
      </div>
      <div class="form-grid">
        <div class="field"><label>单位类型</label>
          <select name="type">
            <option value="customer" ${type === 'customer' ? 'selected' : ''}>客户</option>
            <option value="supplier" ${type === 'supplier' ? 'selected' : ''}>供应商</option>
            <option value="both" ${type === 'both' ? 'selected' : ''}>客户与供应商</option>
          </select></div>
        <div class="field"><label>单位名称 <em>*</em></label><input name="name" value="${edit ? esc(partner.name) : esc(pre.name || '')}" required></div>
        <div class="field"><label>联系人 <em>*</em></label><input name="contact" value="${edit ? esc(partner.contact) : esc(pre.contact || '')}" required></div>
        <div class="field"><label>联系电话 <em>*</em></label><input name="phone" value="${edit ? esc(partner.phone) : esc(pre.phone || '')}" required placeholder="手机或带区号固定电话"></div>
        <div class="field"><label>城市 <span class="muted tiny">地址自动识别</span></label><input name="city" list="cityOptions" value="${edit ? esc(partner.city) : esc(pre.city || '')}" placeholder="输入地址后自动带出"></div>
        <div class="field"><label>信用额度</label><input name="creditLimit" type="number" min="0" step="0.01" value="${edit ? n(partner.creditLimit) : n(pre.creditLimit) || 0}"></div>
        <div class="field span2"><label>地址 <em>*</em></label><input name="address" value="${edit ? esc(partner.address) : esc(pre.address || '')}" placeholder="例如：浙江省杭州市滨江区江陵路 88 号" required></div>
        <div class="field span2"><label>税号 <em>*</em></label><input name="taxNo" value="${edit ? esc(partner.taxNo) : esc(pre.taxNo || '')}" placeholder="18 位统一社会信用代码" maxlength="18" required></div>
        <div class="field"><label>开户行 <em>*</em></label><input name="bank" value="${edit ? esc(partner.bank || '') : esc(pre.bank || '')}" placeholder="例如：杭州联合银行XX支行" required></div>
        <div class="field"><label>银行账号 <em>*</em></label><input name="bankAccount" value="${edit ? esc(partner.bankAccount || '') : esc(pre.bankAccount || '')}" placeholder="单位银行帐号" required></div>
        <div class="field span2"><label>备注</label><textarea name="note" placeholder="选填">${edit ? esc(partner.note || '') : esc(pre.note || '')}</textarea></div>
        ${edit ? '' : `<div class="field span2"><label>保存后</label>
          <select name="nextAction">
            <option value="none">仅保存档案</option>
            <option value="purchase">保存并新建进货单</option>
            <option value="sale">保存并新建出货单</option>
          </select></div>`}
      </div>
      <datalist id="cityOptions">${(state.data.cities || []).map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>`;
    openFormInTab({
      title: edit ? '编辑往来单位' : '新增往来单位',
      subtitle: edit ? partner.code : '客户与供应商档案',
      body,
      formAttrs: `data-form="partner" data-id="${edit ? partner.id : ''}"`,
      footer: `${edit ? `<button type="button" class="btn danger" data-action="delete-partner" data-id="${partner.id}" ${partner.canDelete ? '' : 'disabled title="已有业务数据，不能删除"'}>${icon('trash')} 删除</button><div style="flex:1"></div>` : ''}
        <button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 保存</button>`,
    });
    const form = activeForm();
    const address = form.elements.address;
    const city = form.elements.city;
    if (address && city) {
      let cityTouched = false;
      city.addEventListener('input', () => { cityTouched = true; });
      const autoFill = () => {
        if (!cityTouched) {
          const detected = guessCity(address.value);
          if (detected) city.value = detected;
        }
      };
      address.addEventListener('blur', autoFill);
      address.addEventListener('input', autoFill);
    }
  }

  function guessCity(address) {
    let text = String(address || '').trim();
    if (!text) return '';
    const provinces = state.data.provinces || [];
    const found = provinces.find((p) => text.includes(`${p}省`) || text.includes(`${p}自治区`) || text.includes(`${p}市`));
    if (found) {
      text = text.replace(`${found}省`, '').replace(`${found}自治区`, '');
    }
    const hits = (state.data.cities || [])
      .map((c) => ({ city: c, at: text.indexOf(c) }))
      .filter((h) => h.at >= 0)
      .sort((a, b) => a.at - b.at || b.city.length - a.city.length);
    return hits.length ? hits[0].city : '';
  }

  function openAdjustForm(item = null) {
    const body = `
      <div class="form-grid">
        <div class="field span2"><label>商品 <em>*</em></label>
          <select name="itemId" required>${state.data.items
            .map(
              (i) => `<option value="${i.id}" ${item && item.id === i.id ? 'selected' : ''}>${esc(i.name)} ${esc(i.spec || '')}（当前 ${qtyText(i.stock)} ${esc(i.unit)}）</option>`
            )
            .join('')}</select></div>
        <div class="field"><label>调整数量 <em>*</em></label><input name="delta" type="number" step="1" placeholder="正数入库，负数出库" required></div>
        <div class="field"><label>调整单价成本 <em>*</em></label><input name="unitCost" type="number" min="0" step="0.01" placeholder="本次调整出入库的单价成本" required></div>
        <div class="field"><label>调整日期</label><input name="date" type="date" value="${localISO()}" required></div>
        <div class="field span2"><label>调整原因</label><textarea name="reason" placeholder="例如：盘点差异、样品领用">库存调整</textarea></div>
      </div>
      <div class="notice" style="margin-top:14px">${icon('spark')}<span>库存调整会写入库存流水，但不生成进货单或出货单，也不影响应收应付。</span></div>`;
    openFormInTab({
      title: '库存调整',
      subtitle: '盘点、领用或其它非单据出入库',
      body,
      formAttrs: 'data-form="adjust"',
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button>
        <button type="submit" class="btn primary">${icon('check')} 确认调整</button>`,
      size: '',
    });
  }

  /* ------------------------------------------------------------
     表单提交
     ------------------------------------------------------------ */
  function formPartnerId(form) {
    return form.elements.partnerId ? form.elements.partnerId.value : '';
  }

  function validTaxNo(value) {
    return /^[0-9A-Z]{18}$/i.test(String(value || '').trim());
  }

  function validContactPhone(value) {
    const v = String(value || '').replace(/[\s()（）-]/g, '');
    return /^1[3-9]\d{9}$/.test(v) || /^0\d{9,11}$/.test(v) || /^400\d{7}$/.test(v) || /^800\d{7}$/.test(v);
  }

  async function submitDoc(form, approve) {
    const kind = form.dataset.kind;
    const isP = kind === 'purchase';
    const partnerId = formPartnerId(form);
    if (!partnerId) throw new Error(`请选择${isP ? '供应商' : '客户'}`);
    const rows = $$('#docLines tbody tr', form);
    const lines = rows
      .map((row) => {
        const sn = state.snDrafts[row.dataset.snUid] || { enabled: false, list: [] };
        const qty = n(row.querySelector('.line-qty').value);
        if (sn.enabled && kind !== 'order') {
          // v1.8.1：SN 可少于商品数量，仅校验不超过数量；不再要求整数或一一对应
          if (sn.list.length > qty) {
            throw new Error(`「${(state.data.items.find((i) => i.id === row.querySelector('.line-item').value) || {}).name || '商品'}」SN 数量（${sn.list.length}）不能多于商品数量（${qty}），请点击行内 SN 按钮调整`);
          }
        }
        return {
          itemId: row.querySelector('.line-item').value,
          qty,
          price: n(row.querySelector('.line-price').value),
          taxRate: Number(row.querySelector('.line-rate')?.value ?? row.querySelector('.line-item').dataset.taxRate),
          useSn: kind === 'order' ? false : !!sn.enabled,
          snList: kind === 'order' ? [] : (sn.enabled ? sn.list.slice() : []),
          remark: String(row.querySelector('.line-remark')?.value || '').trim().slice(0, 120),
        };
      })
      .filter((l) => l.itemId);
    if (!lines.length) throw new Error('请至少添加一行商品');
    if (lines.some((l) => l.qty <= 0)) throw new Error('商品数量必须大于 0');
    if (lines.some((l) => l.price < 0)) throw new Error('商品单价不能为负数');

    const payload = {
      date: form.elements.date.value,
      warehouseId: form.elements.warehouseId.value,
      lines,
      remark: form.elements.remark.value,
      approve: !!approve,
      taxRate: Number(form.elements.taxRate.value) || 0,
      priceMode: form.elements.priceMode.value,
    };
    if (isP) payload.supplierId = partnerId;
    else {
      payload.customerId = partnerId;
      if (form.elements.linkedPurchaseId) payload.linkedPurchaseId = form.elements.linkedPurchaseId.value;
      payload.recipientName = form.elements.recipientName.value.trim();
      payload.recipientPhone = form.elements.recipientPhone.value.trim();
      payload.recipientAddress = form.elements.recipientAddress.value.trim();
      if (!validContactPhone(payload.recipientPhone)) {
        throw new Error('收件人联系电话格式不正确，请填写 11 位手机号或带区号的固定电话');
      }
    }

    if (kind === 'order') {
      const editId = form.dataset.editId;
      const order = editId
        ? await api(`/api/orders/${encodeURIComponent(editId)}`, { method: 'PATCH', body: payload })
        : await api('/api/orders', { method: 'POST', body: payload });
      await closeFormAndReturn();
      toast(`订货单 ${order.no} 已${editId ? '更新' : '保存'}`);
      resetListToLatest('orders');
      await refreshData();
      if (state.view === 'orders') render();
      return;
    }

    const editId = form.dataset.editId;
    if (editId) {
      const doc = await api(`${isP ? '/api/purchases' : '/api/sales'}/${encodeURIComponent(editId)}`, { method: 'PATCH', body: payload });
      await closeFormAndReturn();
      toast(`${isP ? '进货单' : '出货单'} ${doc.no} 已更新`);
      await refreshData();
      return;
    }
    const doc = await api(isP ? '/api/purchases' : '/api/sales', { method: 'POST', body: payload });
    await closeFormAndReturn();
    toast(`${isP ? '进货单' : '出货单'} ${doc.no} 已${approve ? '审核' : '保存为草稿'}`);
    resetListToLatest(isP ? 'purchases' : 'sales');
    await refreshData();
  }

  /**
   * v2.3.15 新建单据后把对应列表恢复到「最新在最上方」：
   * 清掉该视图残留的排序、页码与搜索条件，并同步所有标签页快照，
   * 避免从单据详情收款后切到收款单标签，仍停留在旧的排序/页码/搜索导致新单看不到。
   */
  function resetListToLatest(view) {
    if (!view) return;
    state.sort[view] = null;
    state.page[view] = 1;
    if (state.filters[view] && 'q' in state.filters[view]) state.filters[view].q = '';
    (state.tabs || []).forEach((t) => {
      if (!t || !t.state) return;
      if (t.state.sort) t.state.sort[view] = null;
      if (t.state.page) t.state.page[view] = 1;
      if (t.state.filters && t.state.filters[view] && 'q' in t.state.filters[view]) {
        t.state.filters[view].q = '';
      }
    });
  }

  async function submitPayment(form) {
    const kind = form.dataset.kind;
    const isR = kind === 'receipt';
    const partnerId = formPartnerId(form);
    if (!partnerId) throw new Error(`请选择${isR ? '客户' : '供应商'}`);
    const amount = n(form.elements.amount.value);
    if (amount <= 0) throw new Error('金额必须大于 0');
    const editId = form.dataset.editId;
    const body = {
      partnerId,
      amount,
      date: form.elements.date.value,
      method: form.elements.method.value,
      accountId: form.elements.accountId ? form.elements.accountId.value : '',
      billIds: isR
        ? $$('input[name="receiptBill"]:checked', form).map((x) => x.value)
        : $$('input[name="paymentBill"]:checked', form).map((x) => x.value),
      remark: form.elements.remark.value,
    };
    const base = isR ? '/api/receipts' : '/api/payments';
    const doc = await api(editId ? `${base}/${encodeURIComponent(editId)}` : base, {
      method: editId ? 'PATCH' : 'POST',
      body,
    });
    await closeFormAndReturn();
    toast(`${isR ? '收款' : '付款'}单 ${doc.no} 已${editId ? '更新' : '登记'}`);
    state.bulk = new Set();
    resetListToLatest(isR ? 'receipts' : 'payments');
    await refreshData();
  }

  async function submitInvoice(form) {
    const partnerId = formPartnerId(form);
    if (!partnerId) throw new Error('请选择往来单位');
    const amountValue = form.elements.amount.value;
    // v2.0-prep：可勾选多张单据合并开一张票；billIds 传纯 id 数组，后端按 allocations 分摊
    const billIds = $$('input[name="invoiceBill"]:checked', form).map((x) => String(x.value).split(':').pop());
    const taxMode = form.elements.taxMode ? form.elements.taxMode.value : 'rate';
    const id = form.dataset.id;
    const doc = await api(id ? `/api/invoices/${id}` : '/api/invoices', {
      method: id ? 'PATCH' : 'POST',
      body: {
        type: form.elements.type.value,
        partnerId,
        invoiceNo: (form.elements.invoiceNo && form.elements.invoiceNo.value.trim()) ? form.elements.invoiceNo.value.trim() : '',
        amount: amountValue === '' ? null : n(amountValue),
        date: form.elements.date.value,
        linkMode: 'auto',
        taxMode,
        taxRate: n(form.elements.taxRate ? form.elements.taxRate.value : 13),
        taxAmount: taxMode === 'amount' ? n(form.elements.taxAmount.value) : null,
        billIds: billIds.length ? billIds : undefined,
        remark: form.elements.remark.value,
      },
    });
    await closeFormAndReturn();
    toast(id ? `发票 ${doc.no} 已修改` : `${doc.typeText} ${doc.no} 已开具`);
    resetListToLatest('invoices');
    await refreshData();
  }

  async function submitItem(form) {
    const id = form.dataset.id;
    const payload = {
      name: form.elements.name.value,
      code: form.elements.code.value,
      spec: form.elements.spec.value,
      category: form.elements.category.value,
      unit: form.elements.unit.value,
      purchasePrice: n(form.elements.purchasePrice.value),
      salePrice: n(form.elements.salePrice.value),
      safetyStock: n(form.elements.safetyStock.value),
      taxRate: n(form.elements.taxRate.value),
      manageStock: form.elements.manageStock.checked,
      note: form.elements.note.value,
    };
    if (!payload.name.trim()) throw new Error('请填写商品名称');
    if (!id && form.elements.openingStock) payload.openingStock = n(form.elements.openingStock.value);
    const fromDoc = form.dataset.fromDoc === '1';
    const docTarget = fromDoc ? state.docItemTarget : null;
    const item = await api(id ? `/api/items/${id}` : '/api/items', { method: id ? 'PATCH' : 'POST', body: payload });
    closeModal();
    toast(`商品「${item.name}」已保存`);
    await refreshData();
    if (fromDoc) applyNewItemToDoc(item, docTarget);
  }

  async function deletePartnerFlow(id) {
    const partner = state.data.partners.find((p) => p.id === id);
    if (!partner) return;
    if (!partner.canDelete) return toast('该往来单位已有业务数据，不能删除', 'error');
    const ok = await confirmDialog({
      title: '删除往来单位',
      message: `确定删除「${partner.name}」吗？该单位尚未产生任何业务数据，删除后不可恢复。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/partners/${id}`, { method: 'DELETE' });
    closeModal();
    toast(`往来单位「${partner.name}」已删除`);
    await refreshData();
  }

  function parsePartnerQuick() {
    const form = findFormByFormName('partner');
    if (!form) return;
    const raw = ($('#partnerQuickText')?.value || '').replace(/[，,]/g, '，').trim();
    if (!raw) return toast('请先粘贴一段文字', 'error');
    const pick = (labels) => {
      for (const label of labels) {
        const m = raw.match(new RegExp(label + '\\s*[:：]?\\s*([^，；;\\n]+)'));
        if (m && m[1]) return m[1].trim();
      }
      return '';
    };
    const segments = raw.split(/[，；;\n]+/).map((x) => x.trim()).filter(Boolean);
    const phone = (raw.match(/1[3-9]\d{9}/) || [''])[0];
    const taxNo = pick(['税号', '纳税人识别号']);
    const labeledAddress = pick(['地址', '收货地址', '公司地址']);
    const addressFromText = segments.find((x) => /(省|市|区|县|路|街|号|大厦|楼|园区|镇|村)/.test(x) && !/1[3-9]\d{9}/.test(x));
    let address = (labeledAddress || addressFromText || '').replace(/^中国\s*/, '').trim();
    let name = pick(['公司名称', '单位名称', '名称', '客户名称', '供应商名称']);
    let contact = pick(['联系人', '收货人', '对接人', '联系人姓名']);
    if (!name) {
      const first = segments[0] || '';
      const m = first.match(/^(.+?(?:股份有限公司|有限责任公司|有限公司|集团|工厂|厂|门店|店|中心|商行|工作室|合作社))/);
      if (m) {
        name = m[1].trim();
        const rest = first.slice(m[1].length).replace(/^[\s:：]+/, '').trim();
        if (!contact && rest && /^[\u4e00-\u9fa5]{2,5}$/.test(rest)) contact = rest;
      } else {
        name = first.replace(/1[3-9]\d{9}.*/, '').trim();
      }
    }
    if (!address) {
      const maybe = segments.find((x) => x !== name && x.length > 8 && !/^1[3-9]\d{9}$/.test(x));
      if (maybe) address = maybe.replace(/^中国\s*/, '').trim();
    }
    const set = (key, value) => { if (form.elements[key] && value) form.elements[key].value = value; };
    set('name', name);
    set('contact', contact);
    set('phone', phone);
    set('address', address);
    set('taxNo', taxNo);
    if (address) {
      const city = guessCity(address);
      if (city) set('city', city);
    }
    toast('已从文字中填入可识别字段，请核对后保存');
  }

  async function submitPartner(form) {
    const id = form.dataset.id;
    const payload = {
      type: form.elements.type.value,
      name: form.elements.name.value.trim(),
      contact: form.elements.contact.value.trim(),
      phone: form.elements.phone.value.trim(),
      city: form.elements.city.value.trim(),
      address: form.elements.address.value.trim(),
      taxNo: form.elements.taxNo.value.trim().toUpperCase(),
      bank: form.elements.bank ? form.elements.bank.value.trim() : '',
      bankAccount: form.elements.bankAccount ? form.elements.bankAccount.value.trim() : '',
      requireBankInfo: true,
      creditLimit: n(form.elements.creditLimit.value),
      note: form.elements.note.value,
    };
    if (!payload.name) throw new Error('请填写单位名称');
    if (!payload.contact) throw new Error('请填写联系人');
    if (!validContactPhone(payload.phone)) throw new Error('联系电话格式不正确，请填写手机号或带区号的固定电话');
    if (!payload.address) throw new Error('请填写地址');
    if (!validTaxNo(payload.taxNo)) throw new Error('税号应为 18 位统一社会信用代码');
    if (!payload.bank) throw new Error('请填写开户行');
    if (!payload.bankAccount) throw new Error('请填写银行账号');
    const nextAction = form.elements.nextAction ? form.elements.nextAction.value : 'none';
    const partner = await api(id ? `/api/partners/${id}` : '/api/partners', { method: id ? 'PATCH' : 'POST', body: payload });
    closeModal();
    toast(`「${partner.name}」资料已保存`);
    await refreshData();
    if (nextAction !== 'none') {
      if (nextAction === 'order') openDocForm('order', null, partner.id);
      else openDocForm(nextAction === 'purchase' ? 'purchase' : 'sale', null, partner.id);
    }
  }

  async function submitAdjust(form) {
    const itemId = form.elements.itemId.value;
    const delta = n(form.elements.delta.value);
    if (!delta) throw new Error('调整数量不能为 0');
    const unitCost = n(form.elements.unitCost.value);
    if (unitCost < 0) throw new Error('调整单价成本不能为负数');
    const item = await api('/api/stock/adjust', {
      method: 'POST',
      body: { itemId, delta, unitCost, date: form.elements.date.value, reason: form.elements.reason.value },
    });
    closeModal();
    toast(`「${item.name}」库存已调整为 ${qtyText(item.stock)} ${item.unit}`);
    await refreshData();
  }

  /* ------------------------------------------------------------
     审核 / 删除
     ------------------------------------------------------------ */
  async function approveDoc(kind, id) {
    const doc = findDoc(kind, id);
    if (!doc) return;
    const isP = kind === 'purchase';
    const ok = await confirmDialog({
      title: `审核${isP ? '进货单' : '出货单'}`,
      message: isP
        ? `将增加库存并生成应付账款，单号 ${doc.no}，金额 ${money(doc.total)}。`
        : `将扣减库存并生成应收账款，单号 ${doc.no}，金额 ${money(doc.total)}。`,
      confirmText: isP ? '确认入库' : '确认出库',
    });
    if (!ok) return;
    const res = await api(`/api/${isP ? 'purchases' : 'sales'}/${id}/approve`, { method: 'POST' });
    closeModal();
    toast(`${res.no} 已审核${isP ? '入库' : '出库'}`);
    await refreshData();
  }

  async function unapproveDocUI(kind, id) {
    const doc = findDoc(kind, id);
    if (!doc) return;
    const isP = kind === 'purchase';
    const ok = await confirmDialog({
      title: `反审核${isP ? '进货单' : '出货单'}`,
      message: `将 ${doc.no} 退回草稿并冲回库存${doc.deleteReason ? `。注意：${doc.deleteReason}` : ''}。反审核后可修改，完成后需重新审核。`,
      confirmText: '反审核',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/${isP ? 'purchases' : 'sales'}/${id}/unapprove`, { method: 'POST' });
      closeModal();
      toast(`${doc.no} 已反审核，可修改后重新审核`);
      await refreshData();
    } catch (err) {
      toast(err.message || '反审核失败', 'error');
    }
  }

  // 上下游全链路查询弹窗
  async function openTraceDoc(kind, id) {
    try {
      const res = await api(`/api/trace?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
      const label = ({ purchase: '进货单', sale: '出货单', order: '订货单', receipt: '收款单', payment: '付款单', invoice: '发票', settlement: '服务费结算' })[kind] || '单据';
      const doc = (kind === 'invoice' ? (state.data.invoices || []) : findDocList(kind)).find((d) => d.id === id);
      const no = doc ? (doc.invoiceNo || doc.no || doc.month || '') : id;
      const group = (list, dir) => {
        if (!list.length) return `<div class="muted" style="padding:10px 0">${dir === 'up' ? '无上游单据' : '无下游单据'}</div>`;
        return list.map((x) => `<button type="button" class="trace-item ${dir === 'up' ? 'up' : 'down'}" data-action="trace-jump" data-jump-kind="${x.kind}" data-jump-id="${x.id}">
          <span class="trace-rel">${esc(x.relation)}</span>
          <span class="trace-label">${esc(x.label)}</span>
          <span class="trace-no mono">${esc(x.no)}</span>
          <span class="trace-meta">${esc(x.partnerName || '')} · ${esc(x.date || '')} · ${money(x.amount)}</span>
          ${x.status ? `<span class="trace-status">${esc(x.status)}</span>` : ''}
        </button>`).join('');
      };
      const body = `<div class="notice">${icon('spark')}<span>该${label}（<b>${esc(no)}</b>）共关联 <b>${res.total}</b> 张单据。点击任一单据可直接打开查看。</span></div>
        <div class="trace-grid">
          <section><h4>上游来源（${res.up.length}）</h4>${group(res.up, 'up')}</section>
          <section><h4>下游单据（${res.down.length}）</h4>${group(res.down, 'down')}</section>
        </div>`;
      openContentModal({
        title: '上下游关联查询',
        subtitle: `${label} ${no} · 全链路追溯`,
        body,
        footer: `<button class="btn" data-action="close-modal">关闭</button>`,
        size: 'lg',
      });
    } catch (err) {
      toast(err.message || '查询失败', 'error');
    }
  }

  function findDocList(kind) {
    if (kind === 'purchase') return state.data.purchases || [];
    if (kind === 'sale') return state.data.sales || [];
    if (kind === 'order') return state.data.orders || [];
    if (kind === 'receipt') return state.data.receipts || [];
    if (kind === 'payment') return state.data.payments || [];
    if (kind === 'settlement') return state.data.serviceSettlements || [];
    return [];
  }

  async function deleteDoc(kind, id) {
    const doc = findDoc(kind, id);
    if (!doc) return;
    if (doc.canDelete === false) {
      return toast(`该单据${doc.deleteReason || '已关联下游单据'}，不能删除`, 'error');
    }
    const isDraft = doc.status === 'draft';
    const ok = await confirmDialog({
      title: isDraft ? '删除草稿' : '删除单据',
      message: isDraft
        ? `删除后不可恢复，确定删除 ${doc.no} 吗？`
        : `删除 ${doc.no} 会同时冲回该单引起的库存与 SN 变动，删除后不可恢复。确定继续吗？`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/${kind === 'purchase' ? 'purchases' : 'sales'}/${id}`, { method: 'DELETE' });
    closeModal();
    toast(`单据 ${doc.no} 已删除`);
    await refreshData();
  }

  async function deleteFundDoc(kind, id) {
    const isR = kind === 'receipt';
    const doc = (isR ? state.data.receipts : state.data.payments).find((x) => x.id === id);
    if (!doc) return;
    const ok = await confirmDialog({
      title: `删除${isR ? '收款单' : '付款单'}`,
      message: `删除 ${doc.no} 后，关联单据的已${isR ? '收' : '付'}金额将自动冲回，删除后不可恢复。确定继续吗？`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/${isR ? 'receipts' : 'payments'}/${id}`, { method: 'DELETE' });
    closeModal();
    toast(`单据 ${doc.no} 已删除`);
    await refreshData();
  }

  async function deleteInvoiceDoc(id) {
    const doc = state.data.invoices.find((x) => x.id === id);
    if (!doc) return;
    const ok = await confirmDialog({
      title: '删除发票',
      message: `删除发票 ${doc.no}（票号 ${doc.invoiceNo || '—'}）后，关联单据的已开票金额将自动冲回，删除后不可恢复。确定继续吗？`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/invoices/${id}`, { method: 'DELETE' });
    closeModal();
    toast(`发票 ${doc.no} 已删除`);
    await refreshData();
  }

  /* ------------------------------------------------------------
     AI 对话
     ------------------------------------------------------------ */
  function welcomeMessage() {
    const empty = !state.data.metrics.itemCount && !state.data.metrics.customerCount && !state.data.metrics.supplierCount;
    return {
      id: 'welcome',
      role: 'assistant',
      time: timeNow(),
      engine: 'local',
      engineLabel: '本地欢迎语',
      text: empty
        ? '你好，我是钉我 AI 助手。当前账套还没有商品和往来单位，可以先说「新增客户：宁波启明智能，联系人 王工」或「新增商品：智能网关 XG-200，单位 台，售价 980」，再开进货单。'
        : '你好，我是钉我 AI 助手。\n你可以直接用中文告诉我业务意图，例如开单、收款、开票、查库存或看经营数据。涉及写操作时，我会先给出预览，确认后才会正式执行。',
      cards: [
        {
          type: 'kpi',
          items: [
            { label: '本月销售', value: money(state.data.metrics.monthSales), tone: 'primary' },
            { label: '应收账款', value: money(state.data.metrics.receivable), tone: 'warning' },
            { label: '待审核', value: `${state.data.metrics.draftCount} 张` },
            { label: '库存预警', value: `${state.data.metrics.lowStockCount} 个`, tone: 'danger' },
          ],
        },
      ],
    };
  }

  function pushChatMessage(msg) {
    state.chat.seq += 1;
    const item = { id: `m${state.chat.seq}`, time: timeNow(), ...msg };
    state.chat.messages.push(item);
    return item;
  }


  /** 未配置大模型时在 AI 对话页/侧栏常驻提醒，点按钮直达配置 */
  function aiSetupBannerHTML() {
    const a = (state.data.settings && state.data.settings.ai) || {};
    if (a.enabled && a.apiKey) return '';
    return `<div class="ai-setup-banner">
      ${icon('spark')}
      <span><b>还没配置大模型</b>：当前用本地规则解析，复杂说法可能理解不准。</span>
      <button type="button" class="btn sm primary" data-action="goto-ai-settings">去配置模型</button>
    </div>`;
  }

  function chatPageHTML() {
    const empty = !state.data.metrics.itemCount && !state.data.metrics.customerCount && !state.data.metrics.supplierCount;
    const guide = empty
      ? [
          ['新增客户：宁波启明智能，联系人 王工', '建立客户档案，之后可直接开单'],
          ['新增商品：智能网关 XG-200，单位 台，售价 980', '建立商品档案与售价'],
          ['向宁波启明智能出货 智能网关 2 台 单价 980', '生成待审核出货单'],
          ['收到宁波启明智能 2000 元货款，银行转账', '登记收款并自动核销'],
          ['库存查询', '查看当前库存与预警'],
        ]
      : [
          ['向华强电子进货 智能网关 20 台 单价 680', '生成待审核进货单'],
          ['给杭州安泰出货 工业交换机 5 台', '生成待审核出货单'],
          ['收到宁波甬安 20000 元货款，银行转账', '登记收款并自动核销'],
          ['给浙江中控开 5000 元销项发票', '按未开票金额自动分配'],
          ['智能网关还有多少库存', '查库存与最近流水'],
          ['上个月赚了多少钱', '查毛利、成本与近 6 个月趋势'],
          ['这个月卖得最好的商品', '按出货单汇总热销排行'],
        ];
    return `
      ${pageHead(
        'AI 对话助手',
        '自然语言完成进销存操作；每条回复标注来源，写操作先预览、单据为待审核草稿',
        `<button class="btn" data-action="clear-chat">${icon('refresh')} 清空对话</button>`
      )}
      ${aiSetupBannerHTML()}
      <div class="chat-page">
        <div class="chat-page-main">
          <div class="chat-page-head">
            <span class="ai-orb">${icon('spark')}</span>
            <div><strong>钉我 AI 助手</strong><span>${(() => {
              const a = (state.data.settings && state.data.settings.ai) || {};
              return a.enabled && a.apiKey
                ? `大模型已启用${a.model ? `（${esc(a.model)}）` : ''} · 回复会标注「AI 模型 / 本地规则」`
                : '本地规则引擎 · 回复标注「本地规则」，可在系统设置接入大模型';
            })()}</span></div>
          </div>
          <div class="chat-body" id="chatPageBody"></div>
          <div class="chat-suggest" id="chatPageSuggest"></div>
          <form class="chat-composer" id="chatPageForm">
            <textarea id="chatPageInput" data-chat-input rows="1" placeholder="${empty ? '例如：新增客户：宁波启明智能，联系人 王工' : '例如：给杭州安泰出货 工业交换机 5 台，单价 1280'}"></textarea>
            <button type="submit" class="send-btn" title="发送">${icon('send')}</button>
          </form>
          <div class="chat-foot">Enter 发送 · Shift + Enter 换行 · 生成单据为待审核草稿，需到单据页面人工审核</div>
        </div>
        <aside class="card guide-card">
          <h3>试试这样说</h3>
          <p>支持多商品、别名、型号、金额与结算方式识别，也可以连续追问；查不到会给你可点的选项。</p>
          ${guide
            .map(
              (x, i) => `<div class="guide-item" data-action="quick-chat" data-prompt="${esc(x[0])}">
                <span class="guide-num">${i + 1}</span>
                <div><div class="guide-title">${esc(x[0])}</div><div class="guide-desc">${esc(x[1])}</div></div>
              </div>`
            )
            .join('')}
          <div style="margin-top:12px"><div class="muted tiny" style="margin-bottom:6px">能力范围</div>
            <div class="capability"><span>经营查询</span><span>毛利分析</span><span>热销排行</span><span>历史价</span><span>开进货单</span><span>开出货单</span><span>收付款</span><span>发票</span><span>商品资料</span><span>联系人</span></div>
          </div>
        </aside>
      </div>`;
  }

  function renderChat(scroll = false) {
    const banner = $('#chatSetupBanner');
    if (banner) banner.innerHTML = aiSetupBannerHTML();
    const bodies = [$('#chatBody'), $('#chatPageBody')].filter(Boolean);
    const html = state.chat.messages.map(chatMessageHTML).join('');
    bodies.forEach((b) => {
      b.innerHTML = html;
    });

    const suggestions = state.chat.suggestions.length ? state.chat.suggestions : CHAT_DEFAULT;
    const chips = suggestions
      .map((s) => `<button class="chip" data-action="quick-chat" data-prompt="${esc(s)}">${esc(s)}</button>`)
      .join('');
    [$('#chatSuggest'), $('#chatPageSuggest')].filter(Boolean).forEach((el) => {
      el.innerHTML = chips;
    });

    $$('.send-btn').forEach((btn) => {
      btn.disabled = state.chat.loading;
    });

    if (scroll) scrollChats();
  }

  function scrollChats() {
    [$('#chatBody'), $('#chatPageBody')].filter(Boolean).forEach((el) => {
      el.scrollTop = el.scrollHeight;
    });
  }

  function chatMessageHTML(m) {
    const isUser = m.role === 'user';
    const cards = (m.cards || []).map(chatCardHTML).join('');
    let pending = '';
    if (m.pendingId) {
      if (m.pendingDone !== undefined) {
        pending = `<div class="chat-confirm done">${m.pendingDone === 'ok' ? '✓ 已确认执行' : '已取消操作'}</div>`;
      } else if (m.pendingBusy) {
        pending = `<div class="chat-confirm">
          <button class="btn sm" disabled>取消</button>
          <button class="btn sm primary" disabled>处理中…</button>
        </div>`;
      } else {
        const editable = m.edit && (m.edit.kind === 'sale' || m.edit.kind === 'purchase');
        pending = `${editable ? `<div class="chat-edit-bar"><button class="btn sm" data-action="chat-edit" data-msg="${m.id}" data-pending="${esc(m.pendingId)}">${icon('edit')} 修改订单</button>${
          m.edited ? '<span class="msg-edited">已修改，待确认</span>' : ''
        }</div>` : ''}<div class="chat-confirm">
          <button class="btn sm" data-action="chat-confirm" data-msg="${m.id}" data-pending="${esc(m.pendingId)}" data-ok="0">取消</button>
          <button class="btn sm primary" data-action="chat-confirm" data-msg="${m.id}" data-pending="${esc(m.pendingId)}" data-ok="1">${icon('check')} 确认执行</button>
        </div>`;
      }
    }
    if (m.loading) {
      return `<div class="msg assistant loading"><div class="msg-avatar">${icon('spark')}</div><div class="msg-content"><div class="msg-bubble"><span class="typing"><i></i><i></i><i></i></span></div></div></div>`;
    }
    const engineBadge =
      !isUser && m.engine
        ? `<span class="msg-engine ${m.engine}" title="${m.engine === 'ai' ? '由接入的大模型理解并组织语言' : '由本机内置规则引擎处理'}">${
            m.engine === 'ai' ? icon('spark') : ''
          }${esc(m.engineLabel || (m.engine === 'ai' ? 'AI 模型' : '本地规则'))}</span>`
        : '';
    const fallback = m.fallbackReason
      ? `<div class="msg-fallback">大模型这次没接上（${esc(m.fallbackReason)}），本条已用本地规则处理。可在「系统设置 → AI 模型」检查配置。</div>`
      : '';
    const options = (m.options || []).length
      ? `<div class="chat-options">${(m.options || [])
          .map((o) => {
            const label = typeof o === 'string' ? o : o.label || o.prompt || '';
            const prompt = typeof o === 'string' ? o : o.prompt || o.label || '';
            return `<button type="button" class="chat-opt" data-action="quick-chat" data-prompt="${esc(prompt)}">${esc(label)}</button>`;
          })
          .join('')}</div>`
      : '';
    const entries = (m.entries || []).length
      ? `<div class="chat-entries">${(m.entries || [])
          .map(
            (e, i) => `<div class="chat-entry-item"><button type="button" class="chat-entry" data-action="chat-open-entry" data-msg="${m.id}" data-entry-index="${i}">${icon('edit')} ${esc(e.label || '打开录入表单')}</button>${
              e.note ? `<small>${esc(e.note)}</small>` : ''
            }</div>`
          )
          .join('')}</div>`
      : '';
    return `<div class="msg ${isUser ? 'user' : 'assistant'}">
      <div class="msg-avatar">${isUser ? '我' : icon('spark')}</div>
      <div class="msg-content">
        <div class="msg-bubble">${chatTextHTML(m.text)}</div>
        ${fallback}
        ${cards ? `<div class="msg-cards">${cards}</div>` : ''}
        ${entries}
        ${options}
        ${pending}
        <div class="msg-time">${engineBadge}${esc(m.time || '')}</div>
      </div>
    </div>`;
  }

  /** 气泡里的文字：转义后仅放行 b/strong/em/code/br 与换行 */
  function chatTextHTML(text) {
    return esc(String(text == null ? '' : text))
      .replace(/&lt;(\/?)(b|strong|em|code|br)\s*\/?&gt;/gi, '<$1$2>')
      .replace(/\n/g, '<br>');
  }

  function chatCardHTML(card) {
    if (!card || !card.type) return '';
    if (card.type === 'kpi') {
      const items = card.items || [];
      return `<div class="chat-card"><div class="chat-kpis">${items
        .map((k) => `<div><span>${esc(k.label)}</span><strong style="color:${toneColor(k.tone)}">${esc(k.value)}</strong></div>`)
        .join('')}</div></div>`;
    }
    if (card.type === 'table') {
      const cols = card.columns || [];
      const rows = card.rows || [];
      if (!rows.length) return `<div class="chat-card"><div class="cc-head"><strong>${esc(card.title || '数据')}</strong></div><div class="cc-empty">没有查到相关数据</div></div>`;
      return `<div class="chat-card">
        <div class="cc-head"><strong>${esc(card.title || '数据')}</strong><span>${rows.length} 条</span></div>
        <div style="overflow-x:auto">
          <table class="chat-table">
            <thead><tr>${cols.map((c) => `<th class="${c.align === 'right' ? 'r' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>
            <tbody>${rows
              .map(
                (row) => `<tr>${cols
                  .map((c) => {
                    const raw = Array.isArray(row) ? row[cols.indexOf(c)] : row[c.key];
                    const value = raw == null ? '' : raw;
                    return `<td class="${c.align === 'right' ? 'r' : ''}">${autoBadge(value)}</td>`;
                  })
                  .join('')}</tr>`
              )
              .join('')}</tbody>
          </table>
        </div>
      </div>`;
    }
    if (card.type === 'doc') {
      const fields = card.fields || [];
      const lines = card.lines || [];
      return `<div class="chat-card">
        <div class="cc-head"><strong>${esc(card.title || '单据')}</strong><span>${esc(card.subtitle || '')}</span></div>
        ${fields.length ? `<div class="chat-doc-fields">${fields.map(([label, value]) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}</div>` : ''}
        ${
          lines.length
            ? `<div class="chat-doc-lines">${lines
                .map(
                  (l) => `<div class="chat-doc-line"><span class="n">${esc(l.name)} ${esc(l.spec || '')}</span><span class="q">${qtyText(l.qty)} × ${money(l.price)}</span><span class="a">${money(l.amount)}</span></div>`
                )
                .join('')}</div>`
            : ''
        }
        <div class="chat-doc-total"><span>${esc(card.totalLabel || '合计')}</span><strong>${money(card.total)}</strong></div>
        ${card.note ? `<div class="cc-empty" style="text-align:left;border-top:1px solid #f1f3f9">${esc(card.note)}</div>` : ''}
      </div>`;
    }
    return '';
  }

  function toneColor(tone) {
    return { primary: 'var(--primary)', success: 'var(--green)', warning: 'var(--amber)', danger: 'var(--red)', teal: 'var(--teal)' }[tone] || 'var(--ink)';
  }

  function openChat() {
    const panel = $('#chatPanel');
    const scrim = $('.chat-scrim');
    if (!panel) return;
    panel.classList.add('open');
    if (scrim) scrim.classList.add('open');
    state.chat.open = true;
    renderChat(true);
    setTimeout(() => {
      const input = $('#chatInput');
      if (input) input.focus();
    }, 160);
  }

  function closeChat() {
    const panel = $('#chatPanel');
    const scrim = $('.chat-scrim');
    if (panel) panel.classList.remove('open');
    if (scrim) scrim.classList.remove('open');
    state.chat.open = false;
  }

  function clearChat() {
    state.chat.messages = [welcomeMessage()];
    state.chat.suggestions = CHAT_DEFAULT.slice();
    renderChat(true);
    toast('对话已清空');
  }

  async function sendChat(raw) {
    const text = String(raw || '').trim();
    if (!text || state.chat.loading) return;
    if (!state.chat.messages.length) state.chat.messages = [welcomeMessage()];
    state.chat.loading = true;
    pushChatMessage({ role: 'user', text });
    const loading = pushChatMessage({ role: 'assistant', loading: true });
    renderChat(true);

    try {
      // 带上最近几轮对话，让模型能接住「那家」「上回那张单」这类指代
      const history = state.chat.messages
        .filter((m) => !m.loading && m.text && (m.role === 'user' || m.role === 'assistant'))
        .slice(-12)
        .map((m) => ({ role: m.role, text: m.text }));
      const res = await api('/api/chat', { method: 'POST', body: { message: text, history } });
      const idx = state.chat.messages.indexOf(loading);
      const msg = {
        role: 'assistant',
        text: res.text || '已处理。',
        cards: res.cards || [],
        options: res.options || [],
        time: timeNow(),
        engine: res.engine || 'local',
        engineLabel: res.engineLabel || (res.engine === 'ai' ? 'AI 模型' : '本地规则'),
        model: res.model || '',
        fallbackReason: res.fallbackReason || '',
        confidence: res.confidence,
        edit: res.edit || null,
        entries: res.entries || [],
      };
      if (res.pendingId) msg.pendingId = res.pendingId;
      if (idx >= 0) state.chat.messages[idx] = { ...msg, id: loading.id };
      else pushChatMessage(msg);
      if (Array.isArray(res.suggestions) && res.suggestions.length) state.chat.suggestions = res.suggestions;
      if (res.refresh) await refreshData();
    } catch (err) {
      const idx = state.chat.messages.indexOf(loading);
      if (idx >= 0) state.chat.messages[idx] = { id: loading.id, role: 'assistant', text: `抱歉，操作没有完成：${err.message}`, time: timeNow(), engine: 'local', engineLabel: '本地规则' };
      toast(err.message, 'error');
    } finally {
      state.chat.loading = false;
      renderChat(true);
    }
  }

  async function confirmChat(msgId, pendingId, ok) {
    const msg = state.chat.messages.find((m) => m.id === msgId);
    if (!msg || msg.pendingDone !== undefined || msg.pendingBusy) return;
    msg.pendingBusy = true;
    renderChat(true);
    try {
      const res = await api('/api/chat/confirm', { method: 'POST', body: { pendingId, ok } });
      msg.pendingDone = ok ? 'ok' : 'cancel';
      pushChatMessage({
        role: 'assistant',
        text: res.text || (ok ? '已执行。' : '已取消。'),
        cards: res.cards || [],
        engine: res.engine || 'local',
        engineLabel: res.engineLabel || '本地执行',
      });
      if (Array.isArray(res.suggestions) && res.suggestions.length) state.chat.suggestions = res.suggestions;
      if (res.refresh) await refreshData();
    } catch (err) {
      toast(err.message, 'error');
      pushChatMessage({ role: 'assistant', text: `执行失败：${err.message}` });
    } finally {
      msg.pendingBusy = false;
      renderChat(true);
    }
  }



  /** v2.3.2：AI 说「新增客户/商品」时，直接给出可点开的录入表单 */
  function openChatEntry(msgId, index) {
    const msg = state.chat.messages.find((m) => m.id === msgId);
    const entry = msg && Array.isArray(msg.entries) ? msg.entries[Number(index)] : null;
    if (!entry) return;
    closeChat();
    if (entry.kind === 'partner') openPartnerForm(null, { prefill: entry.payload || {} });
    else if (entry.kind === 'item') openItemForm(null, { prefill: entry.payload || {} });
    else toast('暂不支持这类录入入口', 'error');
  }

  /** v2.3.2：AI 预览行编辑（型号/数量/单价可改） */
  function chatEditRowHTML(kind, line) {
    const item = (state.data.items || []).find((i) => i.id === line.itemId);
    const fallback = kind === 'purchase' ? (item && item.purchasePrice) || 0 : (item && item.salePrice) || 0;
    const price = line.price == null ? fallback : line.price;
    return `<div class="chat-edit-line" data-edit-line>
      <div class="cel-cell cel-item"><select name="itemId" required>${itemOptions(kind, line.itemId || '')}</select></div>
      <div class="cel-cell cel-spec"><input name="spec" value="${esc(line.spec || '')}" maxlength="120" placeholder="型号/规格"></div>
      <div class="cel-cell cel-qty"><input name="qty" type="number" step="0.001" min="0.001" value="${Number(line.qty) || 1}" required></div>
      <div class="cel-cell cel-price"><input name="price" type="number" step="0.01" min="0" value="${Number(price) || 0}" required></div>
      <div class="cel-cell cel-amount"><span class="cel-amount-text">—</span></div>
      <button type="button" class="icon-btn cel-del" data-action="chat-edit-del-row" title="删除此行">${icon('close')}</button>
    </div>`;
  }

  function chatEditRecalc(form) {
    if (!form) return;
    $$('[data-edit-line]', form).forEach((row) => {
      const q = Number(row.querySelector('[name="qty"]').value) || 0;
      const p = Number(row.querySelector('[name="price"]').value) || 0;
      const cell = row.querySelector('.cel-amount-text');
      if (cell) cell.textContent = money(roundMoney(q * p));
    });
  }

  function roundMoney(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function chatEditAddRow(el) {
    const form = el && el.closest ? el.closest('form') : $('#chatEditForm');
    if (!form) return;
    const sel = form.elements.newItem;
    const itemId = sel ? sel.value : '';
    if (!itemId) {
      toast('请先选择要添加的商品', 'error');
      return;
    }
    const kind = form.dataset.kind || 'sale';
    const item = (state.data.items || []).find((i) => i.id === itemId) || {};
    const holder = $('#chatEditLines', form);
    if (!holder) return;
    holder.insertAdjacentHTML('beforeend', chatEditRowHTML(kind, {
      itemId,
      spec: item.spec || '',
      qty: 1,
      price: kind === 'purchase' ? item.purchasePrice : item.salePrice,
    }));
    if (sel) sel.value = '';
    chatEditRecalc(form);
  }

  function chatEditDelRow(el) {
    const row = el && el.closest ? el.closest('[data-edit-line]') : null;
    const form = row ? row.closest('form') : $('#chatEditForm');
    if (!row || !form) return;
    if ($$('[data-edit-line]', form).length <= 1) {
      toast('至少保留一行商品明细', 'error');
      return;
    }
    row.remove();
    chatEditRecalc(form);
  }

  function openChatEdit(msgId, pendingId) {
    const msg = state.chat.messages.find((m) => m.id === msgId);
    const edit = msg && msg.edit;
    if (!edit || !msg.pendingId || msg.pendingDone !== undefined || msg.pendingBusy) return;
    const kind = edit.kind === 'purchase' ? 'purchase' : 'sale';
    const role = kind === 'purchase' ? 'supplier' : 'customer';
    const lines = Array.isArray(edit.lines) && edit.lines.length
      ? edit.lines
      : [{ itemId: '', spec: '', qty: 1, price: 0 }];
    const body = `
      <div class="chat-edit-grid">
        <label class="field"><span>${kind === 'purchase' ? '供应商' : '客户'}</span><select name="partnerId" required>${partnerOptions(role, edit.partnerId, false)}</select></label>
        <label class="field"><span>单据日期</span><input name="date" type="date" value="${esc(edit.date || '')}" required></label>
        <label class="field"><span>税率（%）</span><input name="taxRate" type="number" step="0.01" min="0" max="100" value="${Number(edit.taxRate) || 0}"></label>
        <label class="field"><span>计价方式</span><select name="priceMode">
          <option value="taxInclusive" ${edit.priceMode === 'taxExclusive' ? '' : 'selected'}>含税价（价税合计开单）</option>
          <option value="taxExclusive" ${edit.priceMode === 'taxExclusive' ? 'selected' : ''}>不含税价（另加税额）</option>
        </select></label>
        <label class="field span2"><span>备注</span><input name="remark" maxlength="200" value="${esc(edit.remark || '')}" placeholder="可不填"></label>
      </div>
      <div class="chat-edit-section">商品明细 <small>型号、数量、单价均可修改；AI 没认出的商品可手动补上</small></div>
      <div class="chat-edit-lines-head"><span>商品</span><span>型号 / 规格</span><span>数量</span><span>单价</span><span class="r">金额</span><span></span></div>
      <div id="chatEditLines">${lines.map((l) => chatEditRowHTML(kind, l)).join('')}</div>
      <div class="chat-edit-add"><select name="newItem">${itemOptions(kind)}</select><button type="button" class="btn sm" data-action="chat-edit-add-row">＋ 添加商品</button></div>`;
    openFormModal({
      title: '修改 AI 生成的订单',
      subtitle: '修改后只是更新预览，不会直接生成单据；确认无误再点「确认执行」',
      body,
      formAttrs: `id="chatEditForm" data-kind="${kind}"`,
      footer: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn primary" id="chatEditSave">保存修改</button>`,
    });
    const form = $('#chatEditForm');
    if (!form) return;
    chatEditRecalc(form);
    form.addEventListener('input', () => chatEditRecalc(form));
    form.addEventListener('change', (ev) => {
      if (ev.target && ev.target.name === 'itemId') {
        const opt = ev.target.selectedOptions ? ev.target.selectedOptions[0] : null;
        const price = opt && opt.dataset.price != null ? opt.dataset.price : '';
        const priceInput = ev.target.closest('[data-edit-line]').querySelector('[name="price"]');
        if (priceInput && price !== '') priceInput.value = price;
      }
      chatEditRecalc(form);
    });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const rows = $$('[data-edit-line]', form).map((row) => ({
        itemId: row.querySelector('[name="itemId"]').value,
        spec: row.querySelector('[name="spec"]').value,
        qty: Number(row.querySelector('[name="qty"]').value),
        price: Number(row.querySelector('[name="price"]').value),
      }));
      if (!rows.length || rows.some((r) => !r.itemId || !(r.qty > 0) || !(r.price >= 0))) {
        toast('请检查商品、数量和单价', 'error');
        return;
      }
      const patch = {
        partnerId: form.elements.partnerId.value,
        date: form.elements.date.value,
        taxRate: Number(form.elements.taxRate.value),
        priceMode: form.elements.priceMode.value,
        remark: form.elements.remark.value,
        lines: rows,
      };
      const save = $('#chatEditSave');
      if (save) save.disabled = true;
      try {
        const res = await api('/api/chat/pending', { method: 'POST', body: { pendingId, patch } });
        if (res.error) throw new Error(res.text || '修改失败');
        Object.assign(msg, {
          text: res.text || msg.text,
          cards: res.cards || msg.cards,
          edit: res.edit || edit,
          edited: true,
        });
        closeModal();
        renderChat(true);
        toast('订单已修改，确认无误后再执行');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        if (save) save.disabled = false;
      }
    };
  }

  function quickChat(prompt) {
    if (state.view !== 'chat') openChat();
    sendChat(prompt);
  }

  /* ------------------------------------------------------------
     交互动作
     ------------------------------------------------------------ */
  function handleFilter(el) {
    const group = el.dataset.group;
    const key = el.dataset.key;
    const value = el.dataset.value;
    if (!state.filters[group]) return;
    if (group === 'items' && key === 'mode') state.filters.items.mode = value;
    else state.filters[group][key] = value;
    render();
  }

  async function handleAction(el) {
    const action = el.dataset.action;
    switch (action) {
      case 'toggle-sidebar':
        document.body.classList.toggle('sidebar-open');
        break;
      case 'toggle-settings-nav':
        toggleSettingsNav();
        break;
      case 'head-menu': {
        if (document.body.dataset.tblDragMoved === '1') { delete document.body.dataset.tblDragMoved; break; }
        openHeadMenu(el);
        break;
      }
      case 'close-head-menu':
        closeHeadMenu();
        break;
      case 'head-sort': {
        const menu = el.closest('.head-menu');
        if (!menu) break;
        const view = menu.dataset.headView || '';
        const key = menu.dataset.headKey || '';
        if (!view || !key) break;
        state.sort[view] = { key, dir: Number(el.dataset.dir || 1) };
        closeHeadMenu();
        render();
        break;
      }
      case 'head-sort-clear': {
        const menu = el.closest('.head-menu');
        if (!menu) break;
        delete state.sort[menu.dataset.headView || ''];
        closeHeadMenu();
        render();
        break;
      }
      case 'head-hide': {
        const menu = el.closest('.head-menu');
        if (!menu) break;
        const view = menu.dataset.headView || '';
        const idx = Number(menu.dataset.headIdx || 0);
        const cfg = viewTableConfig(view);
        if (!cfg.hidden.map(Number).includes(idx)) cfg.hidden.push(idx);
        writeViewTableConfig(view, cfg);
        closeHeadMenu();
        render();
        toast('已隐藏该列，可在表格设置中恢复');
        break;
      }
      case 'head-reset-width': {
        const menu = el.closest('.head-menu');
        if (!menu) break;
        const view = menu.dataset.headView || '';
        const idx = Number(menu.dataset.headIdx || 0);
        const cfg = viewTableConfig(view);
        const col = tableColumns($(`#app table.tbl-config-table[data-table="${view}"]`))[idx];
        if (col) { delete cfg.widths[col.key]; writeViewTableConfig(view, cfg); }
        closeHeadMenu();
        render();
        toast('已恢复该列默认宽度');
        break;
      }
      case 'table-settings':
        closeHeadMenu();
        openTableSettings(el.dataset.view);
        break;
      case 'table-config-reset': {
        const view = el.dataset.view || (state.view === 'settings' ? '' : state.view);
        if (!view) break;
        writeViewTableConfig(view, { order: [], widths: {}, hidden: [], actions: defaultActionConfig(view) });
        closeModal();
        toast('已恢复默认表格布局');
        render();
        break;
      }
      case 'table-col-toggle': {
        const row = el.closest('.table-settings-row');
        const box = row && row.querySelector('input[name="col"]');
        if (box) { box.checked = !box.checked; el.textContent = box.checked ? '显示' : '隐藏'; }
        break;
      }
      case 'staff-role-new':
        openStaffRoleForm();
        break;
      case 'staff-role-edit':
        openStaffRoleForm(el.dataset.id);
        break;
      case 'staff-role-delete':
        deleteStaffRole(el.dataset.id);
        break;
      case 'staff-member-new':
        openStaffMemberForm();
        break;
      case 'staff-member-edit':
        openStaffMemberForm(el.dataset.id);
        break;
      case 'staff-member-delete':
        deleteStaffMember(el.dataset.id);
        break;
      case 'staff-join-approve':
        openJoinDecision(el.dataset.id);
        break;
      case 'staff-join-reject':
        rejectJoinRequest(el.dataset.id);
        break;
      case 'save-org-binding':
        saveOrgBinding();
        break;
      case 'switch-tenant':
        switchTenantTo(el.dataset.id);
        break;
      case 'bind-external':
        bindExternalAccount();
        break;
      case 'settings-nav':
        // 点父项：已展开则合上；未展开则展开并进入设置（事件委托已阻止默认跳转，这里手动导航）
        if (state.view === 'settings' && settingsNavIsOpen()) {
          toggleSettingsNav(false);
        } else {
          toggleSettingsNav(true);
          if (state.view !== 'settings' || state.settingsSection !== 'company') {
            location.hash = '#/settings/company';
          }
        }
        break;
      case 'toggle-order-fullscreen':
        if (state.view !== 'orders') break;
        document.body.classList.toggle('orders-fullscreen');
        render();
        break;
      case 'open-chat':
        openChat();
        break;
      case 'chat-open-entry':
        openChatEntry(el.dataset.msg, el.dataset.entryIndex);
        break;
      case 'goto-ai-settings':
        closeChat();
        if (location.hash === '#/settings/ai') syncTabFromHash();
        else location.hash = '#/settings/ai';
        break;
      case 'close-chat':
        closeChat();
        break;
      case 'clear-chat':
        clearChat();
        break;
      case 'quick-chat':
        quickChat(el.dataset.prompt || '');
        break;
      case 'chat-confirm':
        await confirmChat(el.dataset.msg, el.dataset.pending, el.dataset.ok === '1');
        break;
      case 'chat-edit':
        openChatEdit(el.dataset.msg, el.dataset.pending);
        break;
      case 'chat-edit-add-row':
        chatEditAddRow(el);
        break;
      case 'chat-edit-del-row':
        chatEditDelRow(el);
        break;
      case 'close-modal':
        closeModal();
        break;
      case 'filter':
        handleFilter(el);
        break;
      case 'metric-detail':
        openMetricDetail(el.dataset.metric);
        break;
      case 'metric-tab':
        openMetricDetail(el.dataset.metric, el.dataset.tab);
        break;
      case 'metric-open-list':
        openMetricList(el.dataset.metric, el.dataset.tab);
        break;
      case 'metric-doc':
        openMetricDoc(el.dataset.kind, el.dataset.id);
        break;
      case 'show-todos':
        showTodos();
        break;
      case 'new-doc':
        openDocForm(el.dataset.kind === 'purchase' ? 'purchase' : 'sale');
        break;
      case 'tax-burden-detail':
        openTaxBurdenDetail();
        break;
      case 'preview-contract-template':
        openContractTemplatePreview();
        break;
      case 'preview-quote-template':
        openQuoteTemplatePreview();
        break;
      case 'preview-delivery-template':
        openDeliveryTemplatePreview();
        break;
      case 'print-template-preview':
        printTemplatePreview();
        break;
      case 'print-quote-preview':
        printQuotePreview();
        break;
      case 'print-delivery-template-preview':
        printTemplatePreview();
        break;
      case 'print-quote':
        printQuote();
        break;
      case 'generate-quote': {
        const doc = (state.data.sales || []).find((d) => d.id === el.dataset.id);
        if (doc) openQuote(doc);
        break;
      }
      case 'generate-contract': {
        const doc = (state.data.sales || []).find((d) => d.id === el.dataset.id);
        if (doc) openContract(doc);
        break;
      }
      case 'print-delivery-note-doc': {
        const doc = (state.data.sales || []).find((d) => d.id === el.dataset.id);
        if (doc) openDeliveryNote(doc);
        break;
      }
      case 'print-delivery-note':
        printDeliveryNote();
        break;
      case 'merge-contracts':
        openMergeContracts();
        break;
      case 'merge-generate':
        generateMergedContract();
        break;
      case 'print-merged-contract':
        printContractDocs(state.mergedContract || [], state.contractNo || '');
        break;
      case 'recipient-autofill':
        autofillRecipient();
        break;
      case 'recipient-paste':
        openRecipientPasteForm();
        break;
      case 'recipient-manual':
        openRecipientManualForm();
        break;
      case 'recipient-history':
        toggleRecipientHistory(el);
        break;
      case 'recipient-save':
        saveCurrentRecipient();
        break;
      case 'pick-service-allocation':
        openServiceAllocationPicker(activeForm());
        break;
      case 'new-service-settlement':
        openServiceSettlementForm();
        break;
      case 'edit-service-settlement': {
        const rec = (state.data.serviceSettlements || []).find((x) => x.id === el.dataset.id);
        if (rec) openServiceSettlementForm(rec);
        break;
      }
      case 'delete-service-settlement':
        await deleteServiceSettlement(el.dataset.id);
        break;
      case 'new-month-settlement':
        openMonthSettlementForm(el.dataset.month || '');
        break;
      case 'view-month-settlement':
        openMonthSettlementDetail(el.dataset.id);
        break;
      case 'edit-month-tax':
        openMonthTaxForm(el.dataset.id);
        break;
      case 'delete-month-settlement':
        await deleteMonthSettlement(el.dataset.id);
        break;
      case 'print-contract':
        printContract(el.dataset.id);
        break;
      case 'contract-edit-toggle': {
        const cur = state.contractEditor;
        if (!cur) break;
        cur.editing = !cur.editing;
        if (!cur.editing) saveContractDraft();
        updateContractEditBar();
        if (cur.editing) {
          const preview = $('#modalRoot .contract-preview');
          if (preview) preview.focus();
          toast('编辑已开启：点击合同文字或表格单元格即可修改');
        } else {
          toast(cur.dirty ? '修改已保留，打印将使用修改后的内容' : '已退出编辑，合同为原始内容');
        }
        break;
      }
      case 'contract-info-toggle': {
        const panel = $('#contractInfoPanel');
        if (panel) panel.classList.toggle('open');
        const body = panel && panel.querySelector('.ci-body');
        if (body) body.hidden = !body.hidden;
        break;
      }
      case 'contract-info-fill':
        fillContractInfoFromData();
        break;
      case 'contract-info-save':
        saveContractInfo().catch((err) => toast(err.message || '保存失败', 'error'));
        break;
      case 'contract-edit-reset': {
        const cur = state.contractEditor;
        if (!cur) break;
        if (cur.dirty && !(await confirmDialog({
          title: '恢复初始合同内容',
          message: '将放弃本次对合同内容的所有修改，恢复为模板生成的原始内容。账套数据与合同模板不受影响。',
          confirmText: '恢复初始',
          danger: true,
        }))) break;
        clearTimeout(cur.saveTimer);
        contractDrafts.delete(cur.key);
        cur.dirty = false;
        cur.editing = false;
        const preview = $('#modalRoot .contract-preview');
        if (preview) preview.innerHTML = contractInner(cur.base);
        updateContractEditBar();
        toast('已恢复初始合同内容');
        break;
      }
      case 'export-contract-html':
        exportContractFile();
        break;
      case 'download-contract-pdf':
        downloadCurrentContractPdf();
        break;
      case 'logo-crop-confirm':
        confirmLogoCrop();
        break;
      case 'clear-contract-logo':
        clearContractLogo();
        break;
      case 'reset-contract-template': {
        const kind = el.dataset.kind || state.contractLayoutKind || 'contract';
        state.contractBlocksDraft = { ...(state.contractBlocksDraft || {}), [kind]: defaultContractBlocks(kind) };
        state.data.settings[kind === 'contract' ? 'contractBlocks' : kind === 'quote' ? 'quoteBlocks' : 'deliveryBlocks'] = defaultContractBlocks(kind);
        toast('已恢复默认排版，点击保存设置后生效');
        render();
        break;
      }
      case 'open-contract-layout':
        renderContractLayoutEditor(el.dataset.kind || 'contract');
        break;
      case 'cb-add': {
        const blocks = readContractLayoutRows();
        const type = el.dataset.type;
        if (!CONTRACT_BLOCK_TYPES[type]) break;
        blocks.push({ type, text: type === 'section' ? '新章节标题' : type === 'title' ? '购 销 合 同' : type === 'no' ? '合同编号：{{contractNo}}' : type === 'invoice' ? '开票信息（甲乙双方）' : type === 'footer' ? '{{company}}' : type === 'intro' ? '说明文字' : type === 'paragraph' ? '1、新条款内容' : '' });
        state.contractBlocksDraft = blocks;
        renderContractLayoutEditor(state.contractLayoutKind || 'contract');
        break;
      }
      case 'cb-remove': {
        const blocks = readContractLayoutRows();
        const idx = Number(el.dataset.idx);
        if (blocks[idx]) blocks.splice(idx, 1);
        state.contractBlocksDraft = blocks;
        renderContractLayoutEditor(state.contractLayoutKind || 'contract');
        break;
      }
      case 'cb-move': {
        const blocks = readContractLayoutRows();
        const idx = Number(el.dataset.idx);
        const to = idx + Number(el.dataset.dir || 0);
        if (blocks[idx] && to >= 0 && to < blocks.length) {
          const tmp = blocks[idx]; blocks[idx] = blocks[to]; blocks[to] = tmp;
        }
        state.contractBlocksDraft = blocks;
        renderContractLayoutEditor(state.contractLayoutKind || 'contract');
        break;
      }
      case 'cb-field': {
        const target = cbLastInput && cbLastInput.isConnected ? cbLastInput : $('#contractLayoutRows .cb-text');
        if (!target) break;
        const token = el.dataset.field || '';
        const start = target.selectionStart != null ? target.selectionStart : target.value.length;
        const end = target.selectionEnd != null ? target.selectionEnd : start;
        target.value = target.value.slice(0, start) + token + target.value.slice(end);
        target.focus();
        const pos = start + token.length;
        try { target.setSelectionRange(pos, pos); } catch (e) {}
        refreshContractLayoutPreview();
        break;
      }
      case 'cb-refresh':
        refreshContractLayoutPreview();
        break;
      case 'cb-reset':
        state.contractBlocksDraft = defaultContractBlocks(state.contractLayoutKind || 'contract');
        renderContractLayoutEditor(state.contractLayoutKind || 'contract');
        toast('已恢复默认模块，点击「保存排版」生效');
        break;
      case 'cb-save':
        saveContractLayout().catch((err) => toast(err.message || '保存失败', 'error'));
        break;
      case 'sort-table': {
        const view = el.dataset.view;
        const key = el.dataset.key;
        const cur = state.sort[view];
        state.sort[view] = { key, dir: cur && cur.key === key ? -cur.dir : 1 };
        render();
        break;
      }
      case 'quick-add-partner':
        openQuickPartner(el.dataset.role || 'customer');
        break;
      case 'close-quick-partner':
        document.querySelector('.quick-partner-overlay')?.remove();
        break;
      case 'save-settings':
        saveSettings(el.closest('form')).catch((err) => toast(err.message || '保存失败', 'error'));
        break;
      case 'ai-test': {
        const f = $('#settingsForm');
        if (el) el.disabled = true;
        try {
          const body = {
            provider: f && f.elements.provider ? f.elements.provider.value : undefined,
            baseUrl: f && f.elements.baseUrl ? f.elements.baseUrl.value.trim() : undefined,
            model: f && f.elements.model ? f.elements.model.value.trim() : undefined,
            timeout: f && f.elements.timeout ? n(f.elements.timeout.value) : undefined,
          };
          const key = f && f.elements.apiKey ? f.elements.apiKey.value.trim() : '';
          if (key) body.apiKey = key;
          const r = await api('/api/ai/test', { method: 'POST', body });
          toast(`连接成功：${r.model || '模型'}，耗时 ${r.latency}ms`);
          loadAiCallLogs();
        } catch (err) {
          toast(err.message || '连接失败', 'error');
          loadAiCallLogs();
        } finally {
          if (el && el.isConnected) el.disabled = false;
        }
        break;
      }
      case 'ai-logs-refresh':
        loadAiCallLogs();
        break;
      case 'wecom-test': {
        const f = $('#settingsForm');
        if (el) el.disabled = true;
        try {
          const body = { webhook: f && f.elements.webhook ? f.elements.webhook.value.trim() : '' };
          const r = await api('/api/wecom/test', { method: 'POST', body });
          toast(`已发送到企业微信（${r.latency}ms），请查看群消息`);
        } catch (err) {
          toast(err.message || '发送失败', 'error');
        } finally {
          if (el && el.isConnected) el.disabled = false;
        }
        break;
      }
      case 'bot-gen-token': {
        const form = el.closest('form');
        const input = form && form.elements.token;
        if (!input) break;
        input.value = genBotToken();
        toast('已生成随机 Token，保存后复制到企微/飞书后台');
        break;
      }
      case 'bot-tab': {
        const scope = el.closest('form') || document;
        scope.querySelectorAll('[data-bot-panel]').forEach((p) => {
          p.hidden = p.dataset.botPanel !== el.dataset.tab;
        });
        scope.querySelectorAll('.bot-tab').forEach((b) => b.classList.toggle('on', b === el));
        break;
      }
      case 'bot-test': {
        if (el) el.disabled = true;
        try {
          const r = await api('/api/bot/test', { method: 'POST', body: {} });
          toast(`接入正常：${String(r.text || '').slice(0, 80)}`);
        } catch (err) {
          toast(err.message || '测试失败', 'error');
        } finally {
          if (el && el.isConnected) el.disabled = false;
        }
        break;
      }
      case 'new-fund-account':
        openFundAccountForm();
        break;
      case 'edit-fund-account': {
        const acc = masterFundAccounts().find((a) => a.id === el.dataset.id);
        if (acc) openFundAccountForm(acc);
        break;
      }
      case 'delete-fund-account':
        await deleteFundAccountFlow(el.dataset.id);
        break;
      case 'import-legacy-accounts':
        await importLegacyAccounts();
        break;
      case 'new-warehouse':
        openWarehouseForm();
        break;
      case 'edit-warehouse': {
        const wh = (state.data.warehouses || []).find((w) => w.id === el.dataset.id);
        if (wh) openWarehouseForm(wh);
        break;
      }
      case 'delete-warehouse':
        await deleteWarehouseFlow(el.dataset.id);
        break;
      case 'tab-switch':
        // v2.4.3：重进当前标签也恢复默认筛选（含日期），显示全部数据
        if (el.dataset.id === state.activeTabId) {
          state.filters = JSON.parse(JSON.stringify(DEFAULT_FILTERS));
          render();
        } else {
          await switchTab(el.dataset.id);
        }
        break;
      case 'tab-close':
        await closeTab(el.dataset.id);
        break;
      case 'tab-home':
        syncTabFromHashTo('dashboard', 'company');
        break;
      case 'close-tab-form':
        closeTabForm();
        break;
      case 'wechat-bind': {
        if (!state.isWechat) {
          toast('请先在微信中打开本系统，再绑定微信', 'error');
          break;
        }
        try {
          const r = await api('/api/auth/wechat/bind-start', { method: 'POST', body: {} });
          if (r && r.url) location.href = r.url;
          else toast('暂时无法发起微信授权，请稍后重试', 'error');
        } catch (err) {
          toast(err.message || '发起微信绑定失败', 'error');
        }
        break;
      }
      case 'wechat-unbind': {
        const ok = await confirmDialog({
          title: '解除微信绑定',
          message: '解除后，这台微信将不能再直接登录本账号，需要用账号密码登录。确定解除吗？',
          confirmText: '解除绑定',
          danger: true,
        });
        if (!ok) break;
        try {
          await api('/api/auth/wechat/unbind', { method: 'POST', body: {} });
          toast('已解除微信绑定');
          loadWechatBinding();
        } catch (err) {
          toast(err.message || '解除绑定失败', 'error');
        }
        break;
      }
      case 'email-change':
        openEmailBindForm();
        break;
      case 'email-unbind': {
        const ok = await confirmDialog({
          title: '解除邮箱绑定',
          message: '解除后将无法用邮箱自助找回密码，忘记密码只能联系公司管理员。确定解除吗？',
          confirmText: '解除绑定',
          danger: true,
        });
        if (!ok) break;
        try {
          await api('/api/account/email', { method: 'DELETE', body: {} });
          state.accountEmail = '';
          toast('已解除邮箱绑定');
          loadAccountEmail();
        } catch (err) {
          toast(err.message || '解除绑定失败', 'error');
        }
        break;
      }
      case 'toggle-user-menu':
        toggleUserMenu();
        break;
      case 'lock-screen':
        lockScreen();
        break;
      case 'unlock-screen':
        unlockScreen();
        break;
      case 'logout':
        logout();
        break;
      case 'copy-contact':
        copyText(el.dataset.copy || '');
        break;
      case 'wiz-next':
        wizNext();
        break;
      case 'wiz-prev':
        wizPrev();
        break;
      case 'reg-back':
        showLogin();
        break;
      case 'reg-submit':
        await submitRegister();
        break;
      case 'wiz-finish':
        wizFinish();
        break;
      case 'trend-range':
        state.trendRange = el.dataset.value || 'month';
        render();
        break;
      case 'trend-bar': {
        const tip = $('#chartTip');
        if (tip) {
          const sales = n(el.dataset.sales);
          const purchases = n(el.dataset.purchases);
          const label = el.dataset.label || '';
          tip.innerHTML = `<strong>${esc(label)}</strong>　销售额 <b>${money(sales)}</b>　采购额 <b>${money(purchases)}</b>`;
          tip.classList.add('show');
        }
        break;
      }
      case 'new-order':
        openDocForm('order');
        break;
      case 'view-order': {
        const order = (state.data.orders || []).find((o) => o.id === el.dataset.id);
        if (order) openOrder(order);
        break;
      }
      case 'convert-purchase':
        await convertPurchaseToSale(el.dataset.id);
        break;
      case 'convert-order':
        await convertOrder(el.dataset.id);
        break;
      case 'delete-order':
        await deleteOrder(el.dataset.id);
        break;
      case 'edit-invoice': {
        const inv = state.data.invoices.find((x) => x.id === el.dataset.id);
        if (inv) {
          closeModal();
          openInvoiceForm(inv.type, inv.partnerId, null, inv);
        }
        break;
      }
      case 'col-filter':
        toggleColFilterMenu(el);
        break;
      case 'reset-col-filter':
      case 'clear-col-filter':
        clearColFilter(el.dataset.group, el.dataset.key);
        break;
      case 'apply-col-filter-range': {
        const g = el.dataset.group;
        const spec = colFilterSpec(g, el.dataset.key);
        const menu = el.closest('.col-filter-menu');
        if (state.filters[g] && menu && spec.type === 'range') {
          spec.fields.forEach((field) => {
            const input = menu.querySelector(`[data-cfm-input][data-field="${field}"]`);
            if (input) state.filters[g][field] = input.value;
          });
          closeColFilterMenu();
          render();
        }
        break;
      }
      case 'page-go': {
        if (el.disabled) break;
        state.page[el.dataset.view] = Number(el.dataset.page) || 1;
        render();
        const wrap = $('.content');
        if (wrap && wrap.scrollTo) wrap.scrollTo({ top: 0, behavior: 'smooth' });
        break;
      }
      case 'open-alloc-bill': {
        const bill = findDoc(el.dataset.kind, el.dataset.id);
        if (!bill) { toast('关联单据已不存在', 'error'); break; }
        openDoc(el.dataset.kind, el.dataset.id);
        break;
      }
      case 'edit-doc': {
        const kind = el.dataset.kind;
        if (kind === 'order') {
          const order = (state.data.orders || []).find((x) => x.id === el.dataset.id);
          if (order) { closeModal(); openDocForm('order', order); }
          break;
        }
        const dk = kind === 'purchase' ? 'purchase' : 'sale';
        const doc = findDoc(dk, el.dataset.id);
        if (doc) { closeModal(); openDocForm(dk, doc); }
        break;
      }
      case 'edit-pricing': {
        const kind = el.dataset.kind;
        let doc = findDoc(kind, el.dataset.id);
        if (!doc && kind === 'order') doc = (state.data.orders || []).find((x) => x.id === el.dataset.id);
        if (doc) { closeModal(); openPricingForm(kind, doc); }
        break;
      }
      case 'row-more': {
        const menu = el.parentElement && el.parentElement.querySelector('.row-more-menu');
        const willOpen = menu && menu.hidden;
        $$('.row-more-menu').forEach((m) => { m.hidden = true; });
        if (menu) menu.hidden = !willOpen;
        el.classList.toggle('on', !!willOpen);
        break;
      }
      case 'release-ok': {
        try { localStorage.setItem(VERSION_SEEN_KEY, (state.versionInfo || {}).version || ''); } catch (_) {}
        closeModal();
        break;
      }
      case 'release-snooze': {
        try { localStorage.setItem(VERSION_SNOOZE_KEY, (state.versionInfo || {}).version || ''); } catch (_) {}
        closeModal();
        break;
      }
      case 'version-history': {
        openVersionHistory();
        break;
      }
      case 'vh-collapse-all': {
        $$('#modalRoot .vh-item').forEach((item) => { item.open = false; });
        break;
      }
      case 'toggle-doc-lines': {
        const kind = el.dataset.kind;
        const id = el.dataset.id;
        const key = docKey(kind, id);
        const row = el.closest('tr');
        const detail = row && row.nextElementSibling && row.nextElementSibling.classList.contains('doc-detail-row')
          ? row.nextElementSibling : null;
        if (state.expandedDocs.has(key)) {
          state.expandedDocs.delete(key);
          el.textContent = '查看明细';
          el.classList.remove('open');
          if (detail) {
            clearTimeout(detail._closeTimer);
            detail.classList.remove('show');
            detail._closeTimer = setTimeout(() => detail.remove(), 380);
          }
        } else {
          state.expandedDocs.add(key);
          el.textContent = '收起明细';
          el.classList.add('open');
          const doc = findDoc(kind, id);
          if (doc && row) {
            if (detail) {
              clearTimeout(detail._closeTimer);
              detail.classList.add('show');
            } else {
              row.insertAdjacentHTML('afterend', docDetailHTML(kind, doc));
              const fresh = row.nextElementSibling;
              requestAnimationFrame(() => requestAnimationFrame(() => fresh && fresh.classList.add('show')));
            }
          }
        }
        break;
      }
      case 'reset-doc-filters': {
        const group = el.dataset.group;
        if (state.filters[group]) {
          Object.assign(state.filters[group], { status: [], q: '', from: '', to: '', amountMin: '', amountMax: '', payStatus: [], invoiceStatus: [] });
          render();
        }
        break;
      }
      case 'partner-filter-toggle': {
        const wrap = el.closest('.partner-filter');
        if (!wrap) break;
        const menu = wrap.querySelector('.partner-filter-menu');
        if (menu && !menu.hidden) { closePartnerFilterMenus(); break; }
        closePartnerFilterMenus();
        menu.hidden = false;
        const inp = menu.querySelector('[data-partner-search]');
        if (inp) setTimeout(() => inp.focus(), 0);
        break;
      }
      case 'partner-filter-pick': {
        const group = el.dataset.group;
        if (state.filters[group]) {
          state.filters[group].partner = el.dataset.id || '';
          state.filters[group].q = '';
        }
        closePartnerFilterMenus();
        render();
        break;
      }
      case 'view-doc':
        openDoc(el.dataset.kind, el.dataset.id);
        break;
      case 'bill-detail':
        openDoc(el.dataset.kind, el.dataset.id, true);
        break;
      case 'bulk-toggle': {
        const key = bulkKey(el.dataset.kind, el.dataset.id);
        if (state.bulk.has(key)) state.bulk.delete(key);
        else state.bulk.add(key);
        render();
        break;
      }
      case 'bulk-all': {
        const kind = el.dataset.kind;
        const ids = bulkListIds(kind);
        const allSelected = ids.length && ids.every((id) => state.bulk.has(bulkKey(kind, id)));
        if (allSelected) ids.forEach((id) => state.bulk.delete(bulkKey(kind, id)));
        else ids.forEach((id) => state.bulk.add(bulkKey(kind, id)));
        render();
        break;
      }
      case 'bulk-clear':
        state.bulk = new Set();
        render();
        break;
      case 'doc-fund': {
        const isP = el.dataset.kind === 'purchase';
        const id = el.dataset.id;
        const doc = (isP ? state.data.purchases : state.data.sales).find((d) => d.id === id);
        if (!doc) break;
        const directId = isP ? doc.supplierId : doc.customerId;
        const name = isP ? doc.supplierName : doc.customerName;
        const byName = directId ? '' : ((state.data.partners || []).find((p) => p.name === name) || {}).id || '';
        openReceiptForm(isP ? 'payment' : 'receipt', {
          partnerId: directId || byName,
          billIds: [id],
          sourceNo: doc.no,
          sourceDate: doc.date,
          remark: `对应${isP ? '进货' : '出库'}单 ${doc.no}`,
        });
        break;
      }
      case 'bulk-op':
        await runBulkOp(el.dataset.op);
        break;
      case 'approve-doc':
        await approveDoc(el.dataset.kind, el.dataset.id);
        break;
      case 'unapprove-doc':
        await unapproveDocUI(el.dataset.kind, el.dataset.id);
        break;
      case 'trace-doc':
        await openTraceDoc(el.dataset.kind, el.dataset.id);
        break;
      case 'trace-jump': {
        const jumpKind = el.dataset.jumpKind;
        const jumpId = el.dataset.jumpId;
        closeModal();
        if (jumpKind === 'purchase' || jumpKind === 'sale') openDoc(jumpKind, jumpId);
        else if (jumpKind === 'order') {
          const o = (state.data.orders || []).find((x) => x.id === jumpId);
          if (o) openOrder(o);
        }
        else if (jumpKind === 'invoice') openInvoice(jumpId);
        else if (jumpKind === 'receipt' || jumpKind === 'payment') openReceipt(jumpKind, jumpId);
        else if (jumpKind === 'settlement') { location.hash = '#/serviceSettlements'; setTimeout(() => render(), 50); }
        break;
      }
      case 'delete-doc':
        await deleteDoc(el.dataset.kind, el.dataset.id);
        break;
      case 'confirm-convert-purchase':
        await confirmConvertPurchase(el.dataset.id);
        break;
      case 'open-prepay-allocate':
        openPrepayAllocate(el.dataset.id);
        break;
      case 'save-prepay-allocate':
        await savePrepayAllocate(el.dataset.id);
        break;
      case 'delete-fund-doc':
        await deleteFundDoc(el.dataset.kind, el.dataset.id);
        break;
      case 'delete-invoice':
        await deleteInvoiceDoc(el.dataset.id);
        break;
      case 'new-receipt':
        openReceiptForm(el.dataset.kind === 'payment' ? 'payment' : 'receipt');
        break;
      case 'edit-fund-doc': {
        const kind = el.dataset.kind === 'receipt' ? 'receipt' : 'payment';
        const list = kind === 'receipt' ? state.data.receipts : state.data.payments;
        const doc = list.find((x) => x.id === el.dataset.id);
        if (!doc) { toast('单据不存在', 'error'); break; }
        closeModal();
        openReceiptForm(kind, {
          editDoc: doc,
          partnerId: doc.partnerId,
          date: doc.date,
          amount: doc.amount,
          remark: doc.remark || '',
          billIds: (doc.allocations || []).map((a) => a.billId),
        });
        break;
      }
      case 'view-receipt':
        openReceipt(el.dataset.kind, el.dataset.id);
        break;
      case 'new-invoice':
        openInvoiceForm(state.filters.invoices.type);
        break;
      case 'ocr-invoices':
        pickInvoiceFiles();
        break;
      case 'ocr-remove':
        removeOcrRow(Number(el.dataset.idx));
        break;
      case 'ocr-import':
        await importOcrInvoices();
        break;
      case 'reset-invoice-filter':
        state.filters.invoices = {
          ...state.filters.invoices,
          q: '', no: '', partner: '', bill: '', from: '', to: '',
          amountMin: '', amountMax: '', taxMin: '', taxMax: '', openMin: '', openMax: '', status: 'all',
        };
        render();
        break;
      case 'invoice-doc': {
        const kind = el.dataset.kind;
        const doc = findDoc(kind, el.dataset.id);
        if (doc) {
          openInvoiceForm(kind === 'sale' ? 'sales' : 'purchase', kind === 'sale' ? doc.customerId : doc.supplierId, doc);
        }
        break;
      }
      case 'view-invoice':
        openInvoice(el.dataset.id);
        break;
      case 'new-item':
        openItemForm();
        break;
      case 'open-import':
        openImportModal(el.dataset.kind || 'partners');
        break;
      case 'backup-now':
        await backupNow();
        break;
      case 'restore-backup':
        await restoreBackup(el.dataset.name, el.dataset.at);
        break;
      case 'pick-backup-file': {
        const input = $('#backupUploadFile');
        if (input) input.click();
        break;
      }
      case 'cancel-backup-upload':
        state.backupUpload = null;
        renderBackupUploadArea();
        break;
      case 'upload-backup':
        await uploadBackup();
        break;
      case 'export-backup':
        exportBackup();
        break;
      case 'edit-item': {
        const item = state.data.items.find((i) => i.id === el.dataset.id);
        if (item) openItemForm(item);
        break;
      }
      case 'adjust-stock': {
        const item = el.dataset.id ? state.data.items.find((i) => i.id === el.dataset.id) : null;
        openAdjustForm(item);
        break;
      }
      case 'new-partner':
        openPartnerForm();
        break;
      case 'edit-partner': {
        const partner = state.data.partners.find((p) => p.id === el.dataset.id);
        if (partner) openPartnerForm(partner);
        break;
      }
      case 'delete-partner':
        await deletePartnerFlow(el.dataset.id);
        break;
      case 'parse-partner-text':
        parsePartnerQuick();
        break;
      case 'quick-add-item': {
        const box = el.closest('.picker');
        if (box) {
          const inp = box.querySelector('[data-picker-input]');
          if (inp) closePicker(inp);
        }
        quickAddItemFromDoc(el.dataset.kind || 'sale', el.closest('tr'));
        break;
      }
      case 'add-doc-line':
        addDocLine(el.dataset.kind);
        break;
      case 'insert-doc-line': {
        const f = el.closest('form');
        addDocLine(el.dataset.kind || (f && f.dataset.kind) || 'sale', el.closest('tr'));
        break;
      }
      case 'edit-line-sn':
        openLineSnEditor(el);
        break;
      case 'save-line-sn':
        await saveLineSn();
        break;
      case 'sn-select-all': {
        const layer = el.closest('.modal-layer') || $('#modalRoot');
        const boxes = $$('[data-sn-pick]', layer).filter((b) => !b.closest('.sn-item')?.hidden);
        const allOn = boxes.length > 0 && boxes.every((b) => b.checked);
        boxes.forEach((b) => { b.checked = !allOn; });
        const cnt = $('[data-sn-count]', layer);
        if (cnt) cnt.textContent = $$('[data-sn-pick]:checked', layer).length;
        break;
      }
      case 'remove-line': {
        const tr = el.closest('tr');
        const form = el.closest('form');
        if (tr) tr.remove();
        recalcDocTotal(form);
        break;
      }
      case 'todo-open':
        if (el.dataset.kind === 'purchase') openDoc('purchase', el.dataset.id);
        else openDoc('sale', el.dataset.id);
        break;
      case 'todo-approve':
        await approveDoc(el.dataset.kind === 'purchase' ? 'purchase' : 'sale', el.dataset.id);
        break;
      case 'todo-invoice': {
        const sale = state.data.sales.find((s) => s.id === el.dataset.id);
        if (sale) openInvoiceForm('sales', sale.customerId, sale);
        break;
      }
      case 'todo-settle': {
        const sale = state.data.sales.find((s) => s.id === el.dataset.id);
        if (sale) openReceiptForm('receipt', { partnerId: sale.customerId, billId: sale.id, amount: sale.outstanding });
        break;
      }
      default:
        break;
    }
  }

  function bindGlobal() {
    bindContractLayoutInput();
    // v1.9.2 表单脏标记：表单内有输入即标记未保存，提交/关闭后清除
    document.addEventListener('input', (e) => {
      if (e.target && e.target.closest && e.target.closest('#modalRoot form[data-form]')) state.formDirty = true;
    }, true);
    document.addEventListener('change', (e) => {
      if (e.target && e.target.closest && e.target.closest('#modalRoot form[data-form]')) state.formDirty = true;
    }, true);
    // 备份文件拖放上传
    document.addEventListener('dragover', (e) => {
      const zone = e.target && e.target.closest ? e.target.closest('#backupDrop') : null;
      if (!zone) return;
      e.preventDefault();
      zone.classList.add('dragover');
    });
    document.addEventListener('dragleave', (e) => {
      const zone = e.target && e.target.closest ? e.target.closest('#backupDrop') : null;
      if (!zone || zone.contains(e.relatedTarget)) return;
      zone.classList.remove('dragover');
    });
    document.addEventListener('drop', (e) => {
      const zone = e.target && e.target.closest ? e.target.closest('#backupDrop') : null;
      if (!zone) return;
      e.preventDefault();
      zone.classList.remove('dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) readBackupFile(file).catch((err) => toast(err.message || '备份文件读取失败', 'error'));
    });

    // 柱形图：提示框跟随鼠标
    document.addEventListener('mousemove', (e) => {
      const bar = e.target && e.target.closest ? e.target.closest('.chart-bar') : null;
      if (!bar) return hideChartFloatTip();
      showChartFloatTip(bar, e);
    });
    window.addEventListener('scroll', hideChartFloatTip, true);
    window.addEventListener('blur', hideChartFloatTip);
    window.addEventListener('scroll', closeColFilterMenu, true);
    window.addEventListener('resize', closeColFilterMenu);

    document.addEventListener('click', (e) => {
      // 日期框：点击任意位置即弹出日期选择菜单
      const dateEl = e.target && e.target.closest && e.target.closest('input[type="date"]');
      if (dateEl && !dateEl.disabled && typeof dateEl.showPicker === 'function') {
        try { dateEl.showPicker(); } catch (_) { /* 浏览器不支持时保持原生行为 */ }
      }
      // 客户筛选下拉：点击外部收起
      const inPartnerFilter = e.target && e.target.closest && e.target.closest('.partner-filter');
      if (!inPartnerFilter) closePartnerFilterMenus();
      // 操作人菜单：点击菜单内外都及时收起
      const inUserArea = e.target && e.target.closest && e.target.closest('.user-area');
      if (!inUserArea) closeUserMenu();
      const inMenu = e.target && e.target.closest && e.target.closest('.col-filter-menu, .head-menu');
      const onHead = e.target && e.target.closest && e.target.closest('[data-action="head-menu"]');
      const onFilterBtn = e.target && e.target.closest && e.target.closest('.th-filter');
      if (!inMenu && !onFilterBtn && !onHead) closeColFilterMenu();
      // 收件地址历史菜单：点击外部或历史按钮以外区域关闭
      const rhItem = e.target.closest && e.target.closest('.recipient-history-item');
      const rhBtn = e.target.closest && e.target.closest('[data-action="recipient-history"]');
      const rhMenu = e.target.closest && e.target.closest('.recipient-history-menu');
      if (!rhItem && !rhBtn && !rhMenu) {
        $$('.recipient-history-menu:not([hidden])').forEach((m) => { m.hidden = true; });
      }
      const pickerOption = e.target.closest('[data-picker-option]');
      if (pickerOption) {
        const box = pickerOption.closest('.picker');
        const input = box && box.querySelector('[data-picker-input]');
        const item = input && pickerMatchItems(input).find((x) => x.id === pickerOption.dataset.id);
        if (input && item) {
          setPickerItem(input, item);
          input.focus();
        }
        return;
      }
      const pickerClear = e.target.closest('[data-picker-clear]');
      if (pickerClear) {
        const box = pickerClear.closest('.picker');
        const input = box && box.querySelector('[data-picker-input]');
        if (input) {
          setPickerItem(input, null);
          input.focus();
          openPicker(input, true);
        }
        return;
      }
      // v1.8.14 批量勾选框：只走 change 事件，不触发所在行的 data-action
      if (e.target && e.target.closest && e.target.closest('[data-bulk-toggle], [data-bulk-all]')) return;
      if (!e.target.closest('.row-more-wrap')) {
        $$('.row-more-menu').forEach((m) => { m.hidden = true; });
        $$('.row-more-btn.on').forEach((b) => b.classList.remove('on'));
      }
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) {
        e.preventDefault();
        Promise.resolve(handleAction(actionEl)).catch((err) => toast(err.message || '操作失败', 'error'));
        return;
      }
      const row = e.target.closest('tr[data-open-kind]');
      if (row && !e.target.closest('button, a, input, select, label')) {
        const kind = row.dataset.openKind;
        const id = row.dataset.openId;
        if (kind === 'purchase' || kind === 'sale') openDoc(kind, id);
        else if (kind === 'receipt' || kind === 'payment') openReceipt(kind, id);
        else if (kind === 'invoice') openInvoice(id);
      }
    });

    document.addEventListener('focusin', (e) => {
      const t = e.target;
      if (t.matches('[data-picker-input]')) openPicker(t, true);
    });

    document.addEventListener('input', (e) => {
      const t = e.target;
      if (t && t.matches && t.matches('[data-partner-search]')) {
        // 只局部更新下拉候选项，不重建输入框：整页 render() 会打断中文输入法组合，把拼音强制提交成英文
        const group = t.dataset.group;
        const role = group === 'purchases' ? 'supplier' : 'customer';
        const wrap = t.closest('.partner-filter');
        const listEl = wrap && wrap.querySelector('.partner-filter-options');
        const keyword = t.value;
        if (listEl) listEl.innerHTML = partnerFilterOptionsHTML(group, role, keyword);
        if (state.filters[group]) state.filters[group].q = keyword.trim();
      }
    });
    // 搜索框按回车才应用单据筛选（此时输入已结束，整页重绘不会吞字）
    document.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t && t.matches && t.matches('[data-partner-search]') && e.key === 'Enter') {
        e.preventDefault();
        closePartnerFilterMenus();
        render();
      }
    });

    document.addEventListener('focusout', (e) => {
      const t = e.target;
      if (!t.matches('[data-picker-input]')) return;
      setTimeout(() => {
        if (!document.body.contains(t)) return;
        syncPickerFromInput(t, false);
        closePicker(t);
        const { hidden } = pickerParts(t);
        if (hidden && !hidden.value) t.setCustomValidity('请从检索结果中选择一项');
      }, 160);
    });

    document.addEventListener('change', (e) => {
      const t = e.target;
      // v1.8.14 批量勾选：行勾选 / 表头全选（按 data-kind 分组）
      if (t.matches && t.matches('[data-bulk-toggle]')) {
        const key = bulkKey(t.dataset.kind, t.dataset.id);
        if (t.checked) state.bulk.add(key); else state.bulk.delete(key);
        render();
        return;
      }
      if (t.matches && t.matches('[data-bulk-all]')) {
        const kind = t.dataset.kind;
        const ids = bulkListIds(kind);
        if (t.checked) ids.forEach((id) => state.bulk.add(bulkKey(kind, id)));
        else ids.forEach((id) => state.bulk.delete(bulkKey(kind, id)));
        render();
        return;
      }
      if (t.matches('[data-page-size]')) {
        state.pageSize = Number(t.value) || PAGE_SIZES[0];
        state.page = {};
        render();
        return;
      }
      if (t.matches('[data-multi-value]')) {
        const wrap = t.closest('[data-multi-check]');
        if (wrap && state.filters[wrap.dataset.group]) {
          const picked = $$('[data-multi-value]:checked', wrap).map((x) => x.value);
          state.filters[wrap.dataset.group][wrap.dataset.field] = picked;
          render();
        }
        return;
      }
      if (t.matches('[data-cfm-select]')) {
        const g = t.dataset.group;
        const field = t.dataset.field;
        if (state.filters[g] && field) {
          state.filters[g][field] = t.value;
          closeColFilterMenu();
          render();
        }
        return;
      }
      if (t.matches('[data-invoice-type]')) syncInvoiceForm(t.form);
      else if (t.matches('[data-ai-provider]')) {
        // 切换服务商时回填推荐地址与模型，用户仍可改成自定义值
        const preset = AI_PRESETS.find((p) => p.key === t.value);
        const form = t.form;
        if (preset && form) {
          if (form.elements.baseUrl && preset.baseUrl) form.elements.baseUrl.value = preset.baseUrl;
          if (form.elements.model && preset.model) form.elements.model.value = preset.model;
          const hint = form.querySelector('[data-ai-hint]');
          if (hint) hint.textContent = preset.hint || '';
        }
      }
      else if (t.id === 'contractFile') uploadContractTemplate(t.files && t.files[0]).catch((err) => toast(err.message || 'Word 读取失败', 'error'));
      else if (t.id === 'contractLogoFile') uploadContractLogo(t.files && t.files[0]).catch((err) => toast(err.message || 'Logo 读取失败', 'error'));
      else if (t.id === 'backupUploadFile') readBackupFile(t.files && t.files[0]).catch((err) => toast(err.message || '备份文件读取失败', 'error'));
      else if (t.matches('[data-invoice-link]')) { toggleInvoiceFields(t.form); syncInvoiceOrders(t.form, ''); updateFormHint(t.form); }
      else if (t.matches('[data-invoice-tax]')) toggleInvoiceFields(t.form);
      else if (t.name === 'invoiceBill') {
        // 勾选单据后按待开票合计自动带出金额（用户仍可修改；编辑态不覆盖已有金额）
        const form = t.form;
        const picked = $$('input[name="invoiceBill"]:checked', form).map((x) => String(x.value).split(':').pop());
        if (picked.length && !(form.dataset.id && form.elements.amount.value)) {
          const type = form.elements.type.value;
          const docs = type === 'sales' ? state.data.sales : state.data.purchases;
          const open = sum(docs.filter((d) => picked.includes(String(d.id))), (d) => Math.max(0, n(d.total) - n(d.invoicedAmount)));
          form.elements.amount.value = open ? open.toFixed(2) : '';
        }
        updateFormHint(form);
      }
      else if (t.name === 'receiptBill') syncReceiptSelection(t.form);
      else if (t.name === 'paymentBill') syncPaymentSelection(t.form);
      else if (t.matches('[data-partner-select]')) { updateFormHint(t.form); maybePromptPrepaidPayments(t.form); }
      else if (t.matches('[data-doc-filter]')) {
        const group = t.dataset.group;
        const key = t.dataset.key;
        if (state.filters[group]) {
          state.filters[group][key] = t.value;
          render();
        }
      }
      else if (t.matches('[data-doc-status]')) {
        const group = t.dataset.group;
        const key = t.dataset.key;
        if (state.filters[group]) {
          state.filters[group][key] = t.value;
          render();
        }
      }
      else if (t.matches('[data-inv-filter]')) {
        applyInvoiceFilter(t);
      }
      else if (t.matches('select[data-filter]')) {
        const group = t.dataset.filter;
        const key = t.dataset.key;
        if (state.filters[group]) {
          state.filters[group][key] = t.value;
          render();
        }
      }
    });

    document.addEventListener('compositionstart', (e) => {
      if (e.target.matches('[data-picker-input]')) e.target.dataset.composing = '1';
      if (e.target.matches('[data-inv-filter]')) {
        e.target.dataset.composing = '1';
        clearTimeout(invoiceTimer);
      }
    });
    document.addEventListener('compositionend', (e) => {
      if (e.target.matches('[data-picker-input]')) {
        delete e.target.dataset.composing;
        filterPicker(e.target);
      }
      if (e.target.matches('[data-inv-filter]')) {
        delete e.target.dataset.composing;
        applyInvoiceFilter(e.target);
      }
    });

    document.addEventListener('input', (e) => {
      const t = e.target;
      if (t.matches('[data-inv-filter]')) {
        applyInvoiceFilter(t);
        return;
      }
      if (t.matches('[data-picker-input]')) {
        if (t.dataset.composing === '1' || e.isComposing) return;
        filterPicker(t);
        return;
      }
      if (t.matches('.line-qty, .line-price')) recalcDocTotal(t.closest('form'));
      if (t.matches('#chatInput, #chatPageInput')) {
        t.style.height = 'auto';
        t.style.height = `${Math.min(108, t.scrollHeight)}px`;
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeColFilterMenu();
        if (activeConfirmCancel) {
          activeConfirmCancel();
          return;
        }
        closeModal();
      }
      const ta = e.target;
      if (ta.matches('#chatInput, #chatPageInput') && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (ta.form) ta.form.requestSubmit();
      }
    });

    document.addEventListener('submit', async (e) => {
      if (e.target.id === 'chatForm' || e.target.id === 'chatPageForm') {
        e.preventDefault();
        const ta = e.target.querySelector('textarea');
        const text = ta ? ta.value : '';
        if (ta) {
          ta.value = '';
          ta.style.height = 'auto';
        }
        await sendChat(text);
        return;
      }
      const form = e.target.closest('form[data-form]');
      if (!form) return;
      e.preventDefault();
      const btn = e.submitter;
      if (btn) btn.disabled = true;
      try {
        if (form.dataset.form === 'doc') await submitDoc(form, btn && btn.dataset.approve === '1');
        else if (form.dataset.form === 'pricing') await submitPricing(form);
        else if (form.dataset.form === 'receipt' || form.dataset.form === 'payment') await submitPayment(form);
        else if (form.dataset.form === 'invoice') await submitInvoice(form);
        else if (form.dataset.form === 'month-settle') await submitMonthSettle(form);
        else if (form.dataset.form === 'month-tax') await submitMonthTax(form);
        else if (form.dataset.form === 'item') await submitItem(form);
        else if (form.dataset.form === 'partner') await submitPartner(form);
        else if (form.dataset.form === 'quick-partner') await saveQuickPartner(form);
        else if (form.dataset.form === 'adjust') await submitAdjust(form);
        else if (form.dataset.form === 'password') await changePassword(form);
        else if (form.dataset.form === 'fund-account') await submitFundAccount(form);
        else if (form.dataset.form === 'warehouse') await submitWarehouse(form);
      } catch (err) {
        toast(err.message || '保存失败', 'error');
      } finally {
        state.formDirty = false;
        if (btn && btn.isConnected) btn.disabled = false;
      }
    });

    // v2.3.20 按住表头即拖动换列 + 竖线拖动列宽（实时反馈，不跳表）
    let tblDrag = null;
    let tblResize = null;
    let tblResizeGuide = null;

    function clearTblDragMark() {
      if (!tblDrag) return;
      $$('th.tbl-drag-over', tblDrag.table).forEach((x) => x.classList.remove('tbl-drag-over'));
      if (tblDrag.th) tblDrag.th.classList.remove('tbl-drag-armed');
      document.body.classList.remove('tbl-col-dragging');
    }
    function removeTblResizeGuide() {
      if (tblResizeGuide && tblResizeGuide.remove) tblResizeGuide.remove();
      tblResizeGuide = null;
    }

    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      // 竖线：拖动列宽
      const h = e.target.closest && e.target.closest('.tbl-col-resize');
      if (h) {
        e.preventDefault();
        e.stopPropagation();
        closeHeadMenu();
        const th = h.closest('th');
        const table = th.closest('table');
        const ths = $$('thead tr:first-child th', table);
        const pos = ths.indexOf(th);
        const cg = table.querySelector('colgroup');
        tblResize = {
          th, table, view: table.dataset.table,
          idx: Number(th.dataset.tcol),
          col: cg && cg.children[pos] ? cg.children[pos] : null,
          key: (() => {
            const c = tableColumns(table)[Number(th.dataset.tcol)];
            return c ? c.key : `col_${th.dataset.tcol}`;
          })(),
          startX: e.clientX,
          startW: th.getBoundingClientRect().width,
          moved: false, lastW: 0,
        };
        const guide = document.createElement('div');
        guide.className = 'tbl-resize-guide';
        guide.innerHTML = `<span>${Math.round(tblResize.startW)}px</span>`;
        document.body.appendChild(guide);
        tblResizeGuide = guide;
        table.classList.add('tbl-col-resizing');
        return;
      }
      // 表头：按住即进入拖动状态（小位移阈值区分单击）
      const th = e.target.closest && e.target.closest('.tbl-config-table thead th');
      if (!th || th.classList.contains('col-check')) return;
      if (e.target.closest('button, .head-menu')) return;
      closeHeadMenu();
      tblDrag = {
        th, table: th.closest('table'), view: th.closest('table').dataset.table,
        startX: e.clientX, startY: e.clientY, moved: false, target: null,
      };
    });
    document.addEventListener('mousemove', (e) => {
      if (tblResize) {
        const w = Math.max(60, Math.round(tblResize.startW + e.clientX - tblResize.startX));
        tblResize.moved = true;
        tblResize.lastW = w;
        if (tblResize.col) tblResize.col.style.width = `${w}px`;
        if (tblResizeGuide) {
          tblResizeGuide.style.left = `${e.clientX}px`;
          tblResizeGuide.style.top = `${tblResize.th.getBoundingClientRect().top}px`;
          tblResizeGuide.style.height = `${tblResize.th.getBoundingClientRect().height}px`;
          const sp = tblResizeGuide.querySelector('span');
          if (sp) sp.textContent = `${w}px`;
        }
        return;
      }
      if (!tblDrag) return;
      const dist = Math.abs(e.clientX - tblDrag.startX) + Math.abs(e.clientY - tblDrag.startY);
      if (!tblDrag.moved && dist < 6) return;
      tblDrag.moved = true;
      document.body.classList.add('tbl-col-dragging');
      tblDrag.th.classList.add('tbl-drag-armed');
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const target = under && under.closest && under.closest('.tbl-config-table thead th');
      $$('th.tbl-drag-over', tblDrag.table).forEach((x) => x.classList.remove('tbl-drag-over'));
      if (target && target.closest('table') === tblDrag.table && !target.classList.contains('col-check') && target !== tblDrag.th) {
        target.classList.add('tbl-drag-over');
        tblDrag.target = target;
      } else {
        tblDrag.target = null;
      }
    });
    document.addEventListener('mouseup', () => {
      if (tblResize) {
        const r = tblResize;
        tblResize = null;
        removeTblResizeGuide();
        r.table.classList.remove('tbl-col-resizing');
        document.body.dataset.tblDragMoved = '1';
        setTimeout(() => { delete document.body.dataset.tblDragMoved; }, 0);
        if (r.moved && r.lastW) {
          const cfg = viewTableConfig(r.view);
          cfg.widths[r.key] = r.lastW;
          writeViewTableConfig(r.view, cfg);
          toast('列宽已调整');
          render();
        }
        return;
      }
      if (!tblDrag) return;
      const d = tblDrag;
      tblDrag = null;
      const moved = d.moved;
      const target = d.target;
      clearTblDragMark();
      if (!moved) return;
      document.body.dataset.tblDragMoved = '1';
      setTimeout(() => { delete document.body.dataset.tblDragMoved; }, 0);
      if (!target) return;
      const cfg = viewTableConfig(d.view);
      const cols = tableColumns(d.table);
      const full = cfg.order.length === cols.length ? cfg.order.slice() : cols.map((c) => c.i);
      const from = Number(d.th.dataset.tcol);
      const to = Number(target.dataset.tcol);
      const fi = full.indexOf(from);
      const ti = full.indexOf(to);
      if (fi >= 0 && ti >= 0 && fi !== ti) {
        full.splice(ti, 0, full.splice(fi, 1)[0]);
        cfg.order = full;
        writeViewTableConfig(d.view, cfg);
        toast('列顺序已调整');
        render();
      }
    });
    window.addEventListener('blur', () => { clearTblDragMark(); removeTblResizeGuide(); tblDrag = null; tblResize = null; });

    window.addEventListener('hashchange', () => {
      if (suppressHashSync) {
        // 由标签切换/关闭主动触发，仅同步视图字段
        state.view = currentView();
        state.settingsSection = currentSettingsSection();
        // v1.9.4：按当前标签校正表单容器的显示状态，避免残留遮住主内容
        restoreTabForm(state.activeTabId);
        closeChat();
        document.body.classList.remove('sidebar-open');
        render();
        return;
      }
      syncTabFromHash();
      closeChat();
      document.body.classList.remove('sidebar-open');
      render();
    });

    // v1.9.2 离开/关闭页面：多标签或有未保存表单时确认
    window.addEventListener('beforeunload', (e) => {
      if (state.tabs.length > 1 || hasUnsavedForm()) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  /* ------------------------------------------------------------
     首次使用引导 / 登录门禁
     ------------------------------------------------------------ */
  const WIZ_STEPS = ['用户须知', '公司信息', '登录密码'];

  const TERMS_LOCAL = [
    ['使用性质', '本程序为个人学习与技术交流用途的开源示例，用于研究本地化进销存与对话式数据操作，<b>不得用于商业经营</b>，不得转售、出租或作为付费服务提供。'],
    ['数据责任', '所有账套数据仅保存在本机 <code>data/db.json</code>，不上传云端。请自行做好磁盘备份，因误删、磁盘损坏或未备份导致的数据丢失由使用者自行承担。'],
    ['业务合规', '系统内的单据、发票、税额均为业务登记与内部核算用途，不直连税务开票平台，不具备任何法律效力；正式经营请使用具备资质的商用软件。'],
    ['密码与安全', '首次使用需设置登录密码，密码用于登录系统与恢复备份数据。密码经加盐哈希后仅存于本机，忘记后无法找回，只能清空账套重新初始化。'],
    ['免责声明', '程序按「现状」提供，作者不对使用过程中产生的直接或间接损失承担责任；继续使用即视为已理解并接受上述条款。'],
  ];
  const TERMS_CLOUD = [
    ['使用性质', '本系统为个人学习与技术交流用途的示例，<b>不得用于商业经营</b>，不得转售、出租或作为付费服务对外提供。'],
    ['数据责任', '账套数据保存在云端服务器，按公司（租户）隔离存储。请定期在系统内导出账套备份；因未备份导致的数据丢失由使用者自行承担。'],
    ['账号安全', '采用用户名 + 密码登录，用户名在同一系统内唯一。密码经加盐哈希存储，明文不落盘。忘记密码请联系公司管理员重置。'],
    ['注册规则', '可创建新公司（填写公司名称与税号，重复或与已有公司简称相似会被拒绝/提示），或凭公司名称与税号加入已有公司成为成员。'],
    ['业务合规', '系统内单据、发票、税额仅供内部登记与核算，不直连税务平台，不具备法律效力；正式经营请使用具备资质的商用软件。'],
    ['免责声明', '程序按「现状」提供，作者不对使用过程中产生的直接或间接损失承担责任；继续使用即视为已理解并接受上述条款。'],
  ];
  const termsList = () => (state.cloudMode ? TERMS_CLOUD : TERMS_LOCAL);

  function gateRoot() {
    return $('#gateRoot');
  }

  function showGate(mode) {
    gate.mode = mode;
    const root = gateRoot();
    if (!root) return;
    root.hidden = false;
    document.body.classList.add('gated');
    if (mode === 'onboarding') renderOnboarding();
    else if (mode === 'register') renderRegister();
    else showLogin();
  }

  function showLogin(message = '') {
    gate.mode = 'login';
    gate.error = message;
    const root = gateRoot();
    if (!root) return;
    root.hidden = false;
    document.body.classList.add('gated');
    renderLogin(message);
  }

  function hideGate() {
    const root = gateRoot();
    if (root) {
      root.hidden = true;
      root.innerHTML = '';
    }
    document.body.classList.remove('gated');
    gate.mode = '';
  }

  function gateBrand(sub) {
    return `<div class="gate-brand">
      <span class="brand-mark"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="M12 44l12-28 7 16 6-8 15 20" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      <div><strong>钉我进销存</strong><small>${esc(sub)}</small></div>
    </div>`;
  }

  function captureWizardStep() {
    const form = $('#wizForm');
    if (form) {
      Array.from(form.elements).forEach((el) => {
        if (el.name) gate.draft[el.name] = el.value;
      });
    }
    const terms = $('#termsCheck');
    if (terms) gate.terms = terms.checked;
  }

  function renderOnboarding() {
    const root = gateRoot();
    if (!root) return;
    root.hidden = false;
    document.body.classList.add('gated');
    const d = gate.draft || {};
    const step = gate.step;
    const steps = WIZ_STEPS.map(
      (label, i) =>
        `<li class="${step === i + 1 ? 'on' : ''} ${step > i + 1 ? 'done' : ''}"><i>${step > i + 1 ? '✓' : i + 1}</i><span>${label}</span></li>`
    ).join('');

    let body = '';
    if (step === 1) {
      const terms = termsList();
      body = `<div class="terms-box">${terms.map(
        ([title, text], i) => `<div class="terms-item"><b class="terms-title">${i + 1}. ${title}</b><p>${text}</p></div>`
      ).join('')}</div>
      <p class="terms-hint">共 ${terms.length} 条 · 向下滚动可查看全部条款</p>
      <label class="gate-check"><input type="checkbox" id="termsCheck" ${gate.terms ? 'checked' : ''}><span>我已阅读并同意上述用户须知</span></label>`;
    } else if (step === 2) {
      body = `<p class="gate-lead">填写后，公司名称会立即用于顶部导航、单据抬头与合同页眉。</p>
      <form id="wizForm" class="form-grid settings-form" autocomplete="off" onsubmit="return false">
        <div class="field span2"><label>公司名称 <em>*</em></label><input name="companyName" value="${esc(d.companyName || '')}" placeholder="例如：某某科技有限公司" required></div>
        <div class="field"><label>税号</label><input name="taxNo" value="${esc(d.taxNo || '')}" placeholder="纳税人识别号"></div>
        <div class="field"><label>公司电话</label><input name="phone" value="${esc(d.phone || '')}" placeholder="例如：0571-88886666"></div>
        <div class="field span2"><label>地址</label><input name="address" value="${esc(d.address || '')}" placeholder="公司注册地址或经营地址"></div>
        <div class="field"><label>操作人 <em>*</em></label><input name="operator" value="${esc(d.operator || '')}" placeholder="开单与日常操作"><small>开单与日常操作署名</small></div>
        <div class="field"><label>财务</label><input name="finance" value="${esc(d.finance || '')}" placeholder="收付款与开票"><small>收付款与开票署名</small></div>
        <div class="field"><label>仓库管理员</label><input name="warehouse" value="${esc(d.warehouse || '')}" placeholder="出入库与盘点"><small>出入库与盘点署名</small></div>
      </form>`;
    } else {
      body = `<p class="gate-lead">密码用于登录系统，恢复备份数据时需要再次输入，请务必牢记。</p>
      <form id="wizForm" class="form-grid settings-form" autocomplete="off" onsubmit="return false">
        <div class="field span2"><label>登录密码 <em>*</em></label><input name="password" type="password" autocomplete="new-password" value="${esc(d.password || '')}" placeholder="至少 8 位，含大小写字母与数字"></div>
        <div class="field span2"><label>确认密码 <em>*</em></label><input name="confirmPassword" type="password" autocomplete="new-password" value="${esc(d.confirmPassword || '')}" placeholder="再次输入登录密码"></div>
      </form>
      <div class="pwd-rules" id="wizRules">
        <span data-rule="len">至少 8 位</span><span data-rule="lower">含小写字母</span><span data-rule="upper">含大写字母</span><span data-rule="digit">含数字</span>
      </div>
      <div class="notice">${state.cloudMode
        ? '云端账号密码经加盐哈希存储，明文不落盘。忘记密码请联系公司管理员重置。'
        : '本地版不保存明文密码，也无法找回。忘记密码只能删除 <code>data/db.json</code> 重新初始化（会清空全部数据）。'}</div>`;
    }

    const foot =
      step === 1
        ? `<button class="btn primary" data-action="wiz-next" ${gate.terms ? '' : 'disabled'}>开始设置</button>`
        : step === 2
        ? `<button class="btn" data-action="wiz-prev">上一步</button><button class="btn primary" data-action="wiz-next">下一步</button>`
        : `<button class="btn" data-action="wiz-prev">上一步</button><button class="btn primary" data-action="wiz-finish">完成并进入系统</button>`;

    root.innerHTML = `<div class="gate-wrap">
      <div class="gate-card wizard">
        <header class="gate-head">
          ${gateBrand('首次使用引导')}
          <ol class="wiz-steps">${steps}</ol>
        </header>
        <div class="gate-body" id="gateBody">${body}</div>
        <footer class="gate-foot"><span class="gate-hint">第 ${step} / 3 步</span><div class="gate-actions">${foot}</div></footer>
      </div>
    </div>`;

    const check = $('#termsCheck');
    if (check) {
      check.onchange = () => {
        gate.terms = check.checked;
        const btn = $('[data-action="wiz-next"]');
        if (btn) btn.disabled = !check.checked;
      };
    }
    const pwdInput = $('#wizForm') && $('input[name="password"]');
    if (pwdInput) {
      const paint = () => paintPwdRules(pwdInput.value, '#wizRules');
      pwdInput.oninput = paint;
      paint();
    }
  }

  function paintPwdRules(value, selector) {
    const s = String(value || '');
    const scope = $(selector);
    if (!scope) return;
    const states = {
      len: s.length >= 8,
      lower: /[a-z]/.test(s),
      upper: /[A-Z]/.test(s),
      digit: /\d/.test(s),
    };
    $$('[data-rule]', scope).forEach((el) => el.classList.toggle('ok', !!states[el.dataset.rule]));
  }

  function wizNext() {
    captureWizardStep();
    if (gate.step === 1) {
      if (!gate.terms) return toast('请先阅读并同意用户须知', 'error');
    }
    if (gate.step === 2) {
      if (!String(gate.draft.companyName || '').trim()) return toast('请填写公司名称', 'error');
      if (!String(gate.draft.operator || '').trim()) return toast('请填写操作人', 'error');
    }
    gate.step = Math.min(3, gate.step + 1);
    renderOnboarding();
  }

  function wizPrev() {
    captureWizardStep();
    gate.step = Math.max(1, gate.step - 1);
    renderOnboarding();
  }

  async function wizFinish() {
    captureWizardStep();
    const d = gate.draft;
    const err = checkPassword(d.password);
    if (err) return toast(err, 'error');
    if (d.password !== d.confirmPassword) return toast('两次输入的密码不一致', 'error');
    const btn = $('[data-action="wiz-finish"]');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          termsAccepted: true,
          password: d.password,
          companyName: String(d.companyName || '').trim(),
          taxNo: d.taxNo,
          phone: d.phone,
          address: d.address,
          operator: d.operator,
          finance: d.finance,
          warehouse: d.warehouse,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '初始化失败');
      writeToken(data.token || '');
      await enterApp();
      toast(`欢迎使用，${(data.settings && data.settings.companyName) || '钉我进销存'}`);
    } catch (error) {
      if (btn) btn.disabled = false;
      toast(error.message || '初始化失败', 'error');
    }
  }

  function renderRegister(message = '') {
    const root = gateRoot();
    if (!root) return;
    root.hidden = false;
    document.body.classList.add('gated');
    const d = gate.draft || {};
    const isNew = gate.regType !== 'join';
    const terms = termsList();
    root.innerHTML = `<div class="gate-wrap">
      <div class="gate-card wizard">
        <header class="gate-head">
          ${gateBrand('注册账号')}
          <div class="reg-tabs">
            <button type="button" class="reg-tab ${isNew ? 'on' : ''}" data-reg="new">创建新公司</button>
            <button type="button" class="reg-tab ${!isNew ? 'on' : ''}" data-reg="join">加入已有公司</button>
          </div>
        </header>
        <div class="gate-body">
          <p class="gate-lead">${isNew
            ? '创建独立账套，你将成为该公司管理员，可再邀请同事加入。'
            : '输入已注册公司的名称与税号，核对通过后成为该公司成员。'}</p>
          <form id="regForm" class="form-grid settings-form" autocomplete="off" onsubmit="return false">
            <div class="field span2"><label>公司名称 <em>*</em></label><input name="companyName" value="${esc(isNew ? (d.companyName || '') : (d.joinCompany || ''))}" placeholder="营业执照上的公司全称" required></div>
            <div class="field"><label>税号 ${isNew ? '' : '<em>*</em>'}</label><input name="taxNo" value="${esc(isNew ? (d.taxNo || '') : (d.joinTaxNo || ''))}" placeholder="纳税人识别号" ${isNew ? '' : 'required'}></div>
            <div class="field"><label>用户名 <em>*</em></label><input name="username" value="${esc(d.username || '')}" autocomplete="username" placeholder="登录用，全局唯一" required></div>
            <div class="field span2"><label>邮箱 <em>*</em>（用于找回密码）</label>
              <div class="code-row">
                <input name="email" type="email" autocomplete="email" value="${esc(d.email || '')}" placeholder="name@example.com" required>
                <button type="button" class="btn sm" id="regSendCode">获取验证码</button>
              </div>
            </div>
            <div class="field"><label>邮箱验证码 <em>*</em></label><input name="emailCode" inputmode="numeric" maxlength="6" value="${esc(d.emailCode || '')}" placeholder="6 位数字" required></div>
            ${isNew ? `
            <div class="field"><label>你的姓名</label><input name="ownerName" value="${esc(d.ownerName || '')}" placeholder="管理员姓名"></div>
            <div class="field"><label>公司电话</label><input name="phone" value="${esc(d.phone || '')}" placeholder="选填"></div>
            <div class="field"><label>地址</label><input name="address" value="${esc(d.address || '')}" placeholder="选填"></div>` : ''}
            <div class="field"><label>密码 <em>*</em></label><input name="password" type="password" autocomplete="new-password" placeholder="至少 8 位，含大小写字母与数字" required></div>
            <div class="field"><label>确认密码 <em>*</em></label><input name="confirmPassword" type="password" autocomplete="new-password" placeholder="再次输入密码" required></div>
          </form>
          <div class="pwd-rules" id="regRules">
            <span data-rule="len">至少 8 位</span><span data-rule="lower">含小写字母</span><span data-rule="upper">含大写字母</span><span data-rule="digit">含数字</span>
          </div>
          <div class="terms-box reg-terms">${terms.map(
            ([title, text], i) => `<div class="terms-item"><b class="terms-title">${i + 1}. ${title}</b><p>${text}</p></div>`
          ).join('')}</div>
          <label class="gate-check"><input type="checkbox" id="regTerms" ${gate.terms ? 'checked' : ''}><span>我已阅读并同意上述用户须知</span></label>
          ${message ? `<div class="gate-error">${esc(message)}</div>` : ''}
        </div>
        <footer class="gate-foot">
          <button class="btn" data-action="reg-back">返回登录</button>
          <div class="gate-actions"><button class="btn primary" data-action="reg-submit" ${gate.terms ? '' : 'disabled'}>${isNew ? '创建公司并进入' : '加入公司并进入'}</button></div>
        </footer>
      </div>
    </div>`;
    $$('.reg-tab').forEach((tab) => {
      tab.onclick = () => {
        captureRegForm();
        gate.regType = tab.dataset.reg === 'join' ? 'join' : 'new';
        renderRegister();
      };
    });
    const chk = $('#regTerms');
    if (chk) chk.onchange = () => {
      gate.terms = chk.checked;
      const btn = $('[data-action="reg-submit"]');
      if (btn) btn.disabled = !chk.checked;
    };
    const pwd = $('#regForm') && $('input[name="password"]');
    if (pwd) {
      const paint = () => paintPwdRules(pwd.value, '#regRules');
      pwd.oninput = paint;
      paint();
    }
    const codeBtn = $('#regSendCode');
    if (codeBtn) {
      codeBtn.onclick = () => {
        captureRegForm();
        const form = $('#regForm');
        sendEmailCode(form && form.elements.email.value, 'register', codeBtn);
      };
    }
  }

  function captureRegForm() {
    const form = $('#regForm');
    if (!form) return;
    const isNew = gate.regType !== 'join';
    Array.from(form.elements).forEach((el) => {
      if (!el.name) return;
      if (!isNew && el.name === 'companyName') gate.draft.joinCompany = el.value;
      else if (!isNew && el.name === 'taxNo') gate.draft.joinTaxNo = el.value;
      else gate.draft[el.name] = el.value;
    });
  }

  async function submitRegister() {
    captureRegForm();
    if (!gate.terms) return toast('请先阅读并同意用户须知', 'error');
    const d = gate.draft;
    const err = checkPassword(d.password);
    if (err) return toast(err, 'error');
    if (d.password !== d.confirmPassword) return toast('两次输入的密码不一致', 'error');
    const isNew = gate.regType !== 'join';
    if (!String(isNew ? d.companyName : d.joinCompany || '').trim()) return toast('请填写公司名称', 'error');
    if (!isNew && !String(d.joinTaxNo || '').trim()) return toast('请填写税号', 'error');
    if (!String(d.username || '').trim()) return toast('请填写用户名', 'error');
    if (!emailCodeShape(d.email)) return toast('请填写正确的邮箱地址', 'error');
    if (!/^\d{6}$/.test(String(d.emailCode || '').trim())) return toast('请填写 6 位邮箱验证码', 'error');
    const btn = $('[data-action="reg-submit"]');
    if (btn) btn.disabled = true;
    try {
      const payload = isNew
        ? {
            termsAccepted: true,
            companyName: String(d.companyName).trim(), taxNo: d.taxNo,
            phone: d.phone, address: d.address,
            ownerUsername: String(d.username).trim(), ownerName: d.ownerName, password: d.password,
            email: String(d.email).trim(), emailCode: String(d.emailCode).trim(),
          }
        : {
            termsAccepted: true,
            companyName: String(d.joinCompany).trim(), taxNo: String(d.joinTaxNo).trim(),
            username: String(d.username).trim(), password: d.password,
            email: String(d.email).trim(), emailCode: String(d.emailCode).trim(),
          };
      const res = await fetch(isNew ? '/api/auth/register/company' : '/api/auth/register/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '注册失败');
      if (data.pending) {
        // v2.3.14 加入已有公司改为待审核：管理员核对信息并分配岗位后才开通账号
        const root = gateRoot();
        if (root) {
          root.innerHTML = `<div class="gate-card login">
            <div class="gate-body">
              <div class="lock-mark">${icon('check')}</div>
              <div class="lock-title">申请已提交</div>
              <p class="lock-sub">已向「${esc(data.companyName || '该公司')}」提交加入申请<br>请等待套账管理员核对公司信息、分配岗位并开通账号</p>
              <button class="btn primary block" id="joinBackBtn">返回登录</button>
              <p class="lock-foot">审核通过后，用本次填写的用户名与密码登录即可</p>
            </div>
          </div>`;
          const back = $('#joinBackBtn');
          if (back) back.onclick = () => { gate.draft = {}; showLogin('请联系该公司套账管理员审核通过后再登录'); };
        }
        toast('申请已提交，请等待管理员审核');
        return;
      }
      writeToken(data.token || '');
      state.currentUser = data.user || { username: d.username };
      gate.draft = {};
      await enterApp();
      if (data.warning) toast(data.warning, 'error');
      else toast(`欢迎使用，${data.companyName || '钉我进销存'}`);
    } catch (error) {
      if (btn) btn.disabled = false;
      renderRegister(error.message || '注册失败');
      toast(error.message || '注册失败', 'error');
    }
  }

  /* ---------------- v2.2.5 微信免登 ---------------- */
  function wechatQuery() {
    const out = {};
    String(location.search || '').replace(/^\?/, '').split('&').forEach((pair) => {
      if (!pair) return;
      const i = pair.indexOf('=');
      const k = i < 0 ? pair : pair.slice(0, i);
      const v = i < 0 ? '' : pair.slice(i + 1);
      try {
        out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
      } catch (_) { /* 忽略坏参数 */ }
    });
    return out;
  }

  function cleanWechatQuery() {
    const drop = ['wx_ticket', 'wx_bind', 'wx_error', 'wx_bound', 'qr_bind'];
    const parts = String(location.search || '')
      .replace(/^\?/, '')
      .split('&')
      .filter(Boolean)
      .filter((pair) => !drop.includes(pair.split('=')[0]));
    const search = parts.length ? `?${parts.join('&')}` : '';
    try {
      history.replaceState(null, '', `${location.pathname || '/'}${search}${location.hash || ''}`);
    } catch (_) { /* 老浏览器忽略 */ }
  }

  // 微信回调落地：一次性 ticket 换 token；未绑定时进入首次绑定页
  async function handleWechatReturn() {
    if (!state.cloudMode) return false;
    const q = wechatQuery();
    if (q.wx_error) {
      cleanWechatQuery();
      showLogin(q.wx_error);
      return true;
    }
    if (q.wx_ticket) {
      cleanWechatQuery();
      try {
        const res = await fetch('/api/auth/wechat/exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: q.wx_ticket }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '微信登录失败');
        writeToken(data.token || '');
        state.currentUser = data.user || null;
        await enterApp();
        toast(`微信登录成功${data.user && data.user.name ? `，${data.user.name}` : ''}`);
        return true;
      } catch (err) {
        showLogin(err.message || '微信登录失败，请使用账号密码登录');
        return true;
      }
    }
    if (q.qr_bind) {
      cleanWechatQuery();
      showWechatBind(q.qr_bind, { qr: true });
      return true;
    }
    if (q.wx_bind) {
      cleanWechatQuery();
      showWechatBind(q.wx_bind);
      return true;
    }
    if (q.wx_bound) {
      cleanWechatQuery();
      toast('微信已绑定，下次可直接微信登录');
    }
    return false;
  }

  function showWechatBind(ticket, opts = {}) {
    if (!ticket) {
      showLogin('微信绑定凭证已失效，请重新发起');
      return;
    }
    const forQr = !!opts.qr;
    gate.mode = 'wechat-bind';
    gate.wechatTicket = ticket;
    const root = gateRoot();
    if (!root) return;
    root.hidden = false;
    document.body.classList.add('gated');
    root.innerHTML = `<div class="gate-wrap">
      <div class="gate-card login wechat-bind-card">
        <header class="gate-head login-head">${gateBrand(forQr ? '电脑扫码登录' : '微信首次登录')}</header>
        <div class="gate-body">
          <div class="wechat-bind-lead">
            <span class="wechat-bind-icon">${icon('wechat')}</span>
            <div><strong>${forQr ? '绑定后可登录电脑' : '绑定已有账号'}</strong><p>${forQr
              ? '这个微信还没有绑定系统账号。输入一次用户名和密码完成绑定，电脑端会自动登录。'
              : '当前微信还没有绑定系统账号。输入一次用户名和密码完成绑定，以后在微信里打开就能直接进入。'}</p></div>
          </div>
          <form id="wxBindForm" autocomplete="off">
            <div class="field"><label>用户名</label><input name="username" autocomplete="username" placeholder="请输入用户名" required autofocus></div>
            <div class="field"><label>登录密码</label><input name="password" type="password" autocomplete="current-password" placeholder="请输入登录密码" required></div>
            <div class="gate-error" id="wxBindError" hidden></div>
            <button class="btn primary block" type="submit">${icon('check')} 绑定并进入</button>
          </form>
          <p class="gate-foot-note"><a href="#" id="wxBindBack">返回账号密码登录</a></p>
        </div>
      </div>
    </div>`;
    const form = $('#wxBindForm');
    const first = form ? form.elements.username : null;
    if (first) setTimeout(() => first.focus(), 60);
    const back = $('#wxBindBack');
    if (back) {
      back.onclick = (e) => {
        e.preventDefault();
        gate.wechatTicket = '';
        showLogin('请使用账号密码登录');
      };
    }
    if (!form) return;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const username = String(form.elements.username.value || '').trim();
      const password = String(form.elements.password.value || '');
      if (!username || !password) return;
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      const errBox = $('#wxBindError');
      try {
        const res = await fetch('/api/auth/wechat/bind', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: gate.wechatTicket, username, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '绑定失败');
        if (data.qrConfirmed) {
          gate.mode = '';
          gate.wechatTicket = '';
          if (root) {
            root.innerHTML = `<div class="gate-wrap"><div class="gate-card login">
              <header class="gate-head login-head">${gateBrand('已确认登录')}</header>
              <div class="gate-body"><div class="qr-done">${icon('check')}
                <strong>电脑端正在进入系统</strong>
                <p>可以直接关闭本页面，回到电脑继续操作。</p>
              </div></div></div></div>`;
          }
          return;
        }
        writeToken(data.token || '');
        state.currentUser = data.user || null;
        gate.mode = '';
        gate.wechatTicket = '';
        await enterApp();
        toast(`微信已绑定，欢迎回来${data.user && data.user.name ? `，${data.user.name}` : ''}`);
      } catch (error) {
        if (btn) btn.disabled = false;
        if (errBox) {
          errBox.hidden = false;
          errBox.textContent = error.message || '绑定失败';
        } else {
          toast(error.message || '绑定失败', 'error');
        }
      }
    };
  }

  /* ---------------- v2.3.0 扫码登录 / 邮箱验证码 ---------------- */
  let qrTimer = null;

  function stopQrLogin() {
    if (qrTimer) {
      clearInterval(qrTimer);
      qrTimer = null;
    }
  }

  async function startQrLogin() {
    const box = $('#qrPanel');
    if (!box) return;
    stopQrLogin();
    box.innerHTML = '<div class="qr-loading">正在生成二维码…</div>';
    let data = null;
    try {
      const res = await fetch('/api/auth/qr/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '二维码生成失败');
    } catch (err) {
      box.innerHTML = `<div class="qr-error">${esc(err.message || '二维码生成失败')}</div>`;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn sm ghost';
      retry.textContent = '重新生成';
      retry.onclick = () => startQrLogin();
      box.appendChild(retry);
      return;
    }
    if (!$('#qrPanel')) return;
    if (!data || !data.svg || !String(data.svg).startsWith('<svg')) {
      box.innerHTML = '<div class="qr-error">二维码数据异常，请刷新重试</div>';
      return;
    }
    box.innerHTML = `<div class="qr-frame">${data.svg}</div>
      <p class="qr-tip">请用微信「扫一扫」</p>
      <p class="qr-state" id="qrState">等待扫码…</p>
      <button class="btn sm ghost" type="button" id="qrRefresh">${icon('refresh')} 刷新二维码</button>`;
    const refresh = $('#qrRefresh');
    if (refresh) refresh.onclick = () => startQrLogin();

    let left = Number(data.expiresIn) || 180;
    let busy = false;
    const paint = () => {
      const el = $('#qrState');
      if (!el) return;
      el.textContent = left > 0 ? `等待扫码…二维码 ${left} 秒后失效` : '二维码已失效，请点刷新';
    };
    paint();
    qrTimer = setInterval(async () => {
      if (!$('#qrPanel')) {
        stopQrLogin();
        return;
      }
      left -= 1;
      paint();
      if (left <= 0) {
        stopQrLogin();
        return;
      }
      if (busy || left % 2 !== 0) return;
      busy = true;
      try {
        const r = await fetch(`/api/auth/qr/status?scene=${encodeURIComponent(data.scene)}`);
        const s = await r.json().catch(() => ({}));
        if (s.status === 'confirmed' && s.ticket) {
          stopQrLogin();
          const stateEl = $('#qrState');
          if (stateEl) stateEl.textContent = '已确认，正在进入…';
          const ex = await fetch('/api/auth/wechat/exchange', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ticket: s.ticket }),
          });
          const dt = await ex.json().catch(() => ({}));
          if (!ex.ok) throw new Error(dt.error || '扫码登录失败');
          writeToken(dt.token || '');
          state.currentUser = dt.user || null;
          await enterApp();
          toast(`扫码登录成功${dt.user && dt.user.name ? `，${dt.user.name}` : ''}`);
          return;
        }
        if (s.status === 'expired' || s.status === 'consumed') {
          stopQrLogin();
          const stateEl = $('#qrState');
          if (stateEl) stateEl.textContent = '二维码已失效，请点刷新';
        }
      } catch (err) {
        const stateEl = $('#qrState');
        if (stateEl) stateEl.textContent = err.message || '网络异常，正在重试…';
      } finally {
        busy = false;
      }
    }, 1000);
  }

  /** 发邮箱验证码，成功后按钮进入 60 秒倒计时 */
  async function sendEmailCode(email, purpose, btn) {
    const target = String(email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(target)) {
      toast('请先填写正确的邮箱地址', 'error');
      return false;
    }
    const label = btn ? btn.textContent : '';
    if (btn) btn.disabled = true;
    let ok = false;
    try {
      const res = await fetch('/api/auth/email/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: target, purpose }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || '验证码发送失败');
      toast(d.message || '验证码已发送，请查收邮件');
      ok = true;
    } catch (err) {
      toast(err.message || '验证码发送失败', 'error');
    }
    if (btn && ok) {
      let left = 60;
      btn.textContent = `${left} 秒后重发`;
      const timer = setInterval(() => {
        left -= 1;
        if (btn.isConnected === false) {
          clearInterval(timer);
          return;
        }
        if (left <= 0) {
          clearInterval(timer);
          btn.disabled = false;
          btn.textContent = label;
          return;
        }
        btn.textContent = `${left} 秒后重发`;
      }, 1000);
    } else if (btn) {
      btn.disabled = false;
    }
    return ok;
  }

  function showForgotPassword() {
    stopQrLogin();
    gate.mode = 'forgot';
    const root = gateRoot();
    if (!root) return;
    root.hidden = false;
    document.body.classList.add('gated');
    root.innerHTML = `<div class="gate-wrap">
      <div class="gate-card login">
        <header class="gate-head login-head">${gateBrand('用邮箱重置密码')}</header>
        <div class="gate-body">
          <p class="gate-lead">输入账号绑定的邮箱，我们会发送 6 位验证码；验证通过后直接设置新密码。</p>
          <form id="forgotForm" autocomplete="off">
            <div class="field"><label>绑定邮箱</label>
              <div class="code-row">
                <input name="email" type="email" autocomplete="email" placeholder="name@example.com" required>
                <button type="button" class="btn sm" id="forgotSend">获取验证码</button>
              </div>
            </div>
            <div class="field"><label>邮箱验证码</label><input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字" required></div>
            <div class="field"><label>新密码</label><input name="password" type="password" autocomplete="new-password" placeholder="至少 8 位，含大小写字母与数字" required></div>
            <div class="field"><label>确认新密码</label><input name="confirmPassword" type="password" autocomplete="new-password" placeholder="再次输入新密码" required></div>
            <div class="gate-error" id="forgotError" hidden></div>
            <button class="btn primary block" type="submit">${icon('check')} 重置并登录</button>
          </form>
          <p class="gate-foot-note"><a href="#" id="forgotBack">返回登录</a></p>
        </div>
      </div>
    </div>`;
    const form = $('#forgotForm');
    const back = $('#forgotBack');
    if (back) back.onclick = (e) => { e.preventDefault(); gate.mode = ''; showLogin('请使用新密码登录'); };
    const send = $('#forgotSend');
    if (send) send.onclick = () => sendEmailCode(form && form.elements.email.value, 'reset', send);
    if (!form) return;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const email = String(form.elements.email.value || '').trim();
      const code = String(form.elements.code.value || '').trim();
      const password = String(form.elements.password.value || '');
      const confirm = String(form.elements.confirmPassword.value || '');
      const errBox = $('#forgotError');
      const fail = (msg) => {
        if (errBox) {
          errBox.hidden = false;
          errBox.textContent = msg;
        }
        toast(msg, 'error');
      };
      if (!email || !code) return fail('请填写邮箱与验证码');
      const pwErr = checkPassword(password);
      if (pwErr) return fail(pwErr);
      if (password !== confirm) return fail('两次输入的密码不一致');
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const res = await fetch('/api/auth/password/reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '重置失败');
        writeToken(data.token || '');
        state.currentUser = data.user || null;
        gate.mode = '';
        await enterApp();
        toast('密码已重置，已为你自动登录');
      } catch (error) {
        if (btn) btn.disabled = false;
        fail(error.message || '重置失败');
      }
    };
  }

  function renderLogin(message = '') {
    const root = gateRoot();
    if (!root) return;
    root.hidden = false;
    document.body.classList.add('gated');
    const cloud = state.cloudMode;
    const useQr = cloud && state.qrEnabled && !state.isWechat;
    const oneTap = cloud && state.wechatEnabled && state.isWechat;
    const wechatBlock = oneTap
      ? `<div class="wechat-login-box"><a class="btn wechat-login" href="/api/auth/wechat/start">${icon('wechat')} 微信一键登录</a><div class="login-divider"><span>或使用账号密码</span></div></div>`
      : '';
    const qrTabs = useQr
      ? `<div class="login-tabs">
          <button type="button" class="login-tab on" data-login-tab="qr">扫码登录</button>
          <button type="button" class="login-tab" data-login-tab="pwd">账号密码</button>
        </div>`
      : '';
    const qrPane = useQr
      ? `<div class="login-pane" id="qrPane">
          <div class="qr-panel" id="qrPanel"><div class="qr-loading">正在生成二维码…</div></div>
          <p class="qr-hint">用微信「扫一扫」扫描二维码，手机上确认后电脑自动登录。首次使用需在手机上输入一次账号密码完成绑定。</p>
        </div>`
      : '';
    const errBlock = message ? `<div class="gate-error">${esc(message)}</div>` : '';
    root.innerHTML = `<div class="gate-wrap">
      <div class="gate-card login">
        <header class="gate-head login-head">${gateBrand(cloud ? (useQr ? '扫码或账号密码登录' : '请输入账号与密码') : '请输入登录密码')}</header>
        <div class="gate-body">
          ${wechatBlock}${qrTabs}${qrPane}
          ${errBlock}
          <div class="login-pane" id="pwdPane" ${useQr ? 'hidden' : ''}>
            <form id="loginForm" autocomplete="off">
              ${cloud ? '<div class="field"><label>用户名</label><input name="username" autocomplete="username" placeholder="请输入用户名" required></div>' : ''}
              <div class="field"><label>登录密码</label><input name="password" type="password" autocomplete="current-password" placeholder="请输入登录密码" ${cloud ? '' : 'required'}></div>
              <button class="btn primary block" type="submit">${icon('lock')} 登录系统</button>
            </form>
            ${cloud ? '<p class="gate-foot-note"><a href="#" id="forgotPwd">忘记密码？用邮箱验证码重置</a></p>' : ''}
          </div>
          ${cloud ? `<p class="gate-foot-note">还没有账号？<a href="#" id="goRegister">创建新公司 / 加入已有公司</a></p>` : ''}
          <p class="gate-foot-note">${cloud
            ? (state.mailConfigured
                ? '忘记密码可用绑定邮箱自助重置；已绑定微信的账号也可直接扫码登录。'
                : '忘记密码请联系公司管理员；配置发件邮箱后可自助重置。')
            : '密码用于登录系统与恢复备份数据。忘记密码无法找回，可删除 <code>data/db.json</code> 重新初始化（会清空全部数据）。'}</p>
        </div>
      </div>
    </div>`;
    const form = $('#loginForm');
    const first = form ? (form.elements.username || form.elements.password) : null;
    if (first && !useQr) setTimeout(() => first.focus(), 60);
    const regLink = $('#goRegister');
    if (regLink) {
      regLink.onclick = (e) => { e.preventDefault(); showGate('register'); };
    }
    const forgot = $('#forgotPwd');
    if (forgot) {
      forgot.onclick = (e) => { e.preventDefault(); stopQrLogin(); showForgotPassword(); };
    }
    if (useQr) {
      $$('.login-tab').forEach((tab) => {
        tab.onclick = () => {
          const toQr = tab.dataset.loginTab === 'qr';
          $$('.login-tab').forEach((t) => t.classList.toggle('on', t === tab));
          const qrEl = $('#qrPane');
          const pwdEl = $('#pwdPane');
          if (qrEl) qrEl.hidden = !toQr;
          if (pwdEl) pwdEl.hidden = toQr;
          if (toQr) startQrLogin();
          else stopQrLogin();
        };
      });
      startQrLogin();
    }
    if (form) {
      form.onsubmit = async (e) => {
        e.preventDefault();
        const password = form.elements.password.value;
        const username = cloud ? String(form.elements.username.value || '').trim() : '';
        if (!password || (cloud && !username)) return;
        const btn = form.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
          const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(cloud ? { username, password } : { password }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || '登录失败');
          writeToken(data.token || '');
          state.currentUser = data.user || null;
          await enterApp();
        } catch (error) {
          if (btn) btn.disabled = false;
          let box = $('.gate-error');
          if (!box) {
            box = document.createElement('div');
            box.className = 'gate-error';
            const anchor = form.querySelector('button[type="submit"]');
            if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor);
            else form.appendChild(box);
          }
          box.textContent = error.message;
          toast(error.message || '登录失败', 'error');
        }
      };
    }
  }

  /* ------------------------------------------------------------
     版本信息与更新提示：登录后告诉用户这次更新了什么
     ------------------------------------------------------------ */
  const VERSION_SEEN_KEY = 'dingwo.update.seen';
  const VERSION_SNOOZE_KEY = 'dingwo.update.snoozed';

  function applyVersionInfo(info) {
    if (!info) return;
    state.versionInfo = info;
    const label = info.label || `v${info.version}`;
    document.title = `钉我进销存 · ${label}`;
    const line = $('#versionLine');
    if (line) line.textContent = `${label} · ${info.storage || ''}`;
    const badge = $('#editionBadge');
    if (badge) {
      const b = badge.querySelector('b');
      const v = badge.querySelector('span:last-child');
      if (b) b.textContent = info.edition || '单机版';
      if (v) v.textContent = `v${info.version}`;
      badge.setAttribute('aria-label', `版本标识 ${label}，点击查看历史版本`);
      badge.setAttribute('title', '点击查看历史版本与更新内容');
      badge.setAttribute('data-action', 'version-history');
      badge.classList.add('clickable');
    }
  }

  async function loadVersionInfo() {
    try {
      const info = await fetch('/api/version').then((r) => (r.ok ? r.json() : null));
      applyVersionInfo(info);
    } catch (_) {
      applyVersionInfo({ version: '2.3.0', mode: state.cloudMode ? 'cloud' : 'local', edition: state.cloudMode ? '云端版' : '单机版', storage: state.cloudMode ? '数据保存在云端，按公司隔离' : '数据保存在本机' });
    }
  }

  function maybeShowReleaseNotes() {
    const info = state.versionInfo;
    if (!info || state.releaseChecked || !readToken()) return;
    state.releaseChecked = true;
    const version = info.version;
    let seen = '';
    let snoozed = '';
    try { seen = localStorage.getItem(VERSION_SEEN_KEY) || ''; } catch (_) {}
    try { snoozed = localStorage.getItem(VERSION_SNOOZE_KEY) || ''; } catch (_) {}
    if (!version || seen === version || snoozed === version) return;
    const rel = info.release || {};
    const points = Array.isArray(rel.points) && rel.points.length
      ? rel.points.map((p) => `<li>${esc(p)}</li>`).join('')
      : '<li>修复已知问题，提升稳定性。</li>';
    openContentModal({
      title: `已更新到 ${info.edition} v${version}`,
      subtitle: rel.date ? `${rel.date} 更新` : '',
      body: `<div class="release-note">
        <div class="release-head"><span class="release-tag">本次更新</span><h3>${esc(rel.title || '体验优化')}</h3></div>
        <ul class="release-list">${points}</ul>
        <p class="release-tip">如果暂时不想看，可以选「不再提示」，下次重大更新才会再提醒。</p>
      </div>`,
      footer: `<button class="btn ghost" data-action="release-snooze">不再提示</button><div style="flex:1"></div><button class="btn primary" data-action="release-ok">知道了</button>`,
    }, { closable: false });
  }

  /** v2.4.2+：右下角版本号点击——列出全部历史版本与更新时间，点某版本展开该版更新内容 */
  function openVersionHistory() {
    const info = state.versionInfo || {};
    const list = Array.isArray(info.releases) && info.releases.length
      ? info.releases
      : (info.release ? [info.release] : []);
    if (!list.length) return toast('暂无版本历史记录', 'error');
    const current = info.version;
    const items = list.map((r, i) => {
      const points = Array.isArray(r.points) && r.points.length
        ? r.points.map((p) => `<li>${esc(p)}</li>`).join('')
        : '<li>体验优化与问题修复。</li>';
      const isCurrent = r.version === current;
      return `<details class="vh-item"${i === 0 ? ' open' : ''}>
        <summary>
          <span class="vh-ver">v${esc(r.version)}</span>
          ${isCurrent ? '<span class="vh-current">当前版本</span>' : ''}
          <span class="vh-date">${esc(r.date || '')}</span>
          <span class="vh-title">${esc(r.title || '')}</span>
          <span class="vh-caret">${icon('arrow-down')}</span>
        </summary>
        <ul class="release-list">${points}</ul>
      </details>`;
    }).join('');
    openContentModal({
      title: '版本更新历史',
      subtitle: `${info.label || ''} · 共 ${list.length} 个版本，点击版本查看更新内容`,
      body: `<div class="version-history">${items}</div>`,
      footer: `<button class="btn ghost" data-action="vh-collapse-all">全部收起</button><div style="flex:1"></div><button class="btn" data-action="close-modal">关闭</button>`,
      size: 'lg',
    });
  }

  async function enterApp() {
    stopQrLogin();
    hideGate();
    await loadData();
    if (!state.chat.messages.length) {
      state.chat.messages = [welcomeMessage()];
      state.chat.suggestions = CHAT_DEFAULT.slice();
    }
    state.view = currentView();
    state.settingsSection = currentSettingsSection();
    // v1.9.2 建立首个标签（若尚未建立）
    if (!state.tabs.length) {
      const t = newTab(state.view, state.settingsSection, location.hash || hashFor(state.view, state.settingsSection));
      state.activeTabId = t.id;
    }
    render();
    loadVersionInfo().then(maybeShowReleaseNotes);
    setTimeout(maybePromptEmail, 500);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(String(text));
      toast('已复制');
    } catch (_) {
      toast('复制失败，请手动选择复制', 'error');
    }
  }


  /* 手机端/微信内置浏览器：记录真实可视高度（避开浏览器地址栏与键盘），并标记环境 */
  function syncMobileViewport() {
    const ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || '');
    state.isWechat = /MicroMessenger/i.test(ua);
    document.body.classList.toggle('is-wechat', state.isWechat);
    document.body.classList.toggle('is-mobile', /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (window.innerWidth || 0) <= 620);
    const st = document.documentElement && document.documentElement.style;
    if (st && typeof st.setProperty === 'function') {
      st.setProperty('--app-h', `${window.innerHeight || 0}px`);
    }
  }

  async function init() {
    confirmRoot = document.createElement('div');
    confirmRoot.className = 'modal-root confirm-root';
    confirmRoot.style.zIndex = '110';
    document.body.appendChild(confirmRoot);
    syncMobileViewport();
    window.addEventListener('resize', syncMobileViewport);
    window.addEventListener('orientationchange', () => setTimeout(syncMobileViewport, 150));
    state.view = currentView();
    state.settingsSection = currentSettingsSection();
    bindGlobal();
    try {
      const status = await fetch('/api/auth/status').then((r) => r.json());
      state.cloudMode = status.mode === 'cloud';
      await loadVersionInfo();
      state.wechatEnabled = !!(status.wechat && status.wechat.enabled);
      state.wechatName = (status.wechat && status.wechat.name) || '微信';
      state.qrEnabled = !!(status.qrLogin && status.qrLogin.enabled);
      state.mailConfigured = !!(status.mail && status.mail.configured);
      gate.companyName = status.companyName || '';
      if (state.cloudMode && status.needsRegister) {
        showGate('register');
        return;
      }
      if (status.needsSetup) {
        showGate('onboarding');
        return;
      }
      // 微信回调优先处理：ticket 换 token / 首次绑定 / 错误提示
      if (await handleWechatReturn()) return;
      if (!readToken()) {
        showGate('login');
        return;
      }
      await loadData();
      state.currentUser = state.data && state.data.currentUser || null;
      state.chat.messages = [welcomeMessage()];
      state.chat.suggestions = CHAT_DEFAULT.slice();
      render();
      maybeShowReleaseNotes();
    } catch (err) {
      if (gate.mode) return;
      $('#app').innerHTML = `<div class="empty"><div class="empty-orb">${icon('bell')}</div><h3>无法连接本地服务</h3><p>${esc(err.message)}</p><button class="btn" onclick="location.reload()">重新加载</button></div>`;
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
