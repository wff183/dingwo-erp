'use strict';

/**
 * 零依赖表格读取：
 * - .xlsx：直接解析 ZIP + SpreadsheetML（首个工作表）
 * - .csv：支持 UTF-8 / GB18030 与带引号单元格
 * 只读取文本与数值，不处理公式、图表、样式。
 */

const zlib = require('zlib');

function decodeXml(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripTags(xml) {
  return decodeXml(String(xml || '').replace(/<[^>]+>/g, ''));
}

function textNodes(xml) {
  const out = [];
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(xml))) out.push(decodeXml(m[1]));
  return out.join('');
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function openZip(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 xlsx 文件（缺少 ZIP 结束标记）');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.set(name, { method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  function read(name) {
    const entry = entries.get(name);
    if (!entry) return null;
    const lh = entry.localOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) return null;
    const nameLen = buf.readUInt16LE(lh + 26);
    const extraLen = buf.readUInt16LE(lh + 28);
    const start = lh + 30 + nameLen + extraLen;
    const data = buf.subarray(start, start + entry.compSize);
    if (entry.method === 0) return data;
    if (entry.method === 8) return zlib.inflateRawSync(data);
    throw new Error('xlsx 使用了不支持的压缩方式');
  }
  return { entries, read };
}

function colIndex(ref) {
  const m = String(ref || '').match(/^([A-Z]+)/i);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function firstSheetPath(zip) {
  try {
    const wb = zip.read('xl/workbook.xml');
    const rels = zip.read('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const sheet = wb.toString('utf8').match(/<sheet\b[^>]*>/);
      const rid = sheet && sheet[0].match(/r:id="([^"]+)"/);
      if (rid) {
        const relRe = /<Relationship\b[^>]*>/g;
        let m;
        while ((m = relRe.exec(rels.toString('utf8')))) {
          if (m[0].includes(`Id="${rid[1]}"`)) {
            const target = (m[0].match(/Target="([^"]+)"/) || [])[1];
            if (target) return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
          }
        }
      }
    }
  } catch (_) { /* fallback */ }
  const worksheet = [...zip.entries.keys()].find((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));
  return worksheet || null;
}

function parseXlsx(buf) {
  const zip = openZip(buf);
  const sharedXml = zip.read('xl/sharedStrings.xml');
  const shared = [];
  if (sharedXml) {
    const xml = sharedXml.toString('utf8');
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(xml))) shared.push(textNodes(m[1]));
  }
  const sheetPath = firstSheetPath(zip);
  if (!sheetPath) throw new Error('xlsx 中未找到工作表');
  const sheet = zip.read(sheetPath);
  if (!sheet) throw new Error('xlsx 工作表读取失败');
  let sheetName = '';
  try {
    const wb = zip.read('xl/workbook.xml');
    const m = wb && wb.toString('utf8').match(/<sheet\b[^>]*\bname="([^"]+)"/);
    if (m) sheetName = decodeXml(m[1]);
  } catch (_) { /* ignore */ }
  const xml = sheet.toString('utf8');
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const row = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1] || '';
      const body = cm[2] || '';
      const ref = (attrs.match(/\br="([^"]+)"/) || [])[1];
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1];
      const idx = ref ? colIndex(ref) : row.length;
      let value = '';
      if (type === 'inlineStr') {
        const is = body.match(/<is\b[^>]*>([\s\S]*?)<\/is>/);
        value = is ? textNodes(is[1]) : '';
      } else {
        const v = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const raw = v ? decodeXml(v[1]) : '';
        if (type === 's') value = shared[Number(raw)] || '';
        else if (type === 'b') value = raw === '1' ? '是' : '否';
        else value = raw;
      }
      row[idx] = String(value == null ? '' : value).trim();
    }
    if (row.some((v) => v !== '')) rows.push(row);
  }
  return { rows, sheetName: sheetName || pathBasename(sheetPath) };
}

function pathBasename(p) {
  return String(p).split('/').pop().replace(/\.xml$/i, '');
}

function decodeText(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3);
  let text = buf.toString('utf8');
  const bad = (text.match(/\uFFFD/g) || []).length;
  if (bad > 0) {
    try {
      const gb = new TextDecoder('gb18030').decode(buf);
      if ((gb.match(/\uFFFD/g) || []).length < bad) text = gb;
    } catch (_) { /* keep utf8 */ }
  }
  return text.replace(/\r\n?/g, '\n');
}

function parseCsv(buf) {
  const text = decodeText(buf);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n') { row.push(cell.trim()); if (row.some(Boolean)) rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return { rows, sheetName: 'CSV' };
}

function readTable(buffer, filename = '') {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('文件内容为空');
  const ext = String(filename).toLowerCase().match(/\.([a-z0-9]+)$/);
  if (ext && ext[1] === 'csv') return parseCsv(buffer);
  if (ext && (ext[1] === 'xlsx' || ext[1] === 'xlsm')) return parseXlsx(buffer);
  if (ext && ext[1] === 'xls') throw new Error('暂不支持旧版 .xls，请另存为 .xlsx 或 .csv');
  // 没有扩展名时先按 ZIP 判断
  if (buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50) return parseXlsx(buffer);
  return parseCsv(buffer);
}

module.exports = { readTable, parseXlsx, parseCsv, readZip: openZip };
