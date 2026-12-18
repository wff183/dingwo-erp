'use strict';

/**
 * 轻量 PDF 文本提取（零依赖，仅用 Node 内置 zlib）。
 * 目标：离线解析电子发票 PDF（数电票 / 增值税电子发票），取出文本行。
 * 支持：FlateDecode 内容流、Type0(Identity-H) 与简单字体、ToUnicode CMap。
 * 不支持：图片型扫描件（需 OCR）、加密 PDF、对象流(/ObjStm)压缩的对象字典。
 */

const zlib = require('zlib');

/* ------------------------------------------------------------------ *
 * 1. 基础对象解析
 * ------------------------------------------------------------------ */

function inflate(buf) {
  if (!buf || !buf.length) return null;
  const tries = [
    () => zlib.inflateSync(buf),
    () => zlib.inflateRawSync(buf),
    () => zlib.unzipSync(buf),
  ];
  for (const fn of tries) {
    try {
      const out = fn();
      if (out && out.length) return out;
    } catch (_) {
      /* 继续尝试下一种 */
    }
  }
  return null;
}

function ascii(buf) {
  return buf.toString('latin1');
}

/** 扫描全部 `N 0 obj` 对象，返回 Map<num, {dict, stream}> */
function parseObjects(buf) {
  const s = ascii(buf);
  const objects = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s))) {
    const num = Number(m[1]);
    let cursor = m.index + m[0].length;
    let end = s.indexOf('endobj', cursor);
    if (end < 0) break;
    const streamAt = s.indexOf('stream', cursor);
    let dict = '';
    let streamBuf = null;
    if (streamAt >= 0 && streamAt < end) {
      dict = s.slice(cursor, streamAt);
      // 跳过 stream 后的换行
      let dataAt = streamAt + 'stream'.length;
      if (s[dataAt] === '\r') dataAt += 1;
      if (s[dataAt] === '\n') dataAt += 1;
      const lenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      let dataEnd = -1;
      if (lenMatch) {
        const len = Number(lenMatch[1]);
        const guess = dataAt + len;
        if (guess <= s.length && /^\s*endstream/.test(s.slice(guess, guess + 24))) dataEnd = guess;
      }
      if (dataEnd < 0) {
        const e = s.indexOf('endstream', dataAt);
        dataEnd = e >= 0 ? e : end;
      }
      streamBuf = buf.slice(dataAt, dataEnd);
      const after = s.indexOf('endobj', dataEnd);
      if (after >= 0) end = after;
    } else {
      dict = s.slice(cursor, end);
    }
    if (!objects.has(num)) objects.set(num, { dict, stream: streamBuf });
    re.lastIndex = end + 'endobj'.length;
  }
  return objects;
}

/** 取对象流内容（自动解压） */
function streamOf(objects, num) {
  const obj = objects.get(num);
  if (!obj || !obj.stream) return null;
  const dict = obj.dict;
  if (/\/Filter\s*\/FlateDecode/.test(dict)) return inflate(obj.stream);
  if (/\/Filter/.test(dict) && !/\/Filter\s*\/\w*$/.test(dict)) {
    // 非 Flate 图像等，忽略
    if (/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(dict)) return null;
  }
  return obj.stream;
}

function refNum(dict, key) {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict);
  return m ? Number(m[1]) : null;
}

function bufOf(objects, num) {
  return streamOf(objects, num);
}

/* ------------------------------------------------------------------ *
 * 2. ToUnicode CMap
 * ------------------------------------------------------------------ */

function hexToUnicode(hex) {
  let out = '';
  for (let i = 0; i + 3 < hex.length + 1; i += 4) {
    const code = parseInt(hex.slice(i, i + 4), 16);
    if (Number.isFinite(code) && code > 0) out += String.fromCharCode(code);
  }
  return out;
}

function parseCMap(text) {
  const map = new Map();
  let codeLen = 0;
  const bfchar = /beginbfchar([\s\S]*?)endbfchar/g;
  let m;
  while ((m = bfchar.exec(text))) {
    const pair = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g;
    let p;
    while ((p = pair.exec(m[1]))) {
      const key = p[1].toUpperCase();
      map.set(key, hexToUnicode(p[2]));
      codeLen = Math.max(codeLen, key.length);
    }
  }
  const bfrange = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfrange.exec(text))) {
    const body = m[1];
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]*)>|\[([\s\S]*?)\])/g;
    let r;
    while ((r = re.exec(body))) {
      const lo = parseInt(r[1], 16);
      const hi = parseInt(r[2], 16);
      const width = r[1].length;
      codeLen = Math.max(codeLen, width);
      if (r[4] != null) {
        const base = r[4];
        const start = parseInt(base.slice(-4) || '0', 16);
        const prefix = base.slice(0, Math.max(0, base.length - 4));
        for (let i = 0; lo + i <= hi && i < 512; i += 1) {
          const dst = prefix + (start + i).toString(16).padStart(4, '0');
          map.set((lo + i).toString(16).toUpperCase().padStart(width, '0'), hexToUnicode(dst));
        }
      } else if (r[5] != null) {
        const items = r[5].match(/<([0-9a-fA-F]*)>/g) || [];
        items.forEach((it, i) => {
          const hex = it.slice(1, -1);
          map.set((lo + i).toString(16).toUpperCase().padStart(width, '0'), hexToUnicode(hex));
        });
      }
    }
  }
  return { map, codeLen: codeLen || 2 };
}

/* ------------------------------------------------------------------ *
 * 3. 页面资源 / 字体
 * ------------------------------------------------------------------ */

function inlineDictAfter(dict, key) {
  const at = dict.indexOf(`/${key}`);
  if (at < 0) return null;
  let i = at + key.length + 1;
  while (i < dict.length && /\s/.test(dict[i])) i += 1;
  if (dict[i] === '<' && dict[i + 1] === '<') {
    let depth = 0;
    const start = i;
    while (i < dict.length) {
      if (dict[i] === '<' && dict[i + 1] === '<') { depth += 1; i += 2; continue; }
      if (dict[i] === '>' && dict[i + 1] === '>') { depth -= 1; i += 2; if (!depth) return dict.slice(start, i); continue; }
      i += 1;
    }
  }
  return null;
}

function fontMapForPage(objects, pageDict) {
  let resources = inlineDictAfter(pageDict, 'Resources');
  if (!resources) {
    const rn = refNum(pageDict, 'Resources');
    if (rn != null && objects.get(rn)) resources = objects.get(rn).dict;
  }
  const fonts = new Map();
  if (!resources) return fonts;
  let fontDict = inlineDictAfter(resources, 'Font');
  if (!fontDict) {
    const fn = refNum(resources, 'Font');
    if (fn != null && objects.get(fn)) fontDict = objects.get(fn).dict;
  }
  if (!fontDict) return fonts;
  const re = /\/([^\s\/\[\]<>()]+)\s+(\d+)\s+\d+\s+R/g;
  let m;
  while ((m = re.exec(fontDict))) {
    const name = m[1];
    const fontNum = Number(m[2]);
    const fontObj = objects.get(fontNum);
    if (!fontObj) continue;
    const isType0 = /\/Subtype\s*\/Type0/.test(fontObj.dict);
    let cmap = null;
    let codeLen = isType0 ? 2 : 1;
    const tu = refNum(fontObj.dict, 'ToUnicode');
    if (tu != null) {
      const cmapBuf = bufOf(objects, tu);
      if (cmapBuf) {
        const parsed = parseCMap(ascii(cmapBuf));
        if (parsed.map.size) {
          cmap = parsed.map;
          codeLen = parsed.codeLen;
        }
      }
    }
    fonts.set(name, { cmap, codeLen, isType0 });
  }
  return fonts;
}

/* ------------------------------------------------------------------ *
 * 4. 内容流解析
 * ------------------------------------------------------------------ */

function decodeLiteral(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch !== '\\') { out += ch; continue; }
    const nx = str[i + 1];
    if (nx == null) break;
    if (nx === 'n') { out += '\n'; i += 1; }
    else if (nx === 'r') { out += '\r'; i += 1; }
    else if (nx === 't') { out += '\t'; i += 1; }
    else if (nx === 'b') { out += '\b'; i += 1; }
    else if (nx === 'f') { out += '\f'; i += 1; }
    else if (nx === '(' || nx === ')' || nx === '\\') { out += nx; i += 1; }
    else if (/[0-7]/.test(nx)) {
      let oct = '';
      let j = i + 1;
      while (j < str.length && oct.length < 3 && /[0-7]/.test(str[j])) { oct += str[j]; j += 1; }
      out += String.fromCharCode(parseInt(oct, 8));
      i = j - 1;
    } else if (nx === '\n') { i += 1; }
    else { out += nx; i += 1; }
  }
  return out;
}

/** 把 PDF 字符串（二进制 latin1）按字体 CMap 解码成 Unicode */
function decodeBytes(bin, font) {
  const codeLen = font && font.codeLen ? font.codeLen : (font && font.isType0 ? 2 : 1);
  const cmap = font && font.cmap;
  let out = '';
  if (codeLen === 2) {
    for (let i = 0; i + 1 < bin.length; i += 2) {
      const hex = ((bin.charCodeAt(i) << 8) | bin.charCodeAt(i + 1)).toString(16).toUpperCase().padStart(4, '0');
      const hit = cmap && (cmap.get(hex) || cmap.get(hex.replace(/^0+/, '').padStart(4, '0')));
      if (hit != null && hit !== '') out += hit;
      else out += '';
    }
  } else {
    for (let i = 0; i < bin.length; i += 1) {
      const hex = bin.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0');
      const hit = cmap && (cmap.get(hex) || cmap.get(hex.padStart(4, '0')));
      if (hit != null && hit !== '') out += hit;
      else {
        const c = bin.charCodeAt(i);
        out += c >= 32 && c < 127 ? bin[i] : '';
      }
    }
  }
  return out;
}

function tokenize(content) {
  const tokens = [];
  let i = 0;
  const n = content.length;
  while (i < n) {
    const ch = content[i];
    if (ch === '%') {
      while (i < n && content[i] !== '\n') i += 1;
      continue;
    }
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '<' && content[i + 1] === '<') {
      let depth = 0;
      const start = i;
      while (i < n) {
        if (content[i] === '<' && content[i + 1] === '<') { depth += 1; i += 2; continue; }
        if (content[i] === '>' && content[i + 1] === '>') { depth -= 1; i += 2; if (!depth) break; continue; }
        i += 1;
      }
      tokens.push({ t: 'dict', v: content.slice(start, i) });
      continue;
    }
    if (ch === '<') {
      let j = i + 1;
      let hex = '';
      while (j < n && content[j] !== '>') { hex += content[j]; j += 1; }
      i = j + 1;
      let bin = '';
      const clean = hex.replace(/[^0-9a-fA-F]/g, '');
      for (let k = 0; k + 1 < clean.length; k += 2) bin += String.fromCharCode(parseInt(clean.slice(k, k + 2), 16));
      tokens.push({ t: 'str', v: bin, hex: true });
      continue;
    }
    if (ch === '(') {
      let j = i + 1;
      let depth = 1;
      let raw = '';
      while (j < n && depth > 0) {
        const c = content[j];
        if (c === '\\') { raw += c + (content[j + 1] || ''); j += 2; continue; }
        if (c === '(') depth += 1;
        else if (c === ')') { depth -= 1; if (!depth) break; }
        raw += c;
        j += 1;
      }
      i = j + 1;
      tokens.push({ t: 'str', v: decodeLiteral(raw), hex: false });
      continue;
    }
    if (ch === '[') { tokens.push({ t: 'arr' }); i += 1; continue; }
    if (ch === ']') { tokens.push({ t: 'arrend' }); i += 1; continue; }
    if (ch === '/') {
      let j = i + 1;
      let name = '';
      while (j < n && !/[\s\/\[\]<>()%]/.test(content[j])) { name += content[j]; j += 1; }
      tokens.push({ t: 'name', v: name });
      i = j;
      continue;
    }
    let j = i;
    let word = '';
    while (j < n && !/[\s\/\[\]<>()%]/.test(content[j])) { word += content[j]; j += 1; }
    if (!word) { i += 1; continue; }
    i = j;
    if (/^[-+]?\d*\.?\d+$/.test(word)) tokens.push({ t: 'num', v: Number(word) });
    else tokens.push({ t: 'op', v: word });
  }
  return tokens;
}

/* ------------------------------------------------------------------ *
 * 5. 文本收集
 * ------------------------------------------------------------------ */

function mul(m1, m2) {
  // 先应用 m1，再应用 m2
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function collectSegments(content, fonts) {
  const segments = [];
  let stack = [];
  let font = null;
  let leading = 0;
  let ctm = [1, 0, 0, 1, 0, 0];
  const ctmStack = [];
  let tm = [1, 0, 0, 1, 0, 0];

  const numsOf = (st) => st.filter((s) => s.t === 'num').map((s) => s.v);

  const show = (bin) => {
    const text = decodeBytes(bin, font);
    if (!text) return;
    const [x, y] = apply(ctm, tm[4], tm[5]);
    segments.push({ x, y, text });
  };

  const tokens = tokenize(content);
  for (const tk of tokens) {
    if (tk.t !== 'op') {
      if (tk.t !== 'arr' && tk.t !== 'arrend') stack.push(tk);
      continue;
    }
    const op = tk.v;
    if (op === 'q') {
      ctmStack.push(ctm.slice());
    } else if (op === 'Q') {
      if (ctmStack.length) ctm = ctmStack.pop();
    } else if (op === 'cm') {
      const nums = numsOf(stack);
      if (nums.length >= 6) ctm = mul(nums.slice(-6), ctm);
    } else if (op === 'Tf') {
      const name = stack.filter((s) => s.t === 'name').pop();
      if (name) font = fonts.get(name.v) || font;
    } else if (op === 'Tm') {
      const nums = numsOf(stack);
      if (nums.length >= 6) tm = nums.slice(-6);
    } else if (op === 'Td' || op === 'TD') {
      const nums = numsOf(stack);
      if (nums.length >= 2) {
        tm = mul([1, 0, 0, 1, nums[nums.length - 2], nums[nums.length - 1]], tm);
        if (op === 'TD') leading = -nums[nums.length - 1];
      }
    } else if (op === 'TL') {
      const nums = numsOf(stack);
      if (nums.length) leading = nums[nums.length - 1];
    } else if (op === 'T*') {
      tm = mul([1, 0, 0, 1, 0, -leading], tm);
    } else if (op === 'Tj' || op === "'" || op === '"') {
      const str = stack.filter((s) => s.t === 'str').pop();
      if (op !== 'Tj') tm = mul([1, 0, 0, 1, 0, -leading], tm);
      if (str) show(str.v);
    } else if (op === 'TJ') {
      const parts = stack.filter((s) => s.t === 'str');
      if (parts.length) show(parts.map((p) => p.v).join(''));
    } else if (op === 'BT') {
      tm = [1, 0, 0, 1, 0, 0];
    }
    stack = [];
  }
  return segments;
}

/** 按 y 聚合成行，行内按 x 排序 */
function segmentsToLines(segments) {
  const items = segments
    .filter((s) => s.text && s.text.trim())
    .map((s) => ({ ...s, text: s.text.replace(/\u0000/g, '') }));
  if (!items.length) return [];
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  let cur = [];
  let curY = items[0].y;
  const flush = () => {
    if (!cur.length) return;
    cur.sort((a, b) => a.x - b.x);
    lines.push(cur.map((c) => c.text).join(''));
    cur = [];
  };
  for (const it of items) {
    if (Math.abs(it.y - curY) > 3.2) {
      flush();
      curY = it.y;
    }
    cur.push(it);
  }
  flush();
  return lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/* ------------------------------------------------------------------ *
 * 6. 对外接口
 * ------------------------------------------------------------------ */

function extractLines(buf) {
  const objects = parseObjects(buf);
  const pages = [];
  for (const [num, obj] of objects) {
    if (/\/Type\s*\/Page\b/.test(obj.dict) && !/\/Type\s*\/Pages/.test(obj.dict)) {
      pages.push({ num, dict: obj.dict });
    }
  }
  pages.sort((a, b) => a.num - b.num);
  const lines = [];
  for (const page of pages.slice(0, 5)) {
    const fonts = fontMapForPage(objects, page.dict);
    let contents = [];
    const single = refNum(page.dict, 'Contents');
    if (single != null) contents = [single];
    else {
      const arr = /\/Contents\s*\[([^\]]*)\]/.exec(page.dict);
      if (arr) {
        const re = /(\d+)\s+\d+\s+R/g;
        let m;
        while ((m = re.exec(arr[1]))) contents.push(Number(m[1]));
      }
    }
    let text = '';
    for (const c of contents) {
      const b = bufOf(objects, c);
      if (b) text += `${ascii(b)}\n`;
    }
    if (!text) continue;
    lines.push(...segmentsToLines(collectSegments(text, fonts)));
  }
  return lines;
}

module.exports = { extractLines };
