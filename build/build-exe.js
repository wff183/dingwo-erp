'use strict';
/* 构建「DingwoErp2.3.0.exe」：Node SEA 生成 blob -> 复制运行时 -> 设置图标/版本 -> 注入 blob */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BUILD = __dirname;
const DIST = path.join(BUILD, '..', 'dist', 'DingwoErp2.3.0-空白安装包');
const TOOLS = path.join(BUILD, 'tools', 'node_modules');
const NODE_SRC = path.join(DIST, 'runtime', 'node.exe');
const RCEDIT = path.join(TOOLS, 'rcedit', 'bin', 'rcedit-x64.exe');
const POSTJECT = path.join(TOOLS, 'postject', 'dist', 'cli.js');
const ICON = path.join(BUILD, 'dingwo.ico');
const EXE = path.join(DIST, 'DingwoErp2.3.0.exe');
const BLOB = path.join(BUILD, 'sea-prep.blob');
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

function run(label, bin, args) {
  process.stdout.write('  ' + label + ' ... ');
  try {
    execFileSync(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: BUILD });
    process.stdout.write('OK\n');
  } catch (err) {
    process.stdout.write('FAIL\n');
    const out = (err.stdout || '') + '\n' + (err.stderr || '');
    throw new Error(label + ' 失败:\n' + String(out).slice(0, 2000));
  }
}

console.log('构建 DingwoErp2.3.0.exe');
run('生成 SEA blob', NODE_SRC, ['--experimental-sea-config', path.join(BUILD, 'sea-config.json')]);
if (!fs.existsSync(BLOB)) throw new Error('未生成 blob');

fs.copyFileSync(NODE_SRC, EXE);
fs.chmodSync(EXE, 0o755);
console.log('  复制运行时 -> DingwoErp2.3.0.exe (' + (fs.statSync(EXE).size / 1048576).toFixed(1) + ' MB)');

const versionPairs = [
  ['CompanyName', '钉我进销存'],
  ['FileDescription', '钉我进销存 · Beta单机版启动器'],
  ['ProductName', '钉我进销存'],
  ['LegalCopyright', '仅供学习交流，不得用于商业用途'],
  ['OriginalFilename', 'DingwoErp2.3.0.exe'],
  ['InternalName', 'DingwoErp2.3.0'],
];
const rcArgs = [EXE, '--set-icon', ICON, '--set-file-version', '2.3.0.0',
  '--set-product-version', '2.3.0.0'];
for (const [k, v] of versionPairs) rcArgs.push('--set-version-string', k, v);
run('写入图标与版本信息', RCEDIT, rcArgs);

run('注入 SEA blob', process.execPath, [POSTJECT, EXE, 'NODE_SEA_BLOB', BLOB,
  '--sentinel-fuse', FUSE]);

// 把 PE 子系统由 CUI(3) 改写为 GUI(2)：双击不再分配/弹出黑色控制台窗口，改由托盘图标常驻
(function patchSubsystem() {
  const buf = fs.readFileSync(EXE);
  const pe = buf.readUInt32LE(0x3C);
  if (buf.toString('ascii', pe, pe + 4) !== 'PE\0\0') throw new Error('PE 头异常');
  const opt = pe + 24;
  const sub = opt + 68;
  const old = buf.readUInt16LE(sub);
  buf.writeUInt16LE(2, sub);
  fs.writeFileSync(EXE, buf);
  console.log('  子系统: ' + old + ' -> 2 (GUI，无控制台窗口)');
})();

console.log('  产物: ' + EXE);
console.log('  大小: ' + (fs.statSync(EXE).size / 1048576).toFixed(1) + ' MB');

console.log('\n自检 --check:');
try {
  const out = execFileSync(EXE, ['--check'], { encoding: 'utf8', timeout: 20000, cwd: DIST });
  process.stdout.write('  ' + out.trim() + '\n');
} catch (err) {
  console.error('  自检失败:', String((err.stdout || '') + (err.stderr || err.message)).slice(0, 1000));
  process.exitCode = 1;
}
