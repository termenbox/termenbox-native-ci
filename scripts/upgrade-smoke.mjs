// Installs one published Windows build, then another over it, and reads what each launch shows.
// Usage: node upgrade-smoke.mjs <old setup.exe> <new setup.exe> <out dir>
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [oldSetup, newSetup, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => { console.log(s); appendFileSync(join(out, 'results.txt'), s + '\n'); };
const dir = join(process.env.LOCALAPPDATA, 'Termenbox');
const data = join(process.env.LOCALAPPDATA, 'dev.termenbox.app');

const install = (setup) => {
  execFileSync(setup, ['/S'], { stdio: 'inherit' });
  const exe = readdirSync(dir).find((f) => /^termenbox.*\.exe$/i.test(f) && !/uninstall|browser/i.test(f));
  log(`installed ${setup} -> ${exe}`);
  return join(dir, exe);
};

async function cdp(target, work) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0; const waiting = new Map(); const events = [];
  ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id) waiting.get(j.id)?.(j); else events.push(j); };
  const send = (method, params = {}) => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); setTimeout(() => ok({ timeout: true }), 15000); });
  try { return await work(send, events); } finally { ws.close(); }
}

const STATE = `(async () => JSON.stringify({
  url: location.href, ready: document.readyState, html: document.documentElement.outerHTML.length,
  text: (document.body?.innerText || '').slice(0, 200),
  controller: navigator.serviceWorker?.controller?.scriptURL ?? null,
  regs: (await navigator.serviceWorker?.getRegistrations?.() ?? []).length,
  caches: await (self.caches?.keys() ?? []),
  scripts: [...document.scripts].map((s) => s.src),
}))()`;

async function probe(name) {
  let list = [];
  try { list = await (await fetch('http://127.0.0.1:9222/json/list')).json(); }
  catch (e) { log(`${name}: no debugging port (${e.message})`); }
  for (const [n, t] of list.entries()) {
    log(`${name}: target ${t.type} ${t.url}`);
    if (t.type !== 'page') continue;
    await cdp(t, async (send, events) => {
      await send('Runtime.enable'); await send('Log.enable');
      const r = await send('Runtime.evaluate', { expression: STATE, awaitPromise: true, returnByValue: true });
      log(`${name}: state ${r.result?.result?.value ?? JSON.stringify(r)}`);
      await sleep(1000);
      for (const e of events) if (/consoleAPICalled|exceptionThrown|entryAdded/.test(e.method)) log(`${name}: ${e.method} ${JSON.stringify(e.params).slice(0, 600)}`);
      const s = await send('Page.captureScreenshot');
      if (s.result?.data) writeFileSync(join(out, `${name}-${n}.png`), Buffer.from(s.result.data, 'base64'));
    });
  }
}

async function record(name, ms) {
  const seen = new Set(); const open = []; const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    let list = [];
    try { list = await (await fetch('http://127.0.0.1:9222/json/list')).json(); } catch {}
    for (const t of list) {
      if (seen.has(t.id) || !t.webSocketDebuggerUrl) continue;
      seen.add(t.id);
      const tag = `${name} +${Date.now() - t0}ms ${t.type} ${t.url}`;
      log(`${tag}: attached`);
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      let id = 0;
      ws.onopen = () => { for (const m of ['Page.enable', 'Network.enable', 'Log.enable', 'Runtime.enable']) ws.send(JSON.stringify({ id: ++id, method: m })); };
      ws.onmessage = (m) => {
        const j = JSON.parse(m.data), p = j.params ?? {}, at = `${name} +${Date.now() - t0}ms ${t.type}`;
        if (j.method === 'Network.requestWillBeSent') log(`${at} request ${p.type} ${p.request.url.slice(0, 120)}`);
        else if (j.method === 'Network.responseReceived') log(`${at} response ${p.response.status} sw=${p.response.fromServiceWorker} disk=${p.response.fromDiskCache} ${p.response.url.slice(0, 120)}`);
        else if (j.method === 'Network.loadingFailed') log(`${at} failed ${p.type} ${p.errorText} canceled=${p.canceled}`);
        else if (/frameNavigated|loadEventFired|consoleAPICalled|exceptionThrown|entryAdded/.test(j.method ?? '')) log(`${at} ${j.method} ${JSON.stringify(p).slice(0, 400)}`);
      };
      open.push(ws);
    }
    await sleep(100);
  }
  for (const ws of open) ws.close();
}

const shot = (name) => spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i)
$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${join(out, name + '-screen.png')}')`], { stdio: 'inherit' });

async function run(exe, name) {
  const app = spawn(exe, [], { stdio: 'inherit', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222' } });
  await record(name, 25000);
  log(`${name}: alive=${app.exitCode === null} bundle-stamp=${existsSync(join(data, 'bundle-stamp'))}`);
  shot(name);
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.CommandLine }; netstat -ano | Select-String 'LISTENING' | Select-String '127.0.0.1'`], { encoding: 'utf8' });
  log(`${name}: processes ${ps.stdout}`);
  await probe(name);
  let ok = false;
  try {
    for (const t of (await (await fetch('http://127.0.0.1:9222/json/list')).json()).filter((t) => t.type === 'page' && t.url.startsWith('http://tauri.localhost/'))) {
      await cdp(t, async (send) => { const r = await send('Runtime.evaluate', { expression: '(document.body?.innerText || "").length', returnByValue: true }); ok ||= r.result?.result?.value > 20; });
    }
  } catch {}
  log(`VERDICT ${name}: ${ok ? 'renders' : 'WHITE'}`);
  if (!ok && !name.includes('old')) process.exitCode = 1;
  spawnSync('taskkill', ['/PID', String(app.pid)]);
  await sleep(5000);
  spawnSync('taskkill', ['/F', '/T', '/PID', String(app.pid)]);
  spawnSync('taskkill', ['/F', '/IM', 'msedgewebview2.exe']);
  await sleep(5000);
}

const key = 'HKCU\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
for (const k of [key, key.replace('HKCU', 'HKLM')]) for (const v of ['termenbox-tauri.exe', 'dev.termenbox.app', '*']) execFileSync('reg', ['add', k, '/v', v, '/t', 'REG_SZ', '/d', '--remote-debugging-port=9222', '/f']);
let exe = install(oldSetup);
await run(exe, '1-old');
await run(exe, '2-old');
exe = install(newSetup);
await run(exe, '3-new');
for (let i = 4; i <= 10; i++) await run(exe, `${i}-new`);
