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

const shot = (name) => spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i)
$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${join(out, name + '-screen.png')}')`], { stdio: 'inherit' });

async function run(exe, name) {
  const app = spawn(exe, [], { stdio: 'inherit', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222' } });
  await sleep(25000);
  log(`${name}: alive=${app.exitCode === null} bundle-stamp=${existsSync(join(data, 'bundle-stamp'))}`);
  shot(name);
  await probe(name);
  spawnSync('taskkill', ['/PID', String(app.pid)]);
  await sleep(5000);
  spawnSync('taskkill', ['/F', '/T', '/PID', String(app.pid)]);
  spawnSync('taskkill', ['/F', '/IM', 'msedgewebview2.exe']);
  await sleep(5000);
}

let exe = install(oldSetup);
await run(exe, '1-old');
await run(exe, '2-old');
exe = install(newSetup);
await run(exe, '3-new');
await run(exe, '4-new');
