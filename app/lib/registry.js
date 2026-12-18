'use strict';

/**
 * 云端多租户注册表（仅 APP_MODE=cloud 使用）。
 * - data/registry.json：tenants（公司）+ users（登录账号）
 * - 用户名全局唯一；公司名（含简称/相似）与税号做去重
 * - 每个租户的账套单独放在 data/tenants/<id>/db.json
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { beijingISO } = require('./util');

const DATA_DIR = path.join(__dirname, '..', 'data');
const REGISTRY_FILE = path.join(DATA_DIR, 'registry.json');
const TENANTS_DIR = path.join(DATA_DIR, 'tenants');

let cache = null;

function hashWith(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function validatePassword(password) {
  const s = String(password || '');
  if (s.length < 8) return '密码至少 8 位';
  if (!/[a-z]/.test(s)) return '密码需包含小写字母';
  if (!/[A-Z]/.test(s)) return '密码需包含大写字母';
  if (!/\d/.test(s)) return '密码需包含数字';
  return '';
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function validateEmail(email) {
  const e = normalizeEmail(email);
  if (!e) return '请填写邮箱';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return '邮箱格式不正确';
  return '';
}

function normalizeName(name) {
  return String(name || '')
    .replace(/[\s（）()·.,，。\-—_]/g, '')
    .replace(/有限(责任)?公司|股份|集团|科技|网络|信息|技术|实业|贸易|发展|管理|服务/g, '')
    .toLowerCase();
}

function ensure() {
  if (cache) return cache;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(TENANTS_DIR, { recursive: true });
  if (fs.existsSync(REGISTRY_FILE)) {
    try {
      cache = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
    } catch (e) {
      throw new Error('注册表损坏，请检查 data/registry.json');
    }
  } else {
    cache = { version: 1, tenants: [], users: [] };
    persist();
  }
  return cache;
}

function persist() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${REGISTRY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
  fs.renameSync(tmp, REGISTRY_FILE);
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

/** 找相似公司：返回 { tenant, level }，level = exact(税号或全名) / similar(简称相似) */
function findSimilar(companyName, taxNo) {
  const reg = ensure();
  const norm = normalizeName(companyName);
  const tax = String(taxNo || '').trim();
  if (tax) {
    const byTax = reg.tenants.find((t) => String(t.taxNo || '').trim() === tax);
    if (byTax) return { tenant: byTax, level: 'exact' };
  }
  if (!norm) return null;
  for (const t of reg.tenants) {
    const n = normalizeName(t.companyName);
    if (n === norm) return { tenant: t, level: 'exact' };
  }
  // 简称相似：一方包含另一方且长度差不大
  for (const t of reg.tenants) {
    const n = normalizeName(t.companyName);
    if (!n) continue;
    const shorter = n.length <= norm.length ? n : norm;
    const longer = n.length <= norm.length ? norm : n;
    if (shorter.length >= 3 && longer.indexOf(shorter) >= 0 && longer.length - shorter.length <= 4) {
      return { tenant: t, level: 'similar' };
    }
  }
  return null;
}

function findTenant(id) {
  return ensure().tenants.find((t) => t.id === id) || null;
}

function findUserByUsername(username) {
  return ensure().users.find((u) => u.username === String(username || '').trim().toLowerCase()) || null;
}

function findUser(id) {
  return ensure().users.find((u) => u.id === id) || null;
}

function findUserByEmail(email) {
  const e = normalizeEmail(email);
  if (!e) return null;
  return ensure().users.find((u) => normalizeEmail(u.email) === e) || null;
}

/** 绑定/更换邮箱：全局唯一，需先通过验证码校验（由调用方负责） */
function setEmail(userId, email) {
  const reg = ensure();
  const user = reg.users.find((u) => u.id === userId);
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  const err = validateEmail(email);
  if (err) throw Object.assign(new Error(err), { status: 400 });
  const e = normalizeEmail(email);
  const other = reg.users.find((u) => u.id !== userId && normalizeEmail(u.email) === e);
  if (other) throw Object.assign(new Error('该邮箱已绑定其他账号'), { status: 409 });
  user.email = e;
  user.emailVerifiedAt = beijingISO();
  persist();
  return { email: user.email, verifiedAt: user.emailVerifiedAt };
}

function clearEmail(userId) {
  const reg = ensure();
  const user = reg.users.find((u) => u.id === userId);
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  delete user.email;
  delete user.emailVerifiedAt;
  persist();
  return true;
}

function emailBindingOf(userId) {
  const user = findUser(userId);
  if (!user) return null;
  return { email: user.email || '', verifiedAt: user.emailVerifiedAt || '' };
}

function verifyUser(user, password) {
  if (!user || user.status !== 'active') return false;
  const expected = Buffer.from(user.hash, 'hex');
  const actual = Buffer.from(hashWith(password, user.salt), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function tenantDataDir(id) {
  return path.join(TENANTS_DIR, id);
}

function tenantDataFile(id) {
  return path.join(tenantDataDir(id), 'db.json');
}

/** 创建租户：账套文件由调用方用 seed 初始化后写入 */
function createTenant({ companyName, taxNo, phone, address, ownerUsername, ownerName, password, email }) {
  const reg = ensure();
  const dup = findSimilar(companyName, taxNo);
  if (dup && dup.level === 'exact') {
    throw Object.assign(new Error('公司名称或税号已被注册，请更换或直接联系管理员加入'), { status: 409 });
  }
  const uname = String(ownerUsername || '').trim().toLowerCase();
  if (!uname) throw Object.assign(new Error('请填写用户名'), { status: 400 });
  if (findUserByUsername(uname)) throw Object.assign(new Error('用户名已被使用'), { status: 409 });
  const pwErr = validatePassword(password);
  if (pwErr) throw Object.assign(new Error(pwErr), { status: 400 });
  const mailErr = validateEmail(email);
  if (mailErr) throw Object.assign(new Error(mailErr), { status: 400 });
  if (findUserByEmail(email)) throw Object.assign(new Error('该邮箱已绑定其他账号'), { status: 409 });

  const tenantId = newId('t');
  const salt = crypto.randomBytes(16).toString('hex');
  reg.tenants.push({
    id: tenantId,
    companyName: String(companyName || '').trim(),
    taxNo: String(taxNo || '').trim(),
    phone: String(phone || '').trim(),
    address: String(address || '').trim(),
    createdAt: beijingISO(),
  });
  reg.users.push({
    id: newId('u'),
    username: uname,
    name: String(ownerName || uname).trim(),
    salt,
    hash: hashWith(password, salt),
    tenantId,
    role: 'owner',
    status: 'active',
    email: normalizeEmail(email),
    emailVerifiedAt: beijingISO(),
    createdAt: beijingISO(),
  });
  fs.mkdirSync(tenantDataDir(tenantId), { recursive: true });
  persist();
  return { tenantId, username: uname, similar: dup ? dup.tenant.companyName : '' };
}

/** 加入已有租户：按公司名/税号匹配，创建成员账号 */
function joinTenant({ companyName, taxNo, username, password, name, email }) {
  const reg = ensure();
  const dup = findSimilar(companyName, taxNo);
  if (!dup) throw Object.assign(new Error('未找到匹配的公司，请核对公司名称或税号'), { status: 404 });
  if (dup.level !== 'exact') {
    throw Object.assign(new Error(`检测到相似公司「${dup.tenant.companyName}」，请联系管理员确认后加入`), { status: 409 });
  }
  const uname = String(username || '').trim().toLowerCase();
  if (!uname) throw Object.assign(new Error('请填写用户名'), { status: 400 });
  if (findUserByUsername(uname)) throw Object.assign(new Error('用户名已被使用'), { status: 409 });
  const pwErr = validatePassword(password);
  if (pwErr) throw Object.assign(new Error(pwErr), { status: 400 });
  const mailErr = validateEmail(email);
  if (mailErr) throw Object.assign(new Error(mailErr), { status: 400 });
  if (findUserByEmail(email)) throw Object.assign(new Error('该邮箱已绑定其他账号'), { status: 409 });

  const salt = crypto.randomBytes(16).toString('hex');
  reg.users.push({
    id: newId('u'),
    username: uname,
    name: String(name || uname).trim(),
    salt,
    hash: hashWith(password, salt),
    tenantId: dup.tenant.id,
    role: 'member',
    status: 'active',
    email: normalizeEmail(email),
    emailVerifiedAt: beijingISO(),
    createdAt: beijingISO(),
  });
  persist();
  return { tenantId: dup.tenant.id, username: uname, companyName: dup.tenant.companyName };
}

function listUsers(tenantId) {
  return ensure().users
    .filter((u) => u.tenantId === tenantId)
    .map((u) => ({
      id: u.id,
      username: u.username,
      name: u.name,
      role: u.role,
      status: u.status,
      createdAt: u.createdAt,
      wechatBound: !!(u.wechat && u.wechat.openid),
      email: u.email || '',
      emailBound: !!u.email,
    }));
}

/* ---------- v2.3.14 加入申请 / 组织绑定 / 多套账 ---------- */
function ensureJoinRequests(reg) {
  if (!Array.isArray(reg.joinRequests)) reg.joinRequests = [];
  return reg.joinRequests;
}

/** 路径一：官网申请加入 → 生成待审核申请，由管理员核对后放入岗位 */
function requestJoin({ companyName, taxNo, username, password, name, email, feishuUserId, dingtalkUserId, orgId }) {
  const reg = ensure();
  const dup = findSimilar(companyName, taxNo);
  if (!dup) throw Object.assign(new Error('未找到匹配的公司，请核对公司名称或税号'), { status: 404 });
  if (dup.level !== 'exact') {
    throw Object.assign(new Error(`检测到相似公司「${dup.tenant.companyName}」，请联系管理员确认后加入`), { status: 409 });
  }
  const uname = String(username || '').trim().toLowerCase();
  if (!uname) throw Object.assign(new Error('请填写用户名'), { status: 400 });
  if (findUserByUsername(uname)) throw Object.assign(new Error('用户名已被使用'), { status: 409 });
  const pwErr = validatePassword(password);
  if (pwErr) throw Object.assign(new Error(pwErr), { status: 400 });
  const mailErr = validateEmail(email);
  if (mailErr) throw Object.assign(new Error(mailErr), { status: 400 });
  if (findUserByEmail(email)) throw Object.assign(new Error('该邮箱已绑定其他账号'), { status: 409 });
  const list = ensureJoinRequests(reg);
  if (list.some((r) => r.status === 'pending' && r.tenantId === dup.tenant.id && r.username === uname)) {
    throw Object.assign(new Error('申请已提交，请等待管理员审核'), { status: 409 });
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const req = {
    id: newId('jr'),
    tenantId: dup.tenant.id,
    companyName: dup.tenant.companyName,
    taxNo: String(taxNo || '').trim(),
    username: uname,
    name: String(name || uname).trim().slice(0, 40),
    email: normalizeEmail(email),
    salt,
    hash: hashWith(password, salt),
    feishuUserId: String(feishuUserId || '').trim().slice(0, 80),
    dingtalkUserId: String(dingtalkUserId || '').trim().slice(0, 80),
    orgId: String(orgId || '').trim().slice(0, 80),
    status: 'pending',
    createdAt: beijingISO(),
    decidedAt: '',
    decidedBy: '',
    reason: '',
  };
  list.push(req);
  persist();
  return { pending: true, companyName: req.companyName };
}

function listJoinRequests(tenantId) {
  const list = ensureJoinRequests(ensure());
  return list
    .filter((r) => !tenantId || r.tenantId === tenantId)
    .map((r) => ({
      id: r.id, tenantId: r.tenantId, companyName: r.companyName, taxNo: r.taxNo,
      username: r.username, name: r.name, email: r.email,
      feishuUserId: r.feishuUserId || '', dingtalkUserId: r.dingtalkUserId || '',
      orgId: r.orgId || '', status: r.status, createdAt: r.createdAt,
      decidedAt: r.decidedAt || '', reason: r.reason || '',
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function decideJoinRequest({ id, tenantId, decision, adminUserId, roleId, reason }) {
  const reg = ensure();
  const list = ensureJoinRequests(reg);
  const r = list.find((x) => x.id === id && x.tenantId === tenantId);
  if (!r) throw Object.assign(new Error('申请不存在'), { status: 404 });
  if (r.status !== 'pending') throw Object.assign(new Error('该申请已处理'), { status: 400 });
  r.decidedAt = beijingISO();
  r.decidedBy = adminUserId || '';
  if (decision === 'reject') {
    r.status = 'rejected';
    r.reason = String(reason || '管理员未通过').slice(0, 100);
    persist();
    return { status: 'rejected' };
  }
  if (findUserByUsername(r.username)) throw Object.assign(new Error('用户名已被使用，无法通过申请'), { status: 409 });
  if (findUserByEmail(r.email)) throw Object.assign(new Error('该邮箱已绑定其他账号，无法通过申请'), { status: 409 });
  const user = {
    id: newId('u'),
    username: r.username,
    name: r.name,
    salt: r.salt,
    hash: r.hash,
    tenantId: r.tenantId,
    tenantIds: [r.tenantId],
    role: 'member',
    status: 'active',
    email: r.email,
    emailVerifiedAt: beijingISO(),
    createdAt: beijingISO(),
  };
  if (r.feishuUserId) user.feishuUserId = r.feishuUserId;
  if (r.dingtalkUserId) user.dingtalkUserId = r.dingtalkUserId;
  reg.users.push(user);
  r.status = 'approved';
  r.userId = user.id;
  r.roleId = String(roleId || '');
  persist();
  return { status: 'approved', userId: user.id, name: r.name, username: r.username, roleId: r.roleId };
}

function orgBindingOf(tenantId) {
  const reg = ensure();
  const t = reg.tenants.find((x) => x.id === tenantId);
  const b = (t && t.orgBinding) || {};
  const one = (o) => ({
    corpId: String((o || {}).corpId || ''),
    appId: String((o || {}).appId || ''),
    verified: !!(o && o.verified),
  });
  return { feishu: one(b.feishu), dingtalk: one(b.dingtalk) };
}

function setOrgBinding(tenantId, payload = {}) {
  const reg = ensure();
  const t = reg.tenants.find((x) => x.id === tenantId);
  if (!t) throw Object.assign(new Error('套账不存在'), { status: 404 });
  const one = (p) => ({
    corpId: String((p || {}).corpId || '').trim().slice(0, 80),
    appId: String((p || {}).appId || '').trim().slice(0, 80),
    // 组织 ID 尚未经过平台服务端校验，一律标记「待验证」，避免填错把人放错套账
    verified: false,
  });
  t.orgBinding = {
    feishu: one(payload.feishu),
    dingtalk: one(payload.dingtalk),
    updatedAt: beijingISO(),
  };
  persist();
  return orgBindingOf(tenantId);
}

function tenantByOrgId(orgId) {
  if (!orgId) return null;
  const reg = ensure();
  return reg.tenants.find((t) => {
    const b = t.orgBinding || {};
    return String((b.feishu || {}).corpId || '') === String(orgId)
      || String((b.dingtalk || {}).corpId || '') === String(orgId);
  }) || null;
}

function tenantsOfUser(userId) {
  if (!userId) return [];
  const reg = ensure();
  const u = reg.users.find((x) => x.id === userId);
  if (!u) return [];
  const ids = Array.isArray(u.tenantIds) && u.tenantIds.length ? u.tenantIds : [u.tenantId];
  return ids.map((id) => reg.tenants.find((t) => t.id === id)).filter(Boolean);
}

/** 路径三：绑定外部账号时，保留原套账（多套账切换）或退出原套账（数据不删除） */
function bindExternal(userId, { provider, externalUserId, orgId, mode }) {
  const reg = ensure();
  const u = reg.users.find((x) => x.id === userId);
  if (!u) throw Object.assign(new Error('账号不存在'), { status: 404 });
  const p = provider === 'dingtalk' ? 'dingtalk' : 'feishu';
  const ext = String(externalUserId || '').trim().slice(0, 80);
  if (!ext) throw Object.assign(new Error('请填写外部账号 UserID'), { status: 400 });
  const tenant = tenantByOrgId(String(orgId || '').trim());
  if (!tenant) {
    throw Object.assign(new Error('该组织尚未绑定套账，请先让管理员在「岗位与权限 → 组织绑定」里登记'), { status: 404 });
  }
  u[p + 'UserId'] = ext;
  if (!Array.isArray(u.tenantIds) || !u.tenantIds.length) u.tenantIds = [u.tenantId];
  const keep = mode !== 'replace';
  if (keep) {
    if (!u.tenantIds.includes(tenant.id)) u.tenantIds.push(tenant.id);
  } else {
    // 「舍弃现有套账」= 退出原套账成员身份；账套数据仍保留在服务器上，不做删除
    u.tenantIds = [tenant.id];
    u.tenantId = tenant.id;
  }
  persist();
  return {
    activeTenantId: keep ? u.tenantId : tenant.id,
    switched: !keep,
    tenants: tenantsOfUser(userId).map((t) => ({ id: t.id, companyName: t.companyName })),
  };
}

function switchTenant(userId, tenantId) {
  const reg = ensure();
  const u = reg.users.find((x) => x.id === userId);
  if (!u) throw Object.assign(new Error('账号不存在'), { status: 404 });
  if (!Array.isArray(u.tenantIds)) u.tenantIds = [u.tenantId];
  if (!u.tenantIds.includes(tenantId)) {
    throw Object.assign(new Error('你不是该套账的成员，无法切换'), { status: 403 });
  }
  const t = reg.tenants.find((x) => x.id === tenantId);
  if (!t) throw Object.assign(new Error('套账不存在'), { status: 404 });
  u.tenantId = tenantId;
  persist();
  return { tenantId, companyName: t.companyName };
}

function setUserStatus(id, status) {
  const reg = ensure();
  const user = reg.users.find((u) => u.id === id);
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  user.status = status;
  persist();
  return { id: user.id, status: user.status };
}

function changePassword(id, newPassword) {
  const reg = ensure();
  const user = reg.users.find((u) => u.id === id);
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  const pwErr = validatePassword(newPassword);
  if (pwErr) throw Object.assign(new Error(pwErr), { status: 400 });
  const salt = crypto.randomBytes(16).toString('hex');
  user.salt = salt;
  user.hash = hashWith(newPassword, salt);
  persist();
  return { ok: true };
}

/* ---------------- 微信免登绑定（openid 全局唯一） ---------------- */
function findUserByWechat(openid, unionid) {
  const reg = ensure();
  const oid = String(openid || '').trim();
  const uid = String(unionid || '').trim();
  if (!oid && !uid) return null;
  return (
    reg.users.find(
      (u) => u.wechat && ((oid && u.wechat.openid === oid) || (uid && u.wechat.unionid === uid))
    ) || null
  );
}

function bindWechat(userId, info = {}) {
  const reg = ensure();
  const user = reg.users.find((u) => u.id === userId);
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  const openid = String(info.openid || '').trim();
  if (!openid) throw Object.assign(new Error('微信身份无效，请重新授权'), { status: 400 });
  const other = reg.users.find((u) => u.id !== userId && u.wechat && u.wechat.openid === openid);
  if (other) throw Object.assign(new Error('该微信已绑定其他账号，请先在原账号解除绑定'), { status: 409 });
  if (user.wechat && user.wechat.openid && user.wechat.openid !== openid) {
    throw Object.assign(new Error('当前账号已绑定其他微信，请先解除绑定'), { status: 409 });
  }
  user.wechat = {
    openid,
    unionid: String(info.unionid || ''),
    nickname: String(info.nickname || '').slice(0, 40),
    boundAt: beijingISO(),
  };
  persist();
  return { ...user.wechat };
}

function unbindWechat(userId) {
  const reg = ensure();
  const user = reg.users.find((u) => u.id === userId);
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  delete user.wechat;
  persist();
  return true;
}

function wechatBindingOf(userId) {
  const user = findUser(userId);
  if (!user || !user.wechat || !user.wechat.openid) return null;
  return { ...user.wechat };
}

function reset() {
  cache = null;
  if (fs.existsSync(REGISTRY_FILE)) fs.unlinkSync(REGISTRY_FILE);
  return ensure();
}

module.exports = {
  REGISTRY_FILE, TENANTS_DIR,
  ensure, persist, reset,
  validatePassword, normalizeName, normalizeEmail, validateEmail,
  findSimilar, findTenant, findUser, findUserByUsername, findUserByEmail, verifyUser,
  tenantDataDir, tenantDataFile,
  createTenant, joinTenant,
  listUsers, setUserStatus, changePassword,
  requestJoin, listJoinRequests, decideJoinRequest,
  orgBindingOf, setOrgBinding, tenantByOrgId, tenantsOfUser,
  bindExternal, switchTenant,
  findUserByWechat, bindWechat, unbindWechat, wechatBindingOf,
  setEmail, clearEmail, emailBindingOf,
};
