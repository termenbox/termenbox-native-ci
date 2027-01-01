// Drives an installed Windows build's browser tabs with real clicks and keys, and records what the screen, a local page,
// the app's stderr and (optionally) the WebView2 debugging ports say.
// Usage: node windows-tabs.mjs <exe> <out dir> <pass name> <plain|debug> [seed]
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const [exeArg, outArg, name, mode, seed] = process.argv.slice(2);
const exe = resolve(exeArg);
const out = resolve(outArg);
const debug = mode === 'debug';
mkdirSync(out, { recursive: true });
const data = join(process.env.LOCALAPPDATA, 'dev.termenbox.app');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => { console.log(s); appendFileSync(join(out, 'results.txt'), s + '\n'); };
const check = (what, ok, extra = '') => log(`${name}: check ${what}=${ok ? 'ok' : 'FAIL'} ${extra}`);

const hits = [];
const page = `<!doctype html><title>Local page</title><body style="margin:0;background:#2a7;font:28px sans-serif">
<a href="/popup-from-page" target="_blank" style="position:fixed;left:40px;top:40px;width:300px;height:80px;background:#fff;display:block">new tab link</a>
<div style="position:fixed;left:40px;top:160px">local page <b id=w></b></div>
<script>const say = () => { fetch('/log?path=' + location.pathname + '&width=' + innerWidth); w.textContent = location.pathname + ' ' + innerWidth; }; addEventListener('resize', say); say();</script>`;
const server = createServer((req, res) => { hits.push(req.url); res.setHeader('content-type', 'text/html'); res.end(req.url.startsWith('/log') ? '' : page); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const local = `http://127.0.0.1:${server.address().port}`;
const hit = (p) => hits.includes(p);
const width = (p) => Number(hits.filter((h) => h.startsWith(`/log?path=${p}&`)).at(-1)?.split('width=')[1] ?? 0);

const key = 'Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
for (const hive of ['HKLM', 'HKCU']) {
  if (debug) execFileSync('reg', ['add', `${hive}\\${key}`, '/v', 'termenbox-tauri.exe', '/t', 'REG_SZ', '/d', '--remote-debugging-port=0', '/f']);
  else spawnSync('reg', ['delete', `${hive}\\${key}`, '/f']);
}

const helpers = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W {
[StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; }
[StructLayout(LayoutKind.Sequential)] public struct R { public int L; public int T; public int Right; public int B; }
[DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, ref R r);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool r);
[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, ref R r);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e); }
"@
`;
let app, hwnd = 0;
function ps(body) {
  const script = `${helpers}
$h = ${hwnd ? `[IntPtr]${hwnd}` : `(Get-Process -Id ${app.pid}).MainWindowHandle`}
${body}`;
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '-'], { input: script, encoding: 'utf8' });
  if (r.status !== 0 || r.stderr) log(`${name}: ps error ${String(r.stderr).slice(0, 300)}`);
  return (r.stdout ?? '').trim();
}
const screenClick = (x, y) => ps(`[W]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null; Start-Sleep -Milliseconds 150; [W]::mouse_event(2,0,0,0,[IntPtr]::Zero); [W]::mouse_event(4,0,0,0,[IntPtr]::Zero)`);
const rect = () => { const [l, t, r, b] = ps('$r = New-Object W+R; [W]::GetWindowRect($h, [ref]$r) | Out-Null; "$($r.L) $($r.T) $($r.Right) $($r.B)"').split(' ').map(Number); return { l, t, r, b }; };
const state = () => ps('"iconic=$([W]::IsIconic($h)) visible=$([W]::IsWindowVisible($h)) foreground=$([W]::GetForegroundWindow() -eq $h)"');
// The taskbar button of the app, where this runner's taskbar puts it.
const taskbar = () => screenClick(722, 744);
const focus = () => ps('[W]::SetForegroundWindow($h) | Out-Null');
const click = (x, y) => ps(`$p = New-Object W+P; $p.X = ${Math.round(x)}; $p.Y = ${Math.round(y)}; [W]::ClientToScreen($h, [ref]$p) | Out-Null
[W]::SetCursorPos($p.X, $p.Y) | Out-Null; Start-Sleep -Milliseconds 150; [W]::mouse_event(2,0,0,0,[IntPtr]::Zero); [W]::mouse_event(4,0,0,0,[IntPtr]::Zero)`);
const keys = (k) => ps(`[System.Windows.Forms.SendKeys]::SendWait('${k}')`);
const size = () => { const [w, h, dpi] = ps('$r = New-Object W+R; [W]::GetClientRect($h, [ref]$r) | Out-Null; "$($r.Right) $($r.B) $([W]::GetDpiForWindow($h))"').split(' ').map(Number); return { w, h, dpi }; };
const shot = (what) => ps(`$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; $g = [System.Drawing.Graphics]::FromImage($i)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save('${join(out, `${name}-${what}.png`)}'); $g.Dispose(); $i.Dispose()`);

// ---- debugging ports: one per browser data folder ----
function ports(dir = data, depth = 0, found = []) {
  if (!existsSync(dir) || depth > 3) return found;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (f === 'DevToolsActivePort') found.push(Number(readFileSync(p, 'utf8').split('\n')[0]));
    else { try { if (statSync(p).isDirectory()) ports(p, depth + 1, found); } catch {} }
  }
  return found;
}
async function targets() {
  const all = [];
  for (const port of ports()) { try { all.push(...(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page')); } catch {} }
  return all;
}
async function evaluate(match, expression, userGesture = true) {
  const t = (await targets()).find((x) => x.url.startsWith(match));
  if (!t) return { missing: match };
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const r = await new Promise((ok) => {
    ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id === 1) ok(j); };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture } }));
    setTimeout(() => ok({ timeout: true }), 10000);
  });
  ws.close();
  return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? r;
}
const dump = async (what) => { if (debug) log(`${name}: targets ${what}: ${(await targets()).map((t) => `${t.url} "${t.title}"`).join(' | ')}`); };

// Where a strip button is: asked of the strip itself when it can be, else the place it has at 96 DPI.
async function strip(id, x, y) {
  if (!debug) return [x, y];
  const r = await evaluate('http://tabs.localhost/strip.html', `(() => { const b = document.getElementById('${id}').getBoundingClientRect(); return JSON.stringify([b.x + b.width / 2, b.y + b.height / 2, b.width]); })()`);
  log(`${name}: strip #${id} ${JSON.stringify(r)}`);
  const v = typeof r === 'string' ? JSON.parse(r) : null;
  return v && v[2] > 0 ? [v[0], v[1]] : [x, y];
}
const press = async (id, x, y) => click(...(await strip(id, x, y)));

const stored = () => { try { return readFileSync(join(data, 'desktop_tabs.json'), 'utf8'); } catch { return '(none)'; } };
let stderrFile;
async function start(launch) {
  stderrFile = join(out, `${name}-${launch}-stderr.txt`);
  writeFileSync(stderrFile, '');
  app = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [app.stdout, app.stderr]) s.on('data', (d) => appendFileSync(stderrFile, d));
  app.on('exit', (code) => log(`${name}: ${launch} exit code=${code}`));
  await sleep(20000);
  hwnd = 0;
  hwnd = Number(ps('"$([long]$h)"'));
  focus(); await sleep(1500);
  log(`${name}: ${launch} window ${JSON.stringify(size())} alive=${app.exitCode === null}`);
}
async function quit(launch) {
  const w = rect();
  log(`${name}: ${launch} before close: ${state()} rect ${JSON.stringify(w)}`);
  screenClick(w.r - 30, w.t + 16);
  await sleep(6000);
  log(`${name}: ${launch} after window close: exited=${app.exitCode !== null}`);
  spawnSync('taskkill', ['/F', '/T', '/PID', String(app.pid)]);
  spawnSync('taskkill', ['/F', '/IM', 'msedgewebview2.exe']);
  await sleep(4000);
  log(`${name}: ${launch} stderr: ${readFileSync(stderrFile, 'utf8').trim() || '(empty)'}`);
}

try {
  await start('first');
  shot('01-start'); await dump('start');

  await press('new', 156, 20); await sleep(3000); shot('02-plus');
  keys('https://example.com{ENTER}'); await sleep(8000); shot('03-example');
  log(`${name}: stored after example: ${stored()}`);
  check('example_loaded', stored().includes('Example Domain'), '(title reported by the page view)');
  await dump('example');

  if (seed) {
    await quit('first');
  } else {
    // The second tab takes the spare view.
    await press('new', 308, 20); await sleep(3000);
    keys(`${local}/second{ENTER}`); await sleep(5000); shot('04-second-tab');
    check('second_tab_loads', hit('/second'));
    log(`${name}: stored after second: ${stored()}`);

    // A link inside a page that asks for a new window.
    const before = size();
    click(190, 84 + 80); await sleep(5000); shot('05-page-link');
    check('page_link_opens_tab', hit('/popup-from-page'));

    // Split, by the button.
    const whole = width('/popup-from-page') || before.w;
    await press('split', size().w - 150, 60); await sleep(4000); shot('06-split');
    const half = width('/popup-from-page');
    check('split', half > 0 && half < whole * 0.6, `widths ${whole} ${half}`);
    await press('split', size().w - 150, 60); await sleep(3000); shot('07-unsplit');

    // Other window sizes: maximised, small, minimised and back.
    ps('[W]::ShowWindow($h, 3) | Out-Null'); await sleep(3000); shot('08-maximised');
    const max = width('/popup-from-page');
    ps('[W]::ShowWindow($h, 9) | Out-Null; [W]::MoveWindow($h, 0, 0, 800, 600, $true) | Out-Null'); await sleep(3000); shot('09-small');
    const small = width('/popup-from-page');
    // Minimise with the title bar's button, bring back from the taskbar.
    const w = rect();
    screenClick(w.r - 122, w.t + 16); await sleep(2000);
    log(`${name}: after minimise button: ${state()}`);
    taskbar(); await sleep(3000); shot('10-restored');
    log(`${name}: after taskbar click: ${state()}`);
    check('minimise_restore', state() === 'iconic=False visible=True foreground=True', state());
    const b = hits.length;
    click(190, 84 + 80); await sleep(4000); shot('10b-click-after-restore');
    check('page_takes_clicks_after_restore', hits.slice(b).includes('/popup-from-page'));
    check('resize_follows', max > small && small > 0, `maximised ${max} small ${small}`);
    ps('[W]::MoveWindow($h, 0, 0, 1024, 728, $true) | Out-Null'); await sleep(2000);

    // Keys from a page: close the tab.
    click(500, 450); await sleep(500); keys('^w'); await sleep(3000); shot('11-ctrl-w');

    // Links from the client: the Termenbox tab first.
    await press('home', 60, 20); await sleep(2000); shot('12-termenbox');
    if (debug) {
      const client = 'http://tauri.localhost/';
      // What a click on a terminal link calls.
      log(`${name}: window.open returned ${await evaluate(client, `String(window.open('${local}/from-window-open', '_blank'))`)}`);
      await sleep(5000); shot('13-from-window-open');
      check('client_window_open', hit('/from-window-open'));
      // A page request that no click stands behind, as a program on a server asks for a sign-in page.
      await press('home', 60, 20); await sleep(9000);
      log(`${name}: without a gesture: ${await evaluate(client, `JSON.stringify({ active: navigator.userActivation.isActive, returned: String(window.open('${local}/from-no-gesture', '_blank')) })`, false)}`);
      await sleep(5000); shot('13b-from-no-gesture');
      check('client_window_open_without_gesture', hit('/from-no-gesture'));
      log(`${name}: ${await evaluate(client, 'navigator.userAgent')}`);
      await press('home', 60, 20); await sleep(1500);
      log(`${name}: openLink ${await evaluate(client, `window.__termenboxPlatform.openLink('${local}/from-open-link').then(() => 'ok', (e) => 'error ' + e)`)}`);
      await sleep(5000); shot('14-from-open-link');
      check('client_open_link', hit('/from-open-link'));
      await press('home', 60, 20); await sleep(1500);
      await evaluate(client, `(() => { const a = document.createElement('a'); a.href = '${local}/from-anchor'; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'anchor'; a.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;height:80px;background:#fd0;z-index:2147483647;display:block'; document.body.append(a); return 'ok'; })()`);
      await sleep(1000);
      click(170, 84 + 60); await sleep(5000); shot('15-from-anchor');
      check('client_anchor_click', hit('/from-anchor'));
    }

    await quit('first');
  }

  // What a restart brings back.
  await start('second');
  shot('20-restart'); log(`${name}: stored at restart: ${stored()}`);
  const n = hits.length;
  await press('new', Math.min(156 + 153 * (JSON.parse(stored().startsWith('{') ? stored() : '{"tabs":[]}').tabs.length), 941), 20); await sleep(3000);
  keys(`${local}/after-restart{ENTER}`); await sleep(5000); shot('21-after-restart');
  check('tab_after_restart', hits.slice(n).includes('/after-restart'));
  await quit('second');
} catch (e) {
  log(`${name}: harness error ${e.stack}`);
} finally {
  log(`${name}: requests ${hits.join(' ')}`);
  server.close();
  process.exit(0);
}
