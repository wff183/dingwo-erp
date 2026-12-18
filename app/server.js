'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const context = require('./lib/context');
const store = require('./lib/store');
const { beijingISO } = require('./lib/util');
const versionInfo = require('./lib/version-info');
const seed = require('./lib/seed');
const registry = require('./lib/registry');
const service = require('./lib/service');
const backup = require('./lib/backup');
const importer = require('./lib/importer');
const docx = require('./lib/docx');
const auth = require('./lib/auth');
const ai = require('./lib/ai');
const wecom = require('./lib/wecom');
const bot = require('./lib/bot');
const wechatOauth = require('./lib/wechat-oauth');
const qrLogin = require('./lib/qr-login');
const qrCode = require('./lib/qr');
const mailer = require('./lib/mailer');
const emailCode = require('./lib/email-code');
const { createChat } = require('./lib/chat');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const BODY_LIMIT = 12 * 1024 * 1024;
// 上传的账套文件以 base64 传输，留出 4/3 膨胀余量
const UPLOAD_BODY_LIMIT = 40 * 1024 * 1024;

const DEMO_MODE = process.env.XINGCHEN_DEMO === '1';
const seedFactory = DEMO_MODE ? seed.buildDemo : seed.build;

store.init(seedFactory);
backup.createStartup();
const chat = createChat();

function botSession(token) {
  const tenant = bot.resolveTenant(token);
  if (!tenant) {
    const err = new Error('机器人 Token 不正确或未绑定账套');
    err.status = 403;
    throw err;
  }
  context.set({ tenantId: tenant.tenantId, userId: 'bot', role: 'bot' });
  return tenant;
}

async function botHandleText(session, text, chatKey, extra = {}) {
  const command = bot.parseCommand(text);
  if (command === 'confirm' || command === 'cancel') {
    const pendingId = String(extra.pendingId || bot.lastPending(chatKey, session.tenantId) || '');
    if (!pendingId) return { ok: false, action: command, text: '当前没有待确认的预览，请先发一句开单指令。' };
    bot.verifyPending(pendingId, session.tenantId);
    const out = chat.confirm(pendingId, command === 'confirm');
    bot.forgetPending(pendingId);
    bot.forgetChat(chatKey, session.tenantId);
    return {
      ok: !out.error,
      action: command,
      text: bot.formatConfirm(out),
      pendingId,
      cards: out.cards || [],
    };
  }
  const reply = await chat.handle(text, { history: extra.history });
  if (reply && reply.pendingId) {
    bot.rememberPending(reply.pendingId, session.tenantId);
    bot.rememberChat(chatKey, session.tenantId, reply.pendingId);
  }
  return {
    ok: true,
    action: 'preview',
    text: bot.formatReply(reply),
    rawText: (reply && reply.text) || '',
    pendingId: (reply && reply.pendingId) || '',
    cards: (reply && reply.cards) || [],
    entries: (reply && reply.entries) || [],
    engine: (reply && reply.engine) || 'local',
    engineLabel: (reply && reply.engineLabel) || '本地规则',
    model: (reply && reply.model) || '',
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendRedirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function sendHtml(res, status, html) {
  const body = Buffer.from(html, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** 按反向代理头推导站点根地址，用于拼二维码里的链接 */
function originOf(req) {
  const headers = (req && req.headers) || {};
  const proto = String(headers['x-forwarded-proto'] || (req && req.socket && req.socket.encrypted ? 'https' : 'http'))
    .split(',')[0]
    .trim() || 'http';
  const host = String(headers['x-forwarded-host'] || headers.host || '127.0.0.1').split(',')[0].trim();
  return `${proto}://${host}`;
}

function isWechatUA(req) {
  return /MicroMessenger/i.test(String((req.headers && req.headers['user-agent']) || ''));
}

/** 校验邮箱验证码（注册/绑定/找回共用），失败抛 400 */
function assertEmailCode(email, purpose, code) {
  if (!emailCode.isValid(email)) throw Object.assign(new Error('请填写正确的邮箱地址'), { status: 400 });
  const r = emailCode.verify(email, purpose, code);
  if (!r.ok) throw Object.assign(new Error(r.reason), { status: 400 });
}

/** 注册前先查重，避免验证码被无谓消耗 */
function precheckRegister(body, usernameField) {
  const uname = String(body[usernameField] || '').trim().toLowerCase();
  if (uname && registry.findUserByUsername(uname)) {
    throw Object.assign(new Error('用户名已被使用'), { status: 409 });
  }
  if (body.email && registry.findUserByEmail(body.email)) {
    throw Object.assign(new Error('该邮箱已绑定其他账号'), { status: 409 });
  }
}

/** 扫码后手机端看到的极简结果页（不加载前端应用，省流量） */
function phoneNoticeHTML({ title, message, tone = 'ok', extra = '' }) {
  const color = tone === 'error' ? '#d64545' : '#0a7d43';
  const bg = tone === 'error' ? '#fdf2f2' : '#f0faf4';
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title}</title>
<style>
  html,body{margin:0;height:100%}
  body{display:flex;align-items:center;justify-content:center;background:#eef2f9;
    font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;padding:24px;box-sizing:border-box}
  .card{background:#fff;border-radius:16px;padding:30px 24px;max-width:360px;width:100%;
    box-shadow:0 18px 50px -20px rgba(20,32,64,.35);text-align:center}
  .mark{width:54px;height:54px;border-radius:16px;margin:0 auto 16px;display:grid;place-items:center;
    background:${bg};color:${color};font-size:26px;font-weight:700}
  h1{font-size:18px;margin:0 0 8px;color:#1b2540}
  p{margin:0;font-size:13px;line-height:1.7;color:#6b7a99}
  .extra{margin-top:14px;font-size:12px;color:#9aa8c4}
</style></head><body><div class="card">
<div class="mark">${tone === 'error' ? '!' : '✓'}</div>
<h1>${title}</h1><p>${message}</p>${extra ? `<div class="extra">${extra}</div>` : ''}
</div></body></html>`;
}

/** 只允许站内路径，避免微信回调被拿来做开放重定向 */
function safeLocalPath(input) {
  const raw = String(input || '').trim();
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw.slice(0, 300);
}

function sendDownload(res, filename, content, type) {
  const body = Buffer.from(content, 'utf8');
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求内容过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(Object.assign(new Error('请求 JSON 格式不正确'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function readRawBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求内容过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 静态资源内存缓存：按文件 mtime 失效，避免每次请求都读磁盘
const staticCache = new Map();
const STATIC_CACHE_LIMIT = 100;

function sendFile(res, filePath, data) {
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
  });
  res.end(data);
}

function serveFileCached(res, filePath, onMissing) {
  fs.stat(filePath, (statErr, stat) => {
    if (statErr) return onMissing();
    const cached = staticCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return sendFile(res, filePath, cached.data);
    fs.readFile(filePath, (err, data) => {
      if (err) return onMissing();
      if (staticCache.size >= STATIC_CACHE_LIMIT) staticCache.clear();
      staticCache.set(filePath, { mtimeMs: stat.mtimeMs, data });
      sendFile(res, filePath, data);
    });
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  serveFileCached(res, filePath, () => {
    // 单页应用：未知路径回退到 index.html
    if (!path.extname(filePath)) {
      serveFileCached(res, path.join(PUBLIC_DIR, 'index.html'), () => {
        res.writeHead(404);
        res.end('Not Found');
      });
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });
}

/**
 * 统一恢复流程：覆盖账套后仍保留当前登录密码与首次引导状态，
 * 避免旧备份把用户锁在系统外面。
 */
function applyRestore(name) {
  const prevAuth = store.get().auth;
  const prevOnboarding = store.get().onboarding;
  const restored = backup.restore(name);
  store.reload();
  const current = store.get();
  current.auth = prevAuth;
  if (prevOnboarding && prevOnboarding.done) current.onboarding = prevOnboarding;
  store.save();
  return restored;
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (pathname === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, time: beijingISO() });
  }

  // 版本与本次更新说明（免登录，启动即可读取；云端/单机标识由服务端决定）
  if (pathname === '/api/version' && method === 'GET') {
    return sendJson(res, 200, versionInfo.publicInfo(store.isCloud()));
  }

  /* ---------- 登录与首次引导（免鉴权） ---------- */
  if (pathname === '/api/auth/status' && method === 'GET') {
    const wechat = { enabled: wechatOauth.isEnabled(), name: wechatOauth.config().name || '微信' };
    if (store.isCloud()) {
      const reg = registry.ensure();
      const hasTenants = reg.tenants.length > 0;
      return sendJson(res, 200, {
        mode: 'cloud',
        initialized: hasTenants,
        onboardingDone: hasTenants,
        needsSetup: false,
        needsRegister: !hasTenants,
        companyName: hasTenants ? reg.tenants[0].companyName : '',
        wechat,
        // v2.3.0：电脑端扫码登录依赖公众号网页授权，同一开关
        qrLogin: { enabled: wechatOauth.isEnabled() },
        mail: { configured: mailer.status().configured },
      });
    }
    const ob = service.onboardingState();
    return sendJson(res, 200, {
      mode: 'local',
      initialized: auth.isInitialized(),
      onboardingDone: ob.done,
      companyName: ob.companyName,
      needsSetup: !auth.isInitialized() || !ob.done,
      wechat,
    });
  }

  /* 云端：注册新公司 */
  if (pathname === '/api/auth/register/company' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版，不支持注册'), { status: 400 });
    const body = await readBody(req);
    if (body.termsAccepted !== true) throw Object.assign(new Error('请先阅读并同意用户须知'), { status: 400 });
    // v2.3.0：注册必须绑定并验证邮箱，用于以后找回密码
    if (!String(body.email || '').trim()) {
      throw Object.assign(new Error('请填写邮箱并获取验证码'), { status: 400 });
    }
    precheckRegister(body, 'ownerUsername');
    const pwProblem = registry.validatePassword(body.password);
    if (pwProblem) throw Object.assign(new Error(pwProblem), { status: 400 });
    assertEmailCode(body.email, 'register', body.emailCode);
    const created = registry.createTenant(body);
    // 用 seed 初始化该租户的空白账套，并写入公司信息
    const file = registry.tenantDataFile(created.tenantId);
    const blank = seed.buildBlank();
    blank.settings = {
      ...blank.settings,
      companyName: String(body.companyName || '').trim(),
      taxNo: String(body.taxNo || '').trim(),
      phone: String(body.phone || '').trim(),
      address: String(body.address || '').trim(),
      operator: String(body.ownerName || created.username).trim(),
    };
    blank.onboarding = { done: true, acceptedAt: beijingISO(), version: 1 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(blank), 'utf8');
    const user = registry.findUserByUsername(created.username);
    const token = auth.issueToken({ userId: user.id, username: user.username, tenantId: created.tenantId, role: 'owner' });
    return sendJson(res, 201, {
      ok: true, token,
      companyName: blank.settings.companyName,
      warning: created.similar ? `检测到相似公司「${created.similar}」，已按新公司创建` : '',
    });
  }

  /* 云端：加入已有公司 */
  if (pathname === '/api/auth/register/join' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版，不支持注册'), { status: 400 });
    const body = await readBody(req);
    if (body.termsAccepted !== true) throw Object.assign(new Error('请先阅读并同意用户须知'), { status: 400 });
    if (!String(body.email || '').trim()) {
      throw Object.assign(new Error('请填写邮箱并获取验证码'), { status: 400 });
    }
    precheckRegister(body, 'username');
    const pwProblem = registry.validatePassword(body.password);
    if (pwProblem) throw Object.assign(new Error(pwProblem), { status: 400 });
    assertEmailCode(body.email, 'register', body.emailCode);
    // v2.3.14 改为「申请加入」：管理员核对信息并分配岗位后才开通账号
    const joined = registry.requestJoin(body);
    return sendJson(res, 201, {
      ok: true,
      pending: true,
      companyName: joined.companyName,
      message: '申请已提交，请等待该公司套账管理员核对信息并分配岗位',
    });
  }

  /* 云端：查询本公司成员（需登录，放在鉴权之后） */

  if (pathname === '/api/auth/setup' && method === 'POST') {
    if (auth.isInitialized() && service.onboardingState().done) {
      throw Object.assign(new Error('系统已完成初始化，请直接登录'), { status: 400 });
    }
    const body = await readBody(req);
    if (body.termsAccepted !== true) {
      throw Object.assign(new Error('请先阅读并同意用户须知'), { status: 400 });
    }
    auth.setPassword(String(body.password || ''));
    service.completeOnboarding(body);
    const token = auth.issueToken();
    return sendJson(res, 201, {
      ok: true,
      token,
      settings: service.bootstrap().settings,
    });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readBody(req);
    if (store.isCloud()) {
      const user = registry.findUserByUsername(body.username);
      if (!user) throw Object.assign(new Error('用户名或密码不正确'), { status: 401 });
      if (!registry.verifyUser(user, body.password)) {
        throw Object.assign(new Error('用户名或密码不正确'), { status: 401 });
      }
      const tenant = registry.findTenant(user.tenantId);
      const token = auth.issueToken({
        userId: user.id, username: user.username, tenantId: user.tenantId,
        role: user.role, companyName: tenant ? tenant.companyName : '',
      });
      return sendJson(res, 200, {
        ok: true, token,
        user: { username: user.username, name: user.name, role: user.role },
      });
    }
    if (!auth.isInitialized()) {
      throw Object.assign(new Error('系统还未初始化，请先完成首次设置'), { status: 400 });
    }
    if (!auth.verifyPassword(String(body.password || ''))) {
      throw Object.assign(new Error('密码不正确'), { status: 401 });
    }
    const token = auth.issueToken();
    return sendJson(res, 200, { ok: true, token });
  }

  /* ---------- v2.3.0 邮箱验证码与找回密码（免鉴权） ---------- */
  if (pathname === '/api/auth/email/code' && method === 'POST') {
    const body = await readBody(req);
    const purpose = String(body.purpose || 'reset');
    if (!['register', 'reset'].includes(purpose)) {
      throw Object.assign(new Error('验证码用途不正确'), { status: 400 });
    }
    const email = emailCode.normalize(body.email);
    if (!emailCode.isValid(email)) throw Object.assign(new Error('请填写正确的邮箱地址'), { status: 400 });
    if (store.isCloud()) {
      const exists = !!registry.findUserByEmail(email);
      if (purpose === 'register' && exists) {
        throw Object.assign(new Error('该邮箱已绑定其他账号，请直接登录或换一个邮箱'), { status: 409 });
      }
      if (purpose === 'reset' && !exists) {
        throw Object.assign(new Error('该邮箱还没有绑定账号，请联系公司管理员确认'), { status: 404 });
      }
    } else if (purpose === 'reset') {
      throw Object.assign(new Error('单机版没有账号体系，忘记密码请参考使用说明重置'), { status: 400 });
    }
    // 先做发信频率检查，避免把 SMTP 打爆
    const block = emailCode.checkSendable(email, purpose);
    if (block) throw Object.assign(new Error(block), { status: 429 });
    const sent = await emailCode.send(email, purpose, purpose === 'reset' ? '找回登录密码' : '');
    return sendJson(res, 200, {
      ok: true,
      masked: sent.masked,
      expiresIn: sent.expiresIn,
      message: `验证码已发送到 ${sent.masked}，${sent.expiresIn} 分钟内有效`,
    });
  }

  if (pathname === '/api/auth/password/reset' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('单机版没有账号体系，请参考使用说明重置密码'), { status: 400 });
    const body = await readBody(req);
    const user = registry.findUserByEmail(body.email);
    if (!user) throw Object.assign(new Error('该邮箱还没有绑定账号'), { status: 404 });
    // 先校验密码强度再消耗验证码，避免用户输错密码后还要重新获取验证码
    const pwErr = registry.validatePassword(body.password);
    if (pwErr) throw Object.assign(new Error(pwErr), { status: 400 });
    const checked = emailCode.verify(body.email, 'reset', body.code);
    if (!checked.ok) throw Object.assign(new Error(checked.reason), { status: 400 });
    if (user.status !== 'active') throw Object.assign(new Error('该账号已停用，请联系公司管理员'), { status: 403 });
    registry.changePassword(user.id, String(body.password || ''));
    const tenant = registry.findTenant(user.tenantId);
    const token = auth.issueToken({
      userId: user.id, username: user.username, tenantId: user.tenantId,
      role: user.role, companyName: tenant ? tenant.companyName : '',
    });
    return sendJson(res, 200, {
      ok: true, token,
      user: { username: user.username, name: user.name, role: user.role },
    });
  }

  /* ---------- v2.3.0 电脑端扫码登录（免鉴权） ---------- */
  if (pathname === '/api/auth/qr/create' && method === 'POST') {
    if (!store.isCloud() || !wechatOauth.isEnabled()) {
      throw Object.assign(new Error('扫码登录需要先在云端启用微信免登'), { status: 400 });
    }
    const created = qrLogin.create();
    const link = `${originOf(req)}/api/auth/qr/go?scene=${created.scene}`;
    return sendJson(res, 200, {
      ok: true,
      scene: created.scene,
      expireAt: Date.now() + created.expiresIn * 1000,
      expiresIn: created.expiresIn,
      link,
      svg: qrCode.svg(link, { level: 'M', margin: 1, alt: '微信扫码登录' }),
    });
  }

  if (pathname === '/api/auth/qr/status' && method === 'GET') {
    const rec = qrLogin.takeTicket(url.searchParams.get('scene'));
    if (rec.status === 'confirmed' && rec.ticket) {
      return sendJson(res, 200, { status: 'confirmed', ticket: rec.ticket });
    }
    return sendJson(res, 200, { status: rec.status });
  }

  if (pathname === '/api/auth/qr/go' && method === 'GET') {
    const scene = String(url.searchParams.get('scene') || '');
    if (!store.isCloud() || !wechatOauth.isEnabled()) {
      return sendHtml(res, 400, phoneNoticeHTML({
        title: '扫码登录未启用', message: '请使用账号密码登录，或联系管理员启用微信免登。', tone: 'error',
      }));
    }
    if (!qrLogin.get(scene)) {
      return sendHtml(res, 410, phoneNoticeHTML({
        title: '二维码已过期', message: '请回到电脑刷新二维码后重新扫码。', tone: 'error',
      }));
    }
    if (!isWechatUA(req)) {
      return sendHtml(res, 200, phoneNoticeHTML({
        title: '请用微信扫码',
        message: '这个链接只能从微信打开。请回到电脑，用微信「扫一扫」扫描登录页的二维码。',
        tone: 'error',
        extra: '如果已经在微信里，请确认不是复制到其他浏览器打开',
      }));
    }
    const state = wechatOauth.createState({ mode: 'qr', scene });
    return sendRedirect(res, wechatOauth.authorizeUrl(state, wechatOauth.callbackUrl(req)));
  }

  /* ---------- v2.2.5 微信免登（公众号网页授权，免鉴权入口） ---------- */
  if (pathname === '/api/auth/wechat/start' && method === 'GET') {
    if (!store.isCloud() || !wechatOauth.isEnabled()) {
      return sendRedirect(res, `/?wx_error=${encodeURIComponent('微信免登未启用，请使用账号密码登录')}`);
    }
    const redirect = safeLocalPath(url.searchParams.get('redirect') || '/');
    const state = wechatOauth.createState({ mode: 'login', redirect });
    return sendRedirect(res, wechatOauth.authorizeUrl(state, wechatOauth.callbackUrl(req)));
  }

  if (pathname === '/api/auth/wechat/callback' && method === 'GET') {
    const fail = (message) => sendRedirect(res, `/?wx_error=${encodeURIComponent(message)}`);
    if (!store.isCloud() || !wechatOauth.isEnabled()) return fail('微信免登未启用');
    if (url.searchParams.get('error')) return fail('你已取消微信授权');
    const state = wechatOauth.takeState(url.searchParams.get('state'));
    if (!state) return fail('微信授权已过期，请重新发起');
    const code = String(url.searchParams.get('code') || '');
    if (!code) return fail('微信没有返回授权码，请重试');
    let wx = null;
    try {
      wx = await wechatOauth.exchangeCode(code);
    } catch (err) {
      return fail(err.message || '微信授权失败，请重试');
    }

    // 已登录状态下发起的绑定：直接绑到 state 里的用户
    if (state.mode === 'bind') {
      const target = registry.findUser(state.userId);
      if (!target || target.status !== 'active') return fail('当前账号不可用，请重新登录后再绑定');
      try {
        registry.bindWechat(target.id, { openid: wx.openid, unionid: wx.unionid });
      } catch (err) {
        return fail(err.message || '微信绑定失败');
      }
      return sendRedirect(res, '/?wx_bound=1');
    }

    // 电脑端扫码登录：手机只负责「确认身份」，电脑轮询取票
    if (state.mode === 'qr') {
      const done = (tone, title, message, extra) => sendHtml(res, 200, phoneNoticeHTML({ tone, title, message, extra }));
      const scene = String(state.scene || '');
      if (!qrLogin.get(scene)) {
        return done('error', '二维码已过期', '请回到电脑刷新二维码后重新扫码。');
      }
      const qrUser = registry.findUserByWechat(wx.openid, wx.unionid);
      if (!qrUser) {
        // 该微信还没绑定账号：让手机完成一次账号绑定，绑定后自动确认电脑登录
        const ticket = wechatOauth.createTicket({
          kind: 'bind', openid: wx.openid, unionid: wx.unionid, scene,
        });
        return sendRedirect(res, `/?qr_bind=${encodeURIComponent(ticket)}`);
      }
      if (qrUser.status !== 'active') {
        return done('error', '账号已停用', '请联系公司管理员后再试。');
      }
      qrLogin.confirm(scene, qrUser.id);
      const ticket = wechatOauth.createTicket({ kind: 'login', userId: qrUser.id });
      qrLogin.attachTicket(scene, ticket);
      return done('ok', '已确认登录', `电脑端正在进入「${qrUser.name || qrUser.username}」的账号。`, '可以直接关闭本页面');
    }

    const user = registry.findUserByWechat(wx.openid, wx.unionid);
    if (!user) {
      // 首次使用：发一张 5 分钟的一次性绑定凭证，前端让用户输一次账号密码
      const ticket = wechatOauth.createTicket({ kind: 'bind', openid: wx.openid, unionid: wx.unionid });
      return sendRedirect(res, `/?wx_bind=${encodeURIComponent(ticket)}`);
    }
    if (user.status !== 'active') return fail('该账号已停用，请联系公司管理员');
    const ticket = wechatOauth.createTicket({ kind: 'login', userId: user.id });
    return sendRedirect(res, `/?wx_ticket=${encodeURIComponent(ticket)}`);
  }

  if (pathname === '/api/auth/wechat/exchange' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版，不支持微信免登'), { status: 400 });
    const body = await readBody(req);
    const rec = wechatOauth.takeTicket(body.ticket);
    if (!rec || rec.kind !== 'login') {
      throw Object.assign(new Error('微信登录凭证已过期，请重新发起微信登录'), { status: 400 });
    }
    const user = registry.findUser(rec.userId);
    if (!user || user.status !== 'active') {
      throw Object.assign(new Error('账号不存在或已停用'), { status: 403 });
    }
    const tenant = registry.findTenant(user.tenantId);
    const token = auth.issueToken({
      userId: user.id, username: user.username, tenantId: user.tenantId,
      role: user.role, companyName: tenant ? tenant.companyName : '',
    });
    return sendJson(res, 200, {
      ok: true, token,
      user: { username: user.username, name: user.name, role: user.role },
    });
  }

  if (pathname === '/api/auth/wechat/bind' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版，不支持微信免登'), { status: 400 });
    const body = await readBody(req);
    const rec = wechatOauth.peekTicket(body.ticket);
    if (!rec || rec.kind !== 'bind') {
      throw Object.assign(new Error('微信绑定凭证已过期，请重新从微信进入'), { status: 400 });
    }
    const user = registry.findUserByUsername(body.username);
    if (!user || !registry.verifyUser(user, String(body.password || ''))) {
      wechatOauth.failTicket(body.ticket);
      throw Object.assign(new Error('用户名或密码不正确'), { status: 401 });
    }
    if (user.status !== 'active') throw Object.assign(new Error('该账号已停用，请联系公司管理员'), { status: 403 });
    registry.bindWechat(user.id, { openid: rec.openid, unionid: rec.unionid });
    wechatOauth.consumeTicket(body.ticket);
    // 扫码登录时顺带完成的绑定：同时确认电脑端登录
    const qrConfirmed = !!rec.scene;
    if (qrConfirmed) {
      qrLogin.confirm(rec.scene, user.id);
      qrLogin.attachTicket(rec.scene, wechatOauth.createTicket({ kind: 'login', userId: user.id }));
    }
    const tenant = registry.findTenant(user.tenantId);
    const token = auth.issueToken({
      userId: user.id, username: user.username, tenantId: user.tenantId,
      role: user.role, companyName: tenant ? tenant.companyName : '',
    });
    return sendJson(res, 200, {
      ok: true, token, qrConfirmed,
      user: { username: user.username, name: user.name, role: user.role },
    });
  }

  /* ---------- 统一机器人入口（Token 鉴权，无需登录，云端可用） ---------- */
  if (pathname === '/api/bot/message' && method === 'POST') {
    const body = await readBody(req);
    const session = botSession(body.token);
    const text = String(body.text || '').trim();
    const chatKey = String(body.chatId || 'api');
    const out = await botHandleText(session, text, chatKey, { pendingId: body.pendingId, history: body.history });
    if (body.push && wecom.getConfig().replyEnabled) {
      wecom.notifyText('botReply', 'AI 回复', [out.text]).catch(() => {});
    }
    return sendJson(res, 200, out);
  }

  if (pathname === '/api/bot/confirm' && method === 'POST') {
    const body = await readBody(req);
    const session = botSession(body.token);
    const chatKey = String(body.chatId || 'api');
    const pendingId = String(body.pendingId || bot.lastPending(chatKey, session.tenantId) || '');
    if (!pendingId) return sendJson(res, 200, { ok: false, text: '当前没有待确认的预览，请先发一句开单指令。' });
    bot.verifyPending(pendingId, session.tenantId);
    const out = chat.confirm(pendingId, body.ok !== false);
    bot.forgetPending(pendingId);
    bot.forgetChat(chatKey, session.tenantId);
    return sendJson(res, 200, {
      ok: !out.error,
      action: body.ok === false ? 'cancel' : 'confirm',
      text: bot.formatConfirm(out),
      pendingId,
      cards: out.cards || [],
    });
  }

  /* ---------- 飞书企业自建应用：事件订阅 / 挑战验证 / 消息回复 ---------- */
  if (pathname === '/api/bot/feishu/event' && method === 'POST') {
    const rawBody = await readRawBody(req);
    let body = {};
    try { body = JSON.parse(rawBody); } catch (_) { /* 交由签名校验拒绝 */ }
    const h = req.headers;
    const session = bot.resolveTenantByFeishu({
      rawBody, body,
      signature: h['x-lark-signature'],
      timestamp: h['x-lark-request-timestamp'],
      nonce: h['x-lark-request-nonce'],
    });
    if (!session) return sendJson(res, 403, { error: '飞书事件未匹配到账套或签名不正确' });
    context.set({ tenantId: session.tenantId, userId: 'bot', role: 'bot' });
    const cfg = bot.getConfig().feishu;
    const event = bot.parseFeishuEvent(body, cfg);
    if (event && event.challenge) return sendJson(res, 200, { challenge: event.challenge });
    if (!event || !event.chatId) return sendJson(res, 200, { ok: true, ignored: true });
    const out = await botHandleText(session, event.text, `feishu:${event.chatId}`);
    await bot.replyFeishu(cfg, event.chatId, out.text);
    return sendJson(res, 200, { ok: true, ...out });
  }

  /* ---------- 企业微信自建应用：回调验证 / 消息接收 / 回复 ---------- */
  if (pathname === '/api/bot/wecom/event' && (method === 'GET' || method === 'POST')) {
    const rawBody = await readRawBody(req);
    const q = {
      msg_signature: url.searchParams.get('msg_signature') || '',
      timestamp: url.searchParams.get('timestamp') || '',
      nonce: url.searchParams.get('nonce') || '',
      echostr: url.searchParams.get('echostr') || '',
    };
    let encrypted = '';
    try { encrypted = JSON.parse(rawBody).encrypt || ''; } catch (_) {
      const m = String(rawBody).match(/<Encrypt>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/Encrypt>/);
      encrypted = m ? m[1] : '';
    }
    const session = bot.resolveTenantByWecom({ encrypted, signature: q.msg_signature, timestamp: q.timestamp, nonce: q.nonce });
    if (!session) return sendJson(res, 403, { error: '企微回调未匹配到账套或签名不正确' });
    context.set({ tenantId: session.tenantId, userId: 'bot', role: 'bot' });
    const cfg = bot.getConfig().wecom;
    const event = bot.parseWecomEvent(rawBody, q, cfg);
    if (event && event.echostr) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(event.echostr);
    }
    if (!event || !event.chatId) return sendJson(res, 200, { ok: true, ignored: true });
    if (bot.isDuplicateMsgid(event.msgid)) return sendJson(res, 200, { ok: true, ignored: true, duplicate: true });
    const out = await botHandleText(session, event.text, `wecom:${event.chatId}`);
    if (event.responseUrl) await bot.replyWecomResponse(event.responseUrl, out.text);
    else await bot.replyWecom(cfg, event.userId || event.chatId, out.text);
    return sendJson(res, 200, { ok: true, ...out });
  }

  /* ---------- 以下接口均需登录 ---------- */
  const token = req.headers['x-auth-token'] || url.searchParams.get('token') || '';
  if (!auth.checkToken(String(token))) {
    return sendJson(res, 401, { error: '登录已过期，请重新登录', code: 'AUTH_REQUIRED' });
  }
  // 设置当前请求的租户上下文，store/service 自动路由到对应账套
  const session = auth.sessionOf(String(token));
  if (session && session.tenantId) {
    context.set({ tenantId: session.tenantId, userId: session.userId, role: session.role });
  }
  // v2.3.14 岗位权限统一校验：管理员、单机版、未关联岗位成员保持原有行为
  service.checkStaffAccess(session, method, pathname);

  if (pathname === '/api/auth/logout' && method === 'POST') {
    auth.revokeToken(String(token));
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/auth/password' && method === 'PATCH') {
    const body = await readBody(req);
    if (store.isCloud()) {
      const user = registry.findUser(session.userId);
      if (!user || !registry.verifyUser(user, String(body.oldPassword || ''))) {
        throw Object.assign(new Error('原密码不正确'), { status: 400 });
      }
      registry.changePassword(session.userId, String(body.newPassword || ''));
      return sendJson(res, 200, { ok: true });
    }
    if (!auth.verifyPassword(String(body.oldPassword || ''))) {
      throw Object.assign(new Error('原密码不正确'), { status: 400 });
    }
    auth.setPassword(String(body.newPassword || ''));
    store.save();
    const newToken = auth.issueToken();
    return sendJson(res, 200, { ok: true, token: newToken });
  }

  /* 云端：成员管理（仅 owner 可操作） */
  if (pathname === '/api/auth/users' && method === 'GET') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    return sendJson(res, 200, { users: registry.listUsers(session.tenantId), role: session.role });
  }
  if (pathname === '/api/auth/users' && method === 'PATCH') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    if (session.role !== 'owner') throw Object.assign(new Error('仅管理员可操作'), { status: 403 });
    const body = await readBody(req);
    const target = registry.findUser(body.id);
    if (!target || target.tenantId !== session.tenantId) throw Object.assign(new Error('成员不存在'), { status: 404 });
    if (target.id === session.userId) throw Object.assign(new Error('不能停用自己'), { status: 400 });
    registry.setUserStatus(body.id, body.status === 'active' ? 'active' : 'disabled');
    auth.revokeUserTokens(body.id);
    return sendJson(res, 200, { ok: true, users: registry.listUsers(session.tenantId) });
  }

  /* ---------- v2.3.0 当前账号邮箱绑定（需登录） ---------- */
  if (pathname === '/api/account/email' && method === 'GET') {
    if (!store.isCloud()) throw Object.assign(new Error('单机版没有账号体系'), { status: 400 });
    const bind = registry.emailBindingOf(session.userId);
    return sendJson(res, 200, {
      email: (bind && bind.email) || '',
      verifiedAt: (bind && bind.verifiedAt) || '',
      mail: mailer.status(),
    });
  }

  if (pathname === '/api/account/email/code' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('单机版没有账号体系'), { status: 400 });
    const body = await readBody(req);
    const email = emailCode.normalize(body.email);
    if (!emailCode.isValid(email)) throw Object.assign(new Error('请填写正确的邮箱地址'), { status: 400 });
    const owner = registry.findUserByEmail(email);
    if (owner && owner.id !== session.userId) {
      throw Object.assign(new Error('该邮箱已绑定其他账号'), { status: 409 });
    }
    const block = emailCode.checkSendable(email, 'bind');
    if (block) throw Object.assign(new Error(block), { status: 429 });
    const sent = await emailCode.send(email, 'bind', `账号 ${session.username || ''}`.trim());
    return sendJson(res, 200, {
      ok: true, masked: sent.masked, expiresIn: sent.expiresIn,
      message: `验证码已发送到 ${sent.masked}，${sent.expiresIn} 分钟内有效`,
    });
  }

  if (pathname === '/api/account/email' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('单机版没有账号体系'), { status: 400 });
    const body = await readBody(req);
    const email = emailCode.normalize(body.email);
    const checked = emailCode.verify(email, 'bind', body.code);
    if (!checked.ok) throw Object.assign(new Error(checked.reason), { status: 400 });
    const saved = registry.setEmail(session.userId, email);
    return sendJson(res, 200, { ok: true, email: saved.email, verifiedAt: saved.verifiedAt });
  }

  if (pathname === '/api/account/email' && method === 'DELETE') {
    if (!store.isCloud()) throw Object.assign(new Error('单机版没有账号体系'), { status: 400 });
    registry.clearEmail(session.userId);
    return sendJson(res, 200, { ok: true, email: '' });
  }

  /* ---------- v2.2.5 微信免登：当前账号绑定状态与解绑 ---------- */
  if (pathname === '/api/auth/wechat/binding' && method === 'GET') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    const wx = registry.wechatBindingOf(session.userId);
    return sendJson(res, 200, {
      enabled: wechatOauth.isEnabled(),
      bound: !!wx,
      boundAt: wx ? wx.boundAt : '',
      nickname: wx ? wx.nickname || '' : '',
    });
  }

  if (pathname === '/api/auth/wechat/bind-start' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    if (!wechatOauth.isEnabled()) {
      throw Object.assign(new Error('微信免登还未配置，请联系系统管理员'), { status: 400 });
    }
    const state = wechatOauth.createState({ mode: 'bind', userId: session.userId });
    return sendJson(res, 200, {
      ok: true,
      url: wechatOauth.authorizeUrl(state, wechatOauth.callbackUrl(req)),
    });
  }

  if (pathname === '/api/auth/wechat/unbind' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    registry.unbindWechat(session.userId);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/bootstrap' && method === 'GET') {
    return sendJson(res, 200, service.bootstrapFor(session));
  }

  /* ---------- v2.3.14 岗位与权限（GET 所有登录者可读，用于前端按权限渲染） ---------- */
  if (pathname === '/api/staff' && method === 'GET') {
    return sendJson(res, 200, service.staffState(session));
  }
  if (pathname === '/api/staff' && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateStaff(body, session));
  }
  if (pathname === '/api/staff/join-requests' && method === 'GET') {
    if (!store.isCloud()) return sendJson(res, 200, { requests: [] });
    if (!service.staffState(session).isOwner) throw Object.assign(new Error('仅套账管理员可查看加入申请'), { status: 403 });
    return sendJson(res, 200, { requests: registry.listJoinRequests(session.tenantId) });
  }
  const jrMatch = pathname.match(/^\/api\/staff\/join-requests\/([^/]+)\/decide$/);
  if (jrMatch && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    if (session.role !== 'owner') throw Object.assign(new Error('仅套账管理员可审核加入申请'), { status: 403 });
    const body = await readBody(req);
    const decision = body.decision === 'reject' ? 'reject' : 'approve';
    const decided = registry.decideJoinRequest({
      id: decodeURIComponent(jrMatch[1]),
      tenantId: session.tenantId,
      decision,
      adminUserId: session.userId,
      roleId: body.roleId,
      reason: body.reason,
    });
    if (decided.status === 'approved') service.approveJoinMember(decided, session);
    return sendJson(res, 200, { ok: true, ...decided, staff: service.staffState(session) });
  }
  if (pathname === '/api/org-binding' && method === 'GET') {
    if (!store.isCloud()) return sendJson(res, 200, { orgBinding: null });
    return sendJson(res, 200, { orgBinding: registry.orgBindingOf(session.tenantId) });
  }
  if (pathname === '/api/org-binding' && method === 'PATCH') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    if (session.role !== 'owner') throw Object.assign(new Error('仅套账管理员可绑定组织'), { status: 403 });
    const body = await readBody(req);
    return sendJson(res, 200, { ok: true, orgBinding: registry.setOrgBinding(session.tenantId, body) });
  }
  if (pathname === '/api/auth/tenants' && method === 'GET') {
    if (!store.isCloud()) return sendJson(res, 200, { tenants: [] });
    return sendJson(res, 200, {
      tenants: registry.tenantsOfUser(session.userId).map((t) => ({
        id: t.id, companyName: t.companyName, active: t.id === session.tenantId,
      })),
    });
  }
  if (pathname === '/api/auth/switch-tenant' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    const body = await readBody(req);
    const switched = registry.switchTenant(session.userId, String(body.tenantId || ''));
    const newToken = auth.issueToken({
      userId: session.userId, username: session.username,
      tenantId: switched.tenantId, role: session.role,
    });
    return sendJson(res, 200, { ok: true, token: newToken, ...switched });
  }
  if (pathname === '/api/auth/bind-external' && method === 'POST') {
    if (!store.isCloud()) throw Object.assign(new Error('当前为单机版'), { status: 400 });
    const body = await readBody(req);
    const bound = registry.bindExternal(session.userId, body);
    const activeTenantId = bound.activeTenantId || session.tenantId;
    const newToken = bound.switched
      ? auth.issueToken({
          userId: session.userId, username: session.username,
          tenantId: activeTenantId, role: session.role,
        })
      : String(token);
    return sendJson(res, 200, { ok: true, token: newToken, ...bound });
  }
  if (pathname === '/api/trace' && method === 'GET') {
    const kind = String(url.searchParams.get('kind') || '');
    const id = String(url.searchParams.get('id') || '');
    return sendJson(res, 200, service.traceDoc(kind, id));
  }
  if (pathname === '/api/settings' && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateSettings(body));
  }

  /* ---------- 资金账户 / 仓库主数据（均需登录） ---------- */
  if (pathname === '/api/fund-accounts' && method === 'GET') {
    return sendJson(res, 200, service.listFundAccounts());
  }
  if (pathname === '/api/fund-accounts/import-legacy' && method === 'POST') {
    return sendJson(res, 200, service.importLegacyFundAccounts());
  }
  if (pathname === '/api/fund-accounts' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createFundAccount(body));
  }
  const fundMatch = pathname.match(/^\/api\/fund-accounts\/([^/]+)$/);
  if (fundMatch && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateFundAccount(decodeURIComponent(fundMatch[1]), body));
  }
  if (fundMatch && method === 'DELETE') {
    return sendJson(res, 200, service.deleteFundAccount(decodeURIComponent(fundMatch[1])));
  }

  if (pathname === '/api/warehouses' && method === 'GET') {
    return sendJson(res, 200, service.listWarehouses());
  }
  if (pathname === '/api/warehouses' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createWarehouse(body));
  }
  const whMatch = pathname.match(/^\/api\/warehouses\/([^/]+)$/);
  if (whMatch && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateWarehouse(decodeURIComponent(whMatch[1]), body));
  }
  if (whMatch && method === 'DELETE') {
    return sendJson(res, 200, service.deleteWarehouse(decodeURIComponent(whMatch[1])));
  }

  if (pathname === '/api/contract/parse' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.filename || '');
    if (!/\.docx$/i.test(name)) throw new Error('目前支持上传 .docx 格式的 Word 模板');
    const text = docx.docxToText(Buffer.from(String(body.dataBase64 || ''), 'base64'));
    return sendJson(res, 200, text);
  }

  if (pathname === '/api/chat' && method === 'POST') {
    const body = await readBody(req);
    const message = String(body.message || '');
    return sendJson(res, 200, await chat.handle(message, { history: body.history }));
  }

  /* ---------------- v2.0 大模型接入配置 ---------------- */
  if (pathname === '/api/ai/config' && method === 'GET') {
    return sendJson(res, 200, ai.publicConfig(ai.getConfig()));
  }
  if (pathname === '/api/ai/config' && method === 'POST') {
    const body = await readBody(req);
    ai.saveConfig(body || {});
    return sendJson(res, 200, ai.publicConfig(ai.getConfig()));
  }
  if (pathname === '/api/ai/test' && method === 'POST') {
    const body = await readBody(req);
    // 允许未保存先测试：请求体覆盖当前配置（掩码 Key 会沿用已保存的原值）
    const cfg = ai.normalize(body || {}, ai.getConfig());
    return sendJson(res, 200, await ai.testConnection(cfg));
  }
  if (pathname === '/api/ai/logs' && method === 'GET') {
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 12));
    return sendJson(res, 200, { calls: ai.recentCalls(limit) });
  }

  /* ---------------- v2.0 企业微信机器人 ---------------- */
  if (pathname === '/api/wecom/config' && method === 'GET') {
    return sendJson(res, 200, wecom.publicConfig(wecom.getConfig()));
  }
  if (pathname === '/api/wecom/config' && method === 'POST') {
    const body = await readBody(req);
    wecom.saveConfig(body || {});
    return sendJson(res, 200, wecom.publicConfig(wecom.getConfig()));
  }
  if (pathname === '/api/wecom/test' && method === 'POST') {
    const body = await readBody(req);
    const cfg = wecom.normalize(body || {}, wecom.getConfig());
    return sendJson(res, 200, await wecom.sendTest(cfg));
  }

  if (pathname === '/api/bot/config' && method === 'GET') {
    return sendJson(res, 200, bot.publicConfig(bot.getConfig()));
  }
  if (pathname === '/api/bot/config' && method === 'POST') {
    const body = await readBody(req);
    bot.saveConfig(body || {});
    return sendJson(res, 200, bot.publicConfig(bot.getConfig()));
  }
  if (pathname === '/api/bot/test' && method === 'POST') {
    const cfg = bot.getConfig();
    if (!cfg.token) {
      const err = new Error('请先设置机器人 Token');
      err.status = 400;
      throw err;
    }
    const reply = await chat.handle('库存查询');
    return sendJson(res, 200, { ok: true, text: bot.formatReply(reply) });
  }

  if (pathname === '/api/chat/pending' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, chat.update(String(body.pendingId || ''), body.patch));
  }

  if (pathname === '/api/chat/confirm' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, chat.confirm(String(body.pendingId || ''), body.ok !== false));
  }

  if (pathname === '/api/purchases' && method === 'POST') {
    const body = await readBody(req);
    const doc = service.createPurchase(body);
    if (doc && doc.status === 'draft') {
      wecom
        .notifyText('docCreated', '新建进货单（待审核）', [
          `单号：${doc.no}`,
          `供应商：${doc.supplierName || '-'}`,
          `价税合计：${Number(doc.total || 0).toFixed(2)}`,
          '状态：待审核草稿，需人工审核入库',
        ])
        .catch(() => {});
    }
    return sendJson(res, 201, doc);
  }
  let m = pathname.match(/^\/api\/purchases\/([^/]+)\/approve$/);
  if (m && method === 'POST') {
    return sendJson(res, 200, service.approvePurchase(decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/purchases\/([^/]+)\/unapprove$/);
  if (m && method === 'POST') {
    return sendJson(res, 200, service.unapproveDoc('purchase', decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/purchases\/([^/]+)\/convert-to-sale$/);
  if (m && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.convertPurchaseToSale(decodeURIComponent(m[1]), body));
  }
  // v1.9.1 受限调价：有下游依赖的单据也可改单价/税率/金额，商品/数量/库存/下游不动
  m = pathname.match(/^\/api\/purchases\/([^/]+)\/pricing$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateDocPricing('purchase', decodeURIComponent(m[1]), body));
  }
  m = pathname.match(/^\/api\/orders\/([^/]+)\/pricing$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateDocPricing('order', decodeURIComponent(m[1]), body));
  }
  m = pathname.match(/^\/api\/sales\/([^/]+)\/pricing$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateDocPricing('sale', decodeURIComponent(m[1]), body));
  }
  m = pathname.match(/^\/api\/purchases\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updatePurchase(decodeURIComponent(m[1]), body));
  }
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteDoc('purchase', decodeURIComponent(m[1])));
  }

  if (pathname === '/api/sales' && method === 'POST') {
    const body = await readBody(req);
    const doc = service.createSale(body);
    if (doc && doc.status === 'draft') {
      wecom
        .notifyText('docCreated', '新建出货单（待审核）', [
          `单号：${doc.no}`,
          `客户：${doc.customerName || '-'}`,
          `价税合计：${Number(doc.total || 0).toFixed(2)}`,
          '状态：待审核草稿，需人工审核出库',
        ])
        .catch(() => {});
    }
    return sendJson(res, 201, doc);
  }
  if (pathname === '/api/orders' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createOrder(body));
  }
  m = pathname.match(/^\/api\/orders\/([^/]+)\/convert$/);
  if (m && method === 'POST') {
    return sendJson(res, 200, service.convertOrder(decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteOrder(decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateOrder(decodeURIComponent(m[1]), body));
  }
  m = pathname.match(/^\/api\/sales\/([^/]+)\/approve$/);
  if (m && method === 'POST') {
    return sendJson(res, 200, service.approveSale(decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/sales\/([^/]+)\/unapprove$/);
  if (m && method === 'POST') {
    return sendJson(res, 200, service.unapproveDoc('sale', decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/sales\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateSale(decodeURIComponent(m[1]), body));
  }
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteDoc('sale', decodeURIComponent(m[1])));
  }

  // ===== v2.4.0 update routes =====
  if (pathname === '/api/maintenance/recalc-profits' && method === 'POST') {
    return sendJson(res, 200, service.recalcAllSaleProfits());
  }

  if (pathname === '/api/receipts' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createReceipt(body));
  }
  m = pathname.match(/^\/api\/receipts\/([^/]+)$/);
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteReceipt(decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/receipts\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateReceipt(decodeURIComponent(m[1]), body));
  }
  if (pathname === '/api/payments' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createPayment(body));
  }
  m = pathname.match(/^\/api\/payments\/([^/]+)\/allocate$/);
  if (m && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, service.allocatePayment(decodeURIComponent(m[1]), body));
  }
  m = pathname.match(/^\/api\/payments\/([^/]+)$/);
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deletePayment(decodeURIComponent(m[1])));
  }
  m = pathname.match(/^\/api\/payments\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updatePayment(decodeURIComponent(m[1]), body));
  }
  m = pathname.match(/^\/api\/invoices\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateInvoice(decodeURIComponent(m[1]), body));
  }
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteInvoice(decodeURIComponent(m[1])));
  }
  if (pathname === '/api/invoices' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createInvoice(body));
  }
  if (pathname === '/api/invoices/recognize' && method === 'POST') {
    const body = await readBody(req, UPLOAD_BODY_LIMIT);
    return sendJson(res, 200, { results: service.recognizeInvoices(body.files || []) });
  }
  if (pathname === '/api/invoices/import' && method === 'POST') {
    const body = await readBody(req, UPLOAD_BODY_LIMIT);
    return sendJson(res, 200, service.importInvoices(body.items || []));
  }

  /* ---------- 技术服务费月度结算 ---------- */
  if (pathname === '/api/service-settlements' && method === 'GET') {
    return sendJson(res, 200, { list: service.listServiceSettlements() });
  }
  if (pathname === '/api/service-settlements' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createServiceSettlement(body));
  }
  m = pathname.match(/^\/api\/service-settlements\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateServiceSettlement(decodeURIComponent(m[1]), body));
  }
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteServiceSettlement(decodeURIComponent(m[1])));
  }

  /* ---------- 月度结账快照 ---------- */
  if (pathname === '/api/month-settlements' && method === 'GET') {
    return sendJson(res, 200, { list: service.listMonthSettlements(), pending: service.pendingSettlementMonth() });
  }
  if (pathname === '/api/month-settlements' && method === 'POST') {
    const body = await readBody(req);
    const rec = service.settleMonth(body.month, body);
    wecom
      .notifyText('monthSettled', `${(rec && (rec.label || rec.month)) || body.month} 月度结账完成`, [
        `销售额：${Number((rec && rec.salesTotal) || 0).toFixed(2)}`,
        `毛利：${Number((rec && rec.grossProfit) || 0).toFixed(2)}`,
        `税额差：${Number((rec && rec.taxDiff) || 0).toFixed(2)}`,
      ])
      .catch(() => {});
    return sendJson(res, 201, rec);
  }
  m = pathname.match(/^\/api\/month-settlements\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateMonthSettlementActualTax(decodeURIComponent(m[1]), body.actualTaxPaid));
  }
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteMonthSettlement(decodeURIComponent(m[1])));
  }

  if (pathname === '/api/items' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createItem(body));
  }
  m = pathname.match(/^\/api\/items\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updateItem(decodeURIComponent(m[1]), body));
  }

  if (pathname === '/api/partners/sync-info' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, service.syncPartnerInfo(body));
  }
  if (pathname === '/api/partners' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 201, service.createPartner(body));
  }
  m = pathname.match(/^\/api\/partners\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const body = await readBody(req);
    return sendJson(res, 200, service.updatePartner(decodeURIComponent(m[1]), body));
  }
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deletePartner(decodeURIComponent(m[1])));
  }

  if (pathname === '/api/stock/adjust' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, service.adjustStock(body));
  }

  if (pathname === '/api/backups' && method === 'GET') {
    return sendJson(res, 200, { backups: backup.list() });
  }
  if (pathname === '/api/backups' && method === 'POST') {
    const meta = backup.create('manual');
    return sendJson(res, 201, { ok: true, backup: meta, backups: backup.list() });
  }
  // 导出完整账套：统一的版本化信封格式，可被当前及后续版本识别恢复
  if (pathname === '/api/backups/export' && method === 'GET') {
    const content = backup.buildExport(store.get(), '账套导出');
    return sendDownload(res, backup.exportFilename('export'), content, 'application/json; charset=utf-8');
  }
  // 上传外部账套文件：先校验密码，再落为本地恢复点，最后统一走恢复流程
  if (pathname === '/api/backups/upload' && method === 'POST') {
    const body = await readBody(req, UPLOAD_BODY_LIMIT);
    if (!auth.verifyPassword(String(body.password || ''))) {
      throw Object.assign(new Error('上传恢复需要输入正确的登录密码'), { status: 403 });
    }
    const raw = Buffer.from(String(body.dataBase64 || ''), 'base64');
    let imported;
    try {
      imported = backup.importUpload(String(body.filename || ''), raw);
      applyRestore(imported.name);
    } catch (err) {
      // 文件不合法属于用户输入错误，不应记成 500 服务器异常
      throw Object.assign(err, { status: 400 });
    }
    return sendJson(res, 200, { ok: true, restored: imported.info, imported, backups: backup.list() });
  }
  m = pathname.match(/^\/api\/backups\/([^/]+)\/restore$/);
  if (m && method === 'POST') {
    const body = await readBody(req);
    // 恢复备份会覆盖当前账套，需再次校验登录密码
    if (!auth.verifyPassword(String(body.password || ''))) {
      throw Object.assign(new Error('恢复备份需要输入正确的登录密码'), { status: 403 });
    }
    const restored = applyRestore(decodeURIComponent(m[1]));
    return sendJson(res, 200, { ok: true, restored, backups: backup.list() });
  }

  if (pathname === '/api/import/preview' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, importer.preview(body));
  }
  if (pathname === '/api/import/commit' && method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, importer.commit(body));
  }
  if (pathname === '/api/import/template' && method === 'GET') {
    const kind = url.searchParams.get('kind') === 'items' ? 'items' : 'partners';
    const filename = kind === 'items' ? '商品导入模板.csv' : '往来单位导入模板.csv';
    return sendDownload(res, filename, importer.templateCsv(kind), 'text/csv; charset=utf-8');
  }

  if (pathname === '/api/demo/reset' && method === 'POST') {
    const prev = store.get();
    const keepAuth = prev.auth || null;
    const keepOnboarding = prev.onboarding || { done: false };
    const keepSettings = prev.settings || {};
    store.reset(seedFactory, (fresh) => {
      // 重置只清空业务数据，保留登录密码、引导状态与公司抬头，避免重新初始化
      fresh.auth = keepAuth;
      fresh.onboarding = keepOnboarding;
      fresh.settings = { ...fresh.settings, ...keepSettings };
      if (keepAuth) fresh.onboarding = { ...keepOnboarding, done: true };
    });
    return sendJson(res, 200, { ok: true, message: '业务数据已重置' });
  }

  return sendJson(res, 404, { error: '接口不存在' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const process_ = () => {
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url)
        .catch((err) => {
          const status = err.status || 500;
          if (status >= 500) console.error('[api]', err);
          sendJson(res, status, { error: err.message || '服务器内部错误' });
        });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }
    serveStatic(req, res, url.pathname);
  };
  if (store.isCloud()) context.run({}, process_);
  else process_();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请设置 PORT 环境变量后重试。`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  钉我进销存 · 服务已启动');
  console.log(`  访问地址  http://${HOST}:${PORT}`);
  console.log(`  数据文件  ${store.displayFile()}`);
  console.log(`  运行模式  ${store.isCloud() ? '云端多租户' : (DEMO_MODE ? '本机演示数据' : '本机空白账套')}`);
  console.log('  按 Ctrl+C 停止服务');
  console.log('');
});
