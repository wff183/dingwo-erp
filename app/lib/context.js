'use strict';

/**
 * 请求级上下文（AsyncLocalStorage）。
 * cloud 模式下，鉴权后把当前用户的 tenantId 放进这里，
 * store.get() 据此返回对应租户的账套，service.js 无需感知多租户。
 * local 模式不使用租户，保持原有单账套行为。
 */
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

function run(initial, fn) {
  return als.run(initial || {}, fn);
}

function current() {
  return als.getStore() || {};
}

function set(patch) {
  const store = als.getStore();
  if (store) Object.assign(store, patch);
}

function tenantId() {
  return current().tenantId || '';
}

module.exports = { run, current, set, tenantId };
