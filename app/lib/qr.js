'use strict';

/**
 * 二维码生成（内置 MIT 库 lib/vendor/qrcode.js，运行期零依赖）
 * - 输出可缩放 SVG，适合前端按容器宽度自适应
 * - 同时提供 data URI，便于 <img> 直接使用
 */
const qrcode = require('./vendor/qrcode');

function build(text, opts = {}) {
  const level = ['L', 'M', 'Q', 'H'].includes(opts.level) ? opts.level : 'M';
  const qr = qrcode(0, level);
  qr.addData(String(text || ''), 'Byte');
  qr.make();
  return qr;
}

/** 可缩放 SVG 字符串（不写死宽高，由 CSS 控制） */
function svg(text, opts = {}) {
  const qr = build(text, opts);
  return qr.createSvgTag({
    cellSize: 4,
    margin: Math.max(0, Number(opts.margin == null ? 2 : opts.margin)),
    scalable: true,
    alt: opts.alt || '二维码',
  });
}

/** SVG 的 data URI，前端可直接塞进 img.src */
function dataUri(text, opts = {}) {
  const markup = svg(text, opts);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

function size(text, opts = {}) {
  return build(text, opts).getModuleCount();
}

module.exports = { svg, dataUri, size };
