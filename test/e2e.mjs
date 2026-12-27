// اختبار الدايرة كاملة بهويتين + طرف ثالث للتأكد من إخفاء الأرقام
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 3107;
const BASE = `http://localhost:${PORT}`;
const dataFile = path.join(root, 'data.local.json');
const backup = fs.existsSync(dataFile) ? fs.readFileSync(dataFile) : null;
fs.rmSync(dataFile, { force: true });

const server = spawn('node', ['server.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' },
  stdio: 'pipe',
});

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('✔', name); }
  else { failed++; console.log('✘', name); }
}
async function api(token, pathName, body) {
  const res = await fetch(BASE + pathName, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'x-device-token': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const DONOR = 'donor-token-aaaaaaaaaaaaaaaa';
const REQUESTER = 'requester-token-bbbbbbbbbbbb';
const THIRD = 'third-token-cccccccccccccccc';
const INCOMPAT = 'incompat-token-dddddddddddd';
const RECENT = 'recent-token-eeeeeeeeeeeeee';

try {
  // استنى السيرفر يقوم
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/state'); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }

  // ملفات PWA
  const sw = await (await fetch(BASE + '/sw.js')).text();
  check('sw.js فيه VERSION و SKIP_WAITING', sw.includes('VERSION') && sw.includes('SKIP_WAITING'));
  const manifest = await (await fetch(BASE + '/manifest.webmanifest')).json();
  check('manifest عربي standalone', manifest.lang === 'ar' && manifest.display === 'standalone');
  const home = await (await fetch(BASE + '/')).text();
  check('الرئيسية فيها الآية', home.includes('أَحْيَاهَا'));

  // تسجيل متبرع A+ آخر تبرع من زمان
  let r = await api(DONOR, '/api/donor', {
    name: 'متبرع تجريبي', blood_type: 'A+', area: 'جديلة، المنصورة',
    phone: '01001234567', last_donation: '2025-01-01',
  });
  check('تسجيل متبرع', r.status === 200);

  // طلب دم A+ من أهل الحالة
  r = await api(REQUESTER, '/api/requests', {
    blood_type: 'A+', hospital: 'مستشفى الطوارئ بجامعة المنصورة', bags: 2, contact_phone: '01007654321',
  });
  check('نشر طلب', r.status === 200 && r.data.id);
  const reqId = r.data.id;

  // قبل القبول: الأرقام مخفية عن الكل
  let sDonor = (await api(DONOR, '/api/state')).data;
  let req = sDonor.requests.find((x) => x.id === reqId);
  check('المطابقة: فصيلة المتبرع تناسب وجاهز', req.fits_me && req.eligible_me && req.matching_donors >= 1);
  check('قبل القبول رقم أهل الحالة مخفي عن المتبرع', req.contact_phone === null);
  let sReq = (await api(REQUESTER, '/api/state')).data;
  req = sReq.requests.find((x) => x.id === reqId);
  check('قبل القبول مفيش متبرعين ظاهرين لصاحب الطلب', req.accepted_donors.length === 0);
  let sThird = (await api(THIRD, '/api/state')).data;
  req = sThird.requests.find((x) => x.id === reqId);
  check('طرف ثالث مش شايف أي رقم', req.contact_phone === null && req.accepted_donors.length === 0);

  // رفض ثم تغيير رأي وقبول
  r = await api(DONOR, `/api/requests/${reqId}/respond`, { action: 'decline' });
  check('رفض', r.status === 200);
  r = await api(DONOR, `/api/requests/${reqId}/respond`, { action: 'accept' });
  check('قبول بعد الرفض', r.status === 200);

  sDonor = (await api(DONOR, '/api/state')).data;
  req = sDonor.requests.find((x) => x.id === reqId);
  check('بعد القبول رقم أهل الحالة ظهر للمتبرع', req.contact_phone === '01007654321');
  sReq = (await api(REQUESTER, '/api/state')).data;
  req = sReq.requests.find((x) => x.id === reqId);
  check('بعد القبول المتبرع ورقمه ظهروا لصاحب الطلب',
    req.status === 'found' && req.accepted_donors.length === 1 && req.accepted_donors[0].phone === '01001234567');
  sThird = (await api(THIRD, '/api/state')).data;
  req = sThird.requests.find((x) => x.id === reqId);
  check('بعد القبول الطرف الثالث لسه مش شايف أرقام', req.contact_phone === null && req.accepted_donors.length === 0);

  // اعتذار بعد القبول يخفي الرقم تاني
  r = await api(DONOR, `/api/requests/${reqId}/respond`, { action: 'withdraw' });
  sReq = (await api(REQUESTER, '/api/state')).data;
  req = sReq.requests.find((x) => x.id === reqId);
  check('الاعتذار يخفي رقم المتبرع ويرجع الحالة للبحث', req.accepted_donors.length === 0 && req.status === 'searching');

  // قبول تاني ثم إكمال من صاحب الطلب
  await api(DONOR, `/api/requests/${reqId}/respond`, { action: 'accept' });
  r = await api(DONOR, `/api/requests/${reqId}/complete`, {});
  check('غير صاحب الطلب ميقدرش يكمل', r.status === 403);
  r = await api(REQUESTER, `/api/requests/${reqId}/complete`, {});
  check('إكمال الطلب', r.status === 200);

  // إلغاء طلب تاني
  r = await api(REQUESTER, '/api/requests', {
    blood_type: 'O-', hospital: 'مكان آخر تجريبي', bags: 1, contact_phone: '01007654321',
  });
  const req2 = r.data.id;
  r = await api(REQUESTER, `/api/requests/${req2}/cancel`, {});
  check('إلغاء طلب', r.status === 200);

  // فصيلة غير متوافقة ومتبرع لسه ماعدّاش 3 شهور
  await api(INCOMPAT, '/api/donor', { name: 'غير متوافق', blood_type: 'B+', area: 'المنصورة', phone: '01001111111', last_donation: null });
  await api(RECENT, '/api/donor', { name: 'لسه متبرع', blood_type: 'O-', area: 'المنصورة', phone: '01002222222', last_donation: new Date().toISOString().slice(0, 10) });
  r = await api(REQUESTER, '/api/requests', {
    blood_type: 'A+', hospital: 'مستشفى المنصورة الدولي', bags: 1, contact_phone: '01007654321',
  });
  const req3 = r.data.id;
  r = await api(INCOMPAT, `/api/requests/${req3}/respond`, { action: 'accept' });
  check('فصيلة غير متوافقة مرفوضة', r.status === 400);
  r = await api(RECENT, `/api/requests/${req3}/respond`, { action: 'accept' });
  check('متبرع قبل 3 شهور مرفوض', r.status === 400);

  // حذف ملف المتبرع
  r = await api(DONOR, '/api/donor/delete', {});
  sDonor = (await api(DONOR, '/api/state')).data;
  check('حذف ملف المتبرع', r.status === 200 && sDonor.my_donor === null);
} finally {
  server.kill();
  fs.rmSync(dataFile, { force: true });
  if (backup) fs.writeFileSync(dataFile, backup);
}
console.log(`\nالنتيجة: ${passed} نجح، ${failed} فشل`);
process.exit(failed ? 1 : 0);
