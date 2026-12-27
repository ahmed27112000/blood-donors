// اختبار التحديث التلقائي PWA في متصفح حقيقي (Chromium headless):
// يفتح البرنامج، يغيّر النسخة محليًا، يتأكد إن نافذة «في تحديث جديد» ظهرت،
// يدوس تحديث، ويتأكد إن الصفحة فتحت على النسخة الجديدة. بيرجع الملفات زي ما كانت.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 3108, CDP = 9223;
const swFile = path.join(root, 'public/sw.js');
const appFile = path.join(root, 'public/app.js');
const swOrig = fs.readFileSync(swFile, 'utf8');
const appOrig = fs.readFileSync(appFile, 'utf8');
const NEW_VERSION = '9.9.9-test';

const chromeBin = execSync(
  'find ~/.cache/ms-playwright -name chrome-headless-shell -type f | head -1', { encoding: 'utf8' }
).trim();
if (!chromeBin) { console.error('مش لاقي Chromium للاختبار'); process.exit(2); }

const server = spawn('node', ['server.js'], {
  cwd: root, env: { ...process.env, PORT: String(PORT), SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' }, stdio: 'ignore',
});
const profile = fs.mkdtempSync('/tmp/blood-chrome-');
const chrome = spawn(chromeBin, [
  '--headless', '--no-sandbox', '--disable-gpu',
  `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, msgId = 0;
const pending = new Map();
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const res = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 400));
  return res.result?.value;
}
async function waitFor(label, expression, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await evaluate(expression)) { console.log('✔', label); return true; } } catch {}
    await sleep(500);
  }
  console.log('✘', label);
  return false;
}

let ok = true;
try {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {}
    await sleep(200);
  }
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    try {
      const res = await fetch(`http://localhost:${CDP}/json/new?http://localhost:${PORT}/`, { method: 'PUT' });
      target = await res.json();
    } catch { await sleep(300); }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id).resolve(msg.result); pending.delete(msg.id); }
  });
  await cdp('Runtime.enable');
  await cdp('Page.enable');

  ok = await waitFor('الصفحة فتحت والنسخة الأصلية ظاهرة',
    `document.getElementById('app-version')?.textContent === '1.0.0'`) && ok;
  ok = await waitFor('الـ Service Worker بقى مسيطر على الصفحة',
    `navigator.serviceWorker.ready.then(() => Boolean(navigator.serviceWorker.controller))`) && ok;

  // تغيير نسخة وهمي محليًا (زي ما بيحصل عند نشر تحديث)
  fs.writeFileSync(swFile, swOrig.replace("const VERSION = '1.0.0'", `const VERSION = '${NEW_VERSION}'`));
  fs.writeFileSync(appFile, appOrig.replace("const APP_VERSION = '1.0.0'", `const APP_VERSION = '${NEW_VERSION}'`));
  console.log('… غيّرت النسخة محليًا لـ', NEW_VERSION);

  // الفحص الدوري كل دقيقة، بس للاختبار بنطلب فحص فوري زي ما بيحصل عند فتح/رجوع الصفحة
  await evaluate(`navigator.serviceWorker.getRegistration().then(r => r.update()).then(() => true)`);
  ok = await waitFor('نافذة «في تحديث جديد» ظهرت لوحدها',
    `Boolean(document.getElementById('update-modal')) && document.getElementById('update-title')?.textContent.includes('تحديث جديد')`) && ok;

  await evaluate(`document.getElementById('update-now').click(); true`);
  ok = await waitFor('بعد دوس تحديث الصفحة فتحت على النسخة الجديدة',
    `document.getElementById('app-version')?.textContent === '${NEW_VERSION}'`) && ok;
} finally {
  fs.writeFileSync(swFile, swOrig);
  fs.writeFileSync(appFile, appOrig);
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
  fs.rmSync(profile, { recursive: true, force: true });
  console.log('رجّعت ملفات النسخة الأصلية');
}
console.log(ok ? '\nاختبار التحديث: نجح' : '\nاختبار التحديث: فشل');
process.exit(ok ? 0 : 1);
