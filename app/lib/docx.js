'use strict';

const { readZip } = require('./xlsx');

function decodeXml(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function docxToText(buffer) {
  const zip = readZip(buffer);
  const entry = zip.entries.get('word/document.xml');
  if (!entry) throw new Error('不是有效的 Word 文档：缺少 word/document.xml');
  let xml = zip.read('word/document.xml').toString('utf8');
  xml = xml
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:tc>/g, '\t');
  const text = decodeXml(xml.replace(/<[^>]+>/g, ''))
    .replace(/\t+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, bytes: buffer.length };
}

module.exports = { docxToText };
