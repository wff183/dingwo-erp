'use strict';
/* 钉我进销存 托盘启动器（编译为带图标的 DingwoErp2.3.0.exe）
 * 纯 Node 内置模块，供 Single Executable Application 打包。
 * 运行方式：GUI 子系统、无控制台窗口；后台启动内置 Node 运行时跑 server.js，
 *          等待服务就绪、打开浏览器，并在系统托盘显示图标（打开系统 / 退出）。
 *          支持 --stop / --no-browser / --check / --port=xxxx。
 */
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const { spawn, execFileSync, exec } = require('child_process');

const VERSION = 'Beta单机版 v2.3.0';
const ROOT = path.dirname(process.execPath);
const APP = path.join(ROOT, 'app');
const NODE = path.join(ROOT, 'runtime', 'node.exe');
const SERVER = path.join(APP, 'server.js');
const DATA = path.join(APP, 'data');
const PID_FILE = path.join(DATA, 'server.pid');
const TRAY_PID_FILE = path.join(DATA, 'tray.pid');
const TRAY_SCRIPT = path.join(DATA, 'tray.ps1');
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ARGS = process.argv.slice(2).map((a) => String(a).toLowerCase());
const NO_BROWSER = ARGS.includes('--no-browser') || ARGS.includes('--check');

try { if (process.stdout) process.stdout.on('error', () => {}); } catch (_) {}
try { if (process.stderr) process.stderr.on('error', () => {}); } catch (_) {}

function say(s) { try { if (process.stdout) process.stdout.write(s + '\n'); } catch (_) {} }
function logLine(s) {
  try { fs.appendFileSync(path.join(DATA, 'launcher.log'), `[${new Date().toISOString()}] ${s}\n`); } catch (_) {}
}
function fail(msg) {
  say('[启动失败] ' + msg);
  logLine('FAIL ' + msg);
  try {
    const command = "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('" + String(msg).replace(/'/g, "''") + "', '钉我进销存') | Out-Null";
    const b64 = Buffer.from(command, 'utf16le').toString('base64');
    spawn(PS_EXE, ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', b64], { stdio: 'ignore', windowsHide: true });
  } catch (_) {}
}

function readPid(file) {
  try {
    const pid = Number(String(fs.readFileSync(file || PID_FILE, 'utf8')).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch (_) { return null; }
}

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

function killPid(pid) {
  if (!alive(pid)) return false;
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); return true; } catch (_) { return false; }
}

function stopServer() {
  let stopped = false;
  const sp = readPid(PID_FILE);
  if (killPid(sp)) stopped = true;
  try { fs.unlinkSync(PID_FILE); } catch (_) {}
  const tp = readPid(TRAY_PID_FILE);
  if (killPid(tp)) stopped = true;
  try { fs.unlinkSync(TRAY_PID_FILE); } catch (_) {}
  if (stopped) say('   钉我进销存 服务已停止。');
  else say('   钉我进销存 服务当前没有运行。');
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

function health(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 700 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(res.statusCode === 200 && /"ok"\s*:\s*true/.test(body)));
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function openBrowser(url) {
  if (NO_BROWSER) return;
  try {
    exec('start "" "' + url + '"', { windowsHide: true }, () => {});
  } catch (_) {
    try { spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' }).unref(); } catch (_) {}
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 系统托盘图标（PowerShell WinForms NotifyIcon）。写文件时带 UTF-8 BOM，避免中文乱码。
const TRAY_PS = [
  "param([int]$Port = 8787, [string]$ExePath = '')",
  "$ErrorActionPreference = 'SilentlyContinue'",
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -AssemblyName System.Drawing",
  "$url = 'http://127.0.0.1:' + $Port + '/'",
  "$pidFile = Join-Path $PSScriptRoot 'tray.pid'",
  "try { Set-Content -Path $pidFile -Value $PID -Encoding ASCII } catch {}",
  "function Open-Erp { try { Start-Process $url } catch {} }",
  "$icon = $null",
  "try { if ($ExePath -and (Test-Path $ExePath)) { $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($ExePath) } } catch {}",
  "if (-not $icon) { $icon = [System.Drawing.SystemIcons]::Application }",
  "$notify = New-Object System.Windows.Forms.NotifyIcon",
  "$notify.Icon = $icon",
  "$notify.Text = '钉我进销存 · 运行中'",
  "$menu = New-Object System.Windows.Forms.ContextMenuStrip",
  "$itemOpen = $menu.Items.Add('打开钉我进销存')",
  "$itemOpen.add_Click({ Open-Erp })",
  "[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))",
  "$itemExit = $menu.Items.Add('退出钉我进销存（停止服务）')",
  "$itemExit.add_Click({ $script:exiting = $true })",
  "$notify.ContextMenuStrip = $menu",
  "$notify.add_DoubleClick({ Open-Erp })",
  "$notify.Visible = $true",
  "try { $notify.ShowBalloonTip(2200, '钉我进销存', '服务已在后台运行，双击右下角图标打开系统', [System.Windows.Forms.ToolTipIcon]::Info) } catch {}",
  "$script:exiting = $false",
  "$script:lastServerPid = 0",
  "$serverPidPath = Join-Path $PSScriptRoot 'server.pid'",
  "while (-not $script:exiting) {",
  "  try { [System.Windows.Forms.Application]::DoEvents() } catch {}",
  "  try { if (Test-Path $serverPidPath) { $sp = [int](Get-Content $serverPidPath -ErrorAction Stop | Select-Object -First 1); if ($sp -gt 0) { $script:lastServerPid = $sp } } } catch {}",
  "  if ($script:lastServerPid -gt 0 -and -not (Get-Process -Id $script:lastServerPid -ErrorAction SilentlyContinue)) { $script:exiting = $true }",
  "  Start-Sleep -Milliseconds 150",
  "}",
  "try { $notify.Visible = $false; $notify.Dispose() } catch {}",
  "try { Remove-Item -Path $pidFile -Force -ErrorAction SilentlyContinue } catch {}",
  "exit 0",
].join('\r\n');

function writeTrayScript() {
  try { fs.writeFileSync(TRAY_SCRIPT, '\uFEFF' + TRAY_PS, 'utf8'); return true; } catch (_) { return false; }
}

let trayProc = null;
function spawnTray(port) {
  if (!writeTrayScript()) return false;
  try {
    trayProc = spawn(PS_EXE, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden', '-File', TRAY_SCRIPT, String(port), process.execPath], {
      stdio: 'ignore', windowsHide: true, detached: false,
    });
    trayProc.on('error', () => {});
    return true;
  } catch (_) { return false; }
}

async function main() {
  if (ARGS.includes('--check')) {
    say('OK ' + VERSION + ' | root=' + ROOT + ' | node=' + fs.existsSync(NODE) + ' | server=' + fs.existsSync(SERVER));
    return;
  }
  if (ARGS.includes('--stop')) { stopServer(); return; }

  if (!fs.existsSync(NODE) || !fs.existsSync(SERVER)) {
    fail('缺少运行环境或程序文件。请确认「DingwoErp2.3.0.exe」与 app、runtime 两个文件夹在同一目录。');
    return;
  }
  try { fs.mkdirSync(DATA, { recursive: true }); } catch (_) {}

  // 已有实例：直接打开浏览器（不再启动第二个服务/托盘）
  const oldPid = readPid(PID_FILE);
  if (alive(oldPid)) {
    for (let p = 8787; p < 8800; p += 1) {
      if (await health(p)) {
        say('   钉我进销存 已在运行： http://127.0.0.1:' + p);
        openBrowser('http://127.0.0.1:' + p + '/');
        return;
      }
    }
  }

  const preferred = (() => {
    const arg = process.argv.slice(2).find((a) => /^--port=\d+$/.test(a));
    return arg ? Number(arg.split('=')[1]) : 8787;
  })();
  let port = 0;
  for (let p = preferred; p < preferred + 12; p += 1) {
    if (await portFree(p)) { port = p; break; }
  }
  if (!port) { fail('8787 起的端口都被占用，请关闭占用程序后重试。'); return; }

  const child = spawn(NODE, [SERVER], {
    cwd: APP,
    env: Object.assign({}, process.env, { PORT: String(port), DINGWO_LAUNCHER: '1' }),
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => {});
  try { fs.writeFileSync(PID_FILE, String(child.pid), 'utf8'); } catch (_) {}

  let stopped = false;
  const cleanup = (killTray) => {
    if (stopped) return;
    stopped = true;
    try { child.kill(); } catch (_) {}
    if (killTray && trayProc) { try { trayProc.kill(); } catch (_) {} }
    try { fs.unlinkSync(PID_FILE); } catch (_) {}
  };
  process.on('exit', () => cleanup(true));
  ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM'].forEach((sig) => {
    process.on(sig, () => { cleanup(true); process.exit(0); });
  });

  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null) break;
    if (await health(port)) { ready = true; break; }
    await sleep(300);
  }
  if (!ready) {
    fail('服务未在 20 秒内就绪。端口：' + port);
    cleanup(true);
    return;
  }

  openBrowser('http://127.0.0.1:' + port + '/');
  const trayOk = spawnTray(port);
  logLine('started port=' + port + ' pid=' + child.pid + ' tray=' + trayOk);

  // 托盘退出（用户点「退出」）→ 结束服务并退出本守护进程
  if (trayProc) {
    trayProc.on('exit', () => { logLine('tray exit'); cleanup(false); process.exit(0); });
  }
  // 服务意外退出 → 关闭托盘并退出
  child.on('exit', (code) => {
    logLine('server exit code=' + code);
    cleanup(true);
    process.exit(0);
  });

  // 托盘启动失败（无 PowerShell 等）时保底：服务继续常驻本进程
  if (!trayOk) {
    setInterval(() => {}, 30000);
  }
}

main().catch((err) => {
  fail(err && err.message ? err.message : String(err));
});
