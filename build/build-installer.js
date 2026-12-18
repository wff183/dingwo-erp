'use strict';
/* 构建单文件安装程序：7z 归档 + 品牌化 SFX stub + config */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BUILD = __dirname;
const DIST = path.join(BUILD, '..', 'dist');
const PAYLOAD = path.join(BUILD, 'payload');
const PACKAGE = path.join(PAYLOAD, 'package');
const TOOLS = path.join(BUILD, 'tools', 'node_modules');
const RCEDIT = path.join(TOOLS, 'rcedit', 'bin', 'rcedit-x64.exe');
const ZA = path.join(BUILD, 'SFXTMP', '7zr.exe'); // 与 SFX stub 同为 9.20，保证兼容
const SFX = path.join(BUILD, 'setup.sfx');
const BRANDED = path.join(BUILD, 'setup-branded.sfx');
const CONFIG = path.join(BUILD, 'sfx-config.txt');
const ARCHIVE = path.join(BUILD, 'installer.7z');
const ICON = path.join(BUILD, 'dingwo.ico');
const OUT = path.join(DIST, 'DingwoErp2.3.0-安装程序.exe');

function run(label, bin, args, opts = {}) {
  process.stdout.write('  ' + label + ' ... ');
  try {
    execFileSync(bin, args, Object.assign({ stdio: ['ignore', 'pipe', 'pipe'], cwd: PAYLOAD }, opts));
    process.stdout.write('OK\n');
  } catch (err) {
    process.stdout.write('FAIL\n');
    throw new Error(label + ' 失败:\n' + String((err.stdout || '') + (err.stderr || '')).slice(0, 2000));
  }
}

console.log('构建 DingwoErp2.3.0-安装程序.exe');

// 1) 校验载荷（程序文件由外层系统复制命令准备，避免大目录在 Node 内复制）
for (const rel of ['DingwoErp2.3.0.exe', path.join('runtime', 'node.exe'),
  path.join('app', 'server.js'), path.join('app', 'public', 'index.html')]) {
  const p = path.join(PACKAGE, rel);
  if (!fs.existsSync(p)) throw new Error('载荷缺失: ' + rel);
}
console.log('  payload/package 就绪 (' +
  (fs.statSync(path.join(PACKAGE, 'DingwoErp2.3.0.exe')).size / 1048576).toFixed(0) + ' MB 启动器)');

// 2) PowerShell 脚本转 UTF-8 BOM（Windows PowerShell 5.1 需要）
for (const rel of ['install.ps1', path.join('package', 'uninstall.ps1')]) {
  const p = path.join(PAYLOAD, rel);
  const text = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(p, '\uFEFF' + text, 'utf8');
}
console.log('  PowerShell 脚本已转 UTF-8 BOM');

// 3) 用同版本 7za 打包（LZMA，solid）
try { fs.unlinkSync(ARCHIVE); } catch (_) {}
run('压缩安装载荷', ZA, ['a', '-t7z', ARCHIVE, '*', '-m0=LZMA:d=16m', '-ms=on', '-r', '-y']);
console.log('  归档大小: ' + (fs.statSync(ARCHIVE).size / 1048576).toFixed(1) + ' MB');

// 4) 先给干净的 stub 设置图标与版本（避免改动 overlay 数据）
fs.copyFileSync(SFX, BRANDED);
// asInvoker 清单：关闭 Windows 对「安装程序」类文件的自动提权检测，
// 保证普通用户双击即可安装，不会弹出 UAC。
run('写入 asInvoker 清单', RCEDIT, [BRANDED, '--application-manifest', path.join(BUILD, 'asinvoker.manifest')]);
const rcArgs = [BRANDED, '--set-icon', ICON, '--set-file-version', '2.3.0.0',
  '--set-product-version', '2.3.0.0'];
for (const [k, v] of [
  ['CompanyName', '钉我进销存'],
  ['FileDescription', '钉我进销存 安装程序 · Beta单机版 v2.3.0'],
  ['ProductName', '钉我进销存'],
  ['LegalCopyright', '仅供学习交流，不得用于商业用途'],
  ['OriginalFilename', 'DingwoErp2.3.0-安装程序.exe'],
]) rcArgs.push('--set-version-string', k, v);
run('品牌化安装器外壳', RCEDIT, rcArgs);

// 5) 拼接 stub + config + archive
const parts = [fs.readFileSync(BRANDED), fs.readFileSync(CONFIG), fs.readFileSync(ARCHIVE)];
fs.writeFileSync(OUT, Buffer.concat(parts));
console.log('  产物: ' + OUT);
console.log('  大小: ' + (fs.statSync(OUT).size / 1048576).toFixed(1) + ' MB');

// 6) 结构自检
const out = fs.readFileSync(OUT);
const cfg = fs.readFileSync(CONFIG);
const arc = fs.readFileSync(ARCHIVE);
const cfgAt = out.indexOf(cfg);
console.log('  config 标记偏移: ' + cfgAt);
console.log('  归档尾段一致: ' + (out.subarray(out.length - arc.length).equals(arc)));
const sig7z = Buffer.from([0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]);
console.log('  7z 签名: ' + (out.includes(sig7z) ? 'OK' : '缺失'));
