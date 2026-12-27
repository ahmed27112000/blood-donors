// متبرعين بالدم — واجهة عربية RTL
const APP_VERSION = '1.3.1';
window.APP_VERSION = APP_VERSION;
{
  const el = document.getElementById('app-version');
  if (el) el.textContent = APP_VERSION;
}

function deviceToken() {
  try {
    let t = localStorage.getItem('blood_device_token');
    if (!t) {
      t = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)) +
          Math.random().toString(36).slice(2);
      localStorage.setItem('blood_device_token', t);
    }
    return t;
  } catch {
    // متصفح بيمنع التخزين: هوية مؤقتة لحد ما الصفحة تتقفل
    if (!window.__tmpToken) window.__tmpToken = Math.random().toString(36).slice(2) + Date.now().toString(36);
    return window.__tmpToken;
  }
}

let state = null;
let filter = 'all';
let donorBlood = null;
let needBlood = null;
let bags = 1;
let knownAccepted = new Map(); // requestId -> accepted_count (لتنبيه القبول الجديد)

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const waPhone = (p) => '20' + String(p).replace(/\D/g, '').replace(/^0/, '');
const waLink = (phone, text) => `https://api.whatsapp.com/send?phone=${waPhone(phone)}&text=${encodeURIComponent(text)}`;
const waShare = (text) => `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;

// مناطق المنصورة — اختيار جاهز أسهل من الكتابة
const AREAS = ['جديلة','توريل','حي الجامعة','المشاية','شارع الجيش','شارع بورسعيد','الجلاء','قناة السويس','سامية الجمل','أحمد ماهر','الترعة','الحوار','الدراسات','السكه الجديدة','المختلط','الحسينية','كفر البدماص','عزبة الشال','قولنجيل','ميت حدر','سندوب','المنصورة الجديدة','طلخا','نبروه','أجا','السنبلاوين','ميت غمر','دكرنس','منية النصر','شربين','بلقاس','المنزلة','المطرية','جمصة'];

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  setTimeout(() => t.classList.add('hidden'), 4200);
}

// في الإنتاج الـ API شغال على Supabase Edge Functions (المفتاح العام بس، مش سري)
// وفي الاختبار المحلي بيشتغل على نفس السيرفر.
const API_BASE = ['localhost', '127.0.0.1'].includes(location.hostname)
  ? ''
  : 'https://plnaesigeehiwzzutwjm.supabase.co/functions/v1';
const PUBLISHABLE_KEY = 'sb_publishable_5K4cs1S2XNhDGLj3ELS3Hw_1fM8Pum_';

async function api(path, body) {
  const res = await fetch(API_BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-device-token': deviceToken(),
      ...(API_BASE ? { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، جرّب تاني');
  return data;
}

// حل تحدي التحقق ضد الروبوتات قبل التسجيل/نشر طلب
async function solvePow() {
  if (!API_BASE) return null;
  const res = await fetch(API_BASE + '/api/challenge', {
    headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` },
  });
  if (!res.ok) throw new Error('التحقق مش متاح دلوقتي، جرب تاني');
  const { challenge, expires, difficulty, signature } = await res.json();
  const target = 2 ** (32 - difficulty);
  const enc = new TextEncoder();
  for (let nonce = 0; ; nonce++) {
    const buf = await crypto.subtle.digest('SHA-256', enc.encode(challenge + ':' + nonce));
    const view = new DataView(buf);
    if (view.getUint32(0) < target) return { challenge, expires, signature, nonce: String(nonce) };
    if (nonce % 2000 === 1999) await new Promise((r) => setTimeout(r, 0));
  }
}

async function loadState(announce = false) {
  const prev = knownAccepted;
  state = await api('/api/state');
  // تنبيه لو متبرع جديد قبل طلب من طلباتي
  for (const r of state.requests) {
    if (r.mine && prev.has(r.id) && r.accepted_count > prev.get(r.id)) {
      toast('🎉 متبرع قبل طلبك! رقمه ظهر في كارت الطلب');
    }
    knownAccepted.set(r.id, r.accepted_count);
  }
  render();
  if (announce) toast('اتحدّثت البيانات');
}

// ---------- التنقل بين الصفحات ----------
function go(page) {
  document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
  $('#page-' + page).classList.remove('hidden');
  document.querySelectorAll('.bottom-nav button').forEach((b) =>
    b.classList.toggle('active', b.dataset.go === page));
  window.scrollTo({ top: 0 });
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// ---------- كروت الطلبات ----------
const STATUS_AR = { searching: 'جاري البحث', found: 'تم العثور على متبرع', completed: 'اكتمل', cancelled: 'اتلغى' };

function requestText(r) {
  return `محتاجين دم فصيلة ${r.blood_type}\nالمستشفى: ${r.hospital}\nعدد الأكياس: ${r.bags}\nالتبرع مجاني تمامًا، جزاكم الله خيرًا.`;
}

function requestCard(r) {
  const open = r.status === 'searching' || r.status === 'found';
  const pct = Math.min(100, Math.round((r.accepted_count / r.bags) * 100));
  let actions = '';
  if (open && !r.mine && state.my_donor && r.fits_me && r.eligible_me && r.my_response !== 'accepted') {
    actions += `<button class="btn btn-green" data-act="accept" data-id="${r.id}">أقدر أتبرع</button>`;
    if (r.my_response !== 'declined')
      actions += `<button class="btn btn-ghost" data-act="decline" data-id="${r.id}">مش هقدر</button>`;
  }
  if (open && r.my_response === 'accepted') {
    actions += `<button class="btn btn-ghost" data-act="withdraw" data-id="${r.id}">اعتذر عن التبرع</button>`;
  }
  if (open && r.mine) {
    actions += `<button class="btn btn-green" data-act="complete" data-id="${r.id}">اكتمل العدد</button>`;
    actions += `<button class="btn btn-danger-ghost" data-act="cancel" data-id="${r.id}">إلغاء الطلب</button>`;
  }
  actions += `<a class="btn btn-wa" target="_blank" rel="noopener" href="${waShare(requestText(r))}">شارك الطلب على واتساب</a>`;
  actions += `<button class="btn btn-ghost" data-act="copy" data-id="${r.id}">انسخ نص الطلب</button>`;

  let extra = '';
  if (r.my_response === 'accepted' && r.contact_phone) {
    extra += `<div class="accepted-box"><strong>شكرًا إنك قبلت تتبرع ❤️</strong>
      <p>ده رقم أهل الحالة، كلمهم واتفقوا على الميعاد. هتروح: ${esc(r.hospital)}</p>
      <div class="actions">
        <a class="btn btn-wa" target="_blank" rel="noopener" href="${waLink(r.contact_phone, `السلام عليكم، أنا متبرع فصيلة ${state.my_donor?.blood_type || ''} وقبلت طلب الدم (${r.blood_type}) في ${r.hospital}. نتفق على الميعاد؟`)}">كلمهم واتساب</a>
        <a class="btn btn-call" href="tel:${esc(r.contact_phone)}">${esc(r.contact_phone)}</a>
      </div></div>`;
  }
  if (r.mine && r.accepted_donors.length) {
    extra += `<div class="accepted-box"><strong>متبرعين قبلوا طلبك (${r.accepted_donors.length}):</strong>` +
      r.accepted_donors.map((d) => `
        <p>${esc(d.name)} — فصيلة ${esc(d.blood_type)} — ${esc(d.area)}</p>
        <div class="actions">
          <a class="btn btn-wa" target="_blank" rel="noopener" href="${waLink(d.phone, `السلام عليكم ${d.name}، شكرًا إنك قبلت تتبرع بالدم (${r.blood_type}) في ${r.hospital}. نتفق على الميعاد؟`)}">كلمه واتساب</a>
          <a class="btn btn-call" href="tel:${esc(d.phone)}">${esc(d.phone)}</a>
        </div>`).join('') + `</div>`;
  }
  if (open && !r.mine && state.my_donor && r.fits_me && !r.eligible_me && r.eligible_from) {
    extra += `<p class="hint">فصيلتك تناسب الطلب، بس لسه ماعدّاش 3 شهور على آخر تبرع. تقدر تتبرع من ${esc(r.eligible_from)}.</p>`;
  }
  if (open && !r.mine && !state.my_donor) {
    extra += `<p class="hint">سجّل كمتبرع من صفحة «ملفي» عشان تقدر تقبل الطلب.</p>`;
  }

  return `<article class="card">
    <div class="row">
      <span class="blood-badge">${esc(r.blood_type)}</span>
      <span class="status ${r.status}">${STATUS_AR[r.status]}</span>
    </div>
    <p class="hospital">المستشفى — المتبرع يروح هنا: ${esc(r.hospital)}</p>
    <p class="meta">محتاجين ${r.bags} ${r.bags === 1 ? 'كيس' : 'أكياس'} · قبل ${r.accepted_count} · متبرعين مناسبين جاهزين: ${r.matching_donors}</p>
    <div class="progress"><i style="width:${pct}%"></i></div>
    ${extra}
    <div class="actions">${actions}</div>
  </article>`;
}

function renderRequests(el, list) {
  el.innerHTML = list.length
    ? list.map(requestCard).join('')
    : '<div class="empty">مفيش طلبات هنا دلوقتي. ربنا يشفي كل مريض.</div>';
}

function bloodGrid(el, selected, onPick) {
  el.innerHTML = state.blood_types.map((t) =>
    `<button type="button" data-t="${t}" class="${t === selected ? 'selected' : ''}">${t}</button>`).join('');
  el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => onPick(b.dataset.t)));
}

function render() {
  if (!state) return;
  $('#stat-donors').textContent = state.stats.donors;
  $('#stat-open').textContent = state.stats.open_requests;
  const badge = $('#open-badge');
  const unresponded = state.requests.filter((r) =>
    (r.status === 'searching' || r.status === 'found') && !r.mine && !r.my_response).length;
  badge.textContent = unresponded;
  badge.classList.toggle('hidden', unresponded === 0);

  const open = state.requests.filter((r) => r.status === 'searching' || r.status === 'found');
  // اللي رديت عليه (قبلت/رفضت) يتشال من قائمة الطلبات خلاص
  const notResponded = (r) => r.mine || !r.my_response;
  renderRequests($('#home-requests'), open.filter(notResponded).slice(0, 5));

  let list = state.requests.filter(notResponded);
  if (filter === 'matching') list = list.filter((r) => r.fits_me && (r.status === 'searching' || r.status === 'found'));
  if (filter === 'mine') list = list.filter((r) => r.mine);
  renderRequests($('#requests-list'), list);

  // ملفي
  const d = state.my_donor;
  $('#donor-status').innerHTML = d
    ? `<div class="accepted-box"><strong>انت مسجل كمتبرع ${esc(d.blood_type)}</strong>
       <p>${d.eligible ? 'جاهز تتبرع دلوقتي ❤️' : `تقدر تتبرع تاني من ${esc(d.eligible_from)}`}</p>
       <button class="btn btn-green" id="donated-today">اتبرعت النهارده، حدّث تاريخي</button></div>`
    : '';
  const acceptedMine = state.requests.filter((r) => r.my_response === 'accepted' && (r.status === 'searching' || r.status === 'found'));
  $('#my-accepted').innerHTML = acceptedMine.length
    ? '<h3>طلبات قبلتها — كلم أهل الحالة</h3>' + acceptedMine.map(requestCard).join('')
    : '';
  $('#donor-submit').textContent = d ? 'احفظ تعديلاتي' : 'سجّل كمتبرع';
  $('#donor-delete').classList.toggle('hidden', !d);
  if (d && !render._filled) {
    const f = $('#donor-form');
    f.name.value = d.name; f.phone.value = d.phone;
    if (AREAS.includes(d.area)) f.area_select.value = d.area;
    else { f.area_select.value = '__other'; f.area_other.value = d.area; $('#area-other-wrap').classList.remove('hidden'); }
    f.last_donation.value = d.last_donation || '';
    f.pledge.checked = true;
    donorBlood = d.blood_type;
    render._filled = true;
  }
  bloodGrid($('#donor-blood'), donorBlood, (t) => { donorBlood = t; render(); });
  $('#donor-compat').textContent = donorBlood
    ? `فصيلة ${donorBlood} تقدر تتبرع لـ: ${state.can_donate_to[donorBlood].join('، ')}` : '';

  bloodGrid($('#need-blood'), needBlood, (t) => { needBlood = t; render(); });
  if (needBlood) {
    const donors = state.blood_types.filter((t) => state.can_donate_to[t].includes(needBlood));
    $('#need-compat').textContent = `فصيلة ${needBlood} تستقبل من: ${donors.join('، ')}`;
  } else $('#need-compat').textContent = '';

  const areaSel = $('#area-select');
  if (!areaSel.options.length) {
    areaSel.innerHTML = AREAS.map((a) => `<option>${esc(a)}</option>`).join('') + '<option value="__other">منطقة تانية…</option>';
  }
  const sel = $('#hospital-select');
  if (!sel.options.length) {
    sel.innerHTML = state.hospitals.map((h) => `<option>${esc(h)}</option>`).join('') +
      '<option value="__other">مكان آخر…</option>';
  }
}

// ---------- إجراءات الطلبات ----------
document.addEventListener('click', async (e) => {
  if (e.target.id === 'donated-today') {
    if (!confirm('اتبرعت النهارده فعلًا؟ هنحدّث تاريخ آخر تبرع لالنهارده.')) return;
    try {
      const d = state.my_donor;
      await api('/api/donor', {
        pow: await solvePow(), name: d.name, blood_type: d.blood_type, area: d.area,
        phone: d.phone, last_donation: new Date().toISOString().slice(0, 10),
      });
      render._filled = false;
      toast('ربنا يجازيك خير ❤️ تاريخك اتحدّث، تقدر تتبرع تاني بعد 3 شهور');
      await loadState();
    } catch (err) { toast(err.message); }
    return;
  }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const { act, id } = btn.dataset;
  const r = state.requests.find((x) => x.id === id);
  try {
    if (act === 'copy') {
      await navigator.clipboard.writeText(requestText(r));
      toast('اتنسخ نص الطلب، الصقه في أي حتة');
      return;
    }
    if (act === 'accept' && !confirm('متأكد إنك تقدر تروح تتبرع؟ رقمك هيظهر لأهل الحالة.')) return;
    if (act === 'withdraw' && !confirm('هتعتذر عن التبرع؟ رقمك هيختفي من عند أهل الحالة.')) return;
    if (act === 'complete' && !confirm('اكتمل عدد المتبرعين والطلب يتقفل؟')) return;
    if (act === 'cancel' && !confirm('تلغي الطلب خالص؟')) return;
    if (['accept', 'decline', 'withdraw'].includes(act))
      await api(`/api/requests/${id}/respond`, { action: act });
    else
      await api(`/api/requests/${id}/${act}`, {});
    toast(act === 'accept' ? 'ربنا يجازيك خير ❤️ رقم أهل الحالة في صفحة ملفي' : 'تم، الطلب اتشال من قائمتك');
    await loadState();
  } catch (err) { toast(err.message); }
});

document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
  filter = c.dataset.filter;
  document.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
  render();
}));
$('#refresh-btn').addEventListener('click', () => loadState(true).catch((e) => toast(e.message)));

// ---------- نموذج المتبرع ----------
$('#donor-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $('#donor-error');
  err.textContent = '';
  if (!donorBlood) { err.textContent = 'اختار فصيلة الدم'; return; }
  if (!f.pledge.checked) { err.textContent = 'لازم توافق على تعهد التبرع المجاني'; return; }
  try {
    await api('/api/donor', {
      pow: await solvePow(),
      name: f.name.value, blood_type: donorBlood, area: f.area_select.value === '__other' ? f.area_other.value : f.area_select.value,
      phone: f.phone.value, last_donation: f.last_donation.value || null,
    });
    render._filled = false;
    toast('اتسجلت كمتبرع ❤️ ربنا يجازيك خير');
    await loadState();
    go('requests');
  } catch (ex) { err.textContent = ex.message; }
});
$('#donor-delete').addEventListener('click', async () => {
  if (!confirm('تحذف ملفك كمتبرع خالص؟')) return;
  try {
    await api('/api/donor/delete', {});
    render._filled = false; donorBlood = null;
    $('#donor-form').reset();
    toast('اتحذف ملفك');
    await loadState();
  } catch (ex) { toast(ex.message); }
});

// ---------- نموذج محتاج دم ----------
$('#hospital-select').addEventListener('change', (e) => {
  $('#hospital-other-wrap').classList.toggle('hidden', e.target.value !== '__other');
});
$('#bags-minus').addEventListener('click', () => { bags = Math.max(1, bags - 1); $('#bags-out').textContent = bags; });
$('#bags-plus').addEventListener('click', () => { bags = Math.min(20, bags + 1); $('#bags-out').textContent = bags; });
$('#need-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $('#need-error');
  err.textContent = '';
  if (!needBlood) { err.textContent = 'اختار فصيلة الدم المطلوبة'; return; }
  const hospital = f.hospital.value === '__other' ? f.hospital_other.value : f.hospital.value;
  try {
    await api('/api/requests', {
      pow: await solvePow(),
      blood_type: needBlood, hospital, bags, contact_phone: f.contact_phone.value,
    });
    toast('اتنشر الطلب، ربنا يشفي مريضكم');
    await loadState();
    filter = 'mine';
    document.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x.dataset.filter === 'mine'));
    render();
    go('requests');
  } catch (ex) { err.textContent = ex.message; }
});

// تحديث تلقائي كل 10 ثواني ولما ترجع للصفحة
loadState().catch((e) => toast(e.message));
setInterval(() => loadState().catch(() => {}), 10000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadState().catch(() => {});
});
window.addEventListener('focus', () => loadState().catch(() => {}));

// ---------- PWA: تحديث تلقائي بنافذة «في تحديث جديد» ----------
function showUpdateModal(registration) {
  if (document.getElementById('update-modal')) return;
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.id = 'update-modal';
  wrap.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="update-title">
      <div class="modal-icon" aria-hidden="true">🩸</div>
      <h2 id="update-title">في تحديث جديد</h2>
      <p>نزلت نسخة أحدث من «متبرعين بالدم». دوس تحديث عشان تفتح على النسخة الجديدة على طول.</p>
      <div class="actions">
        <button class="btn btn-green big full" id="update-now">تحديث دلوقتي</button>
        <button class="btn btn-ghost full" id="update-later">بعدين</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('#update-later').addEventListener('click', () => wrap.remove());
  wrap.querySelector('#update-now').addEventListener('click', () => {
    const waiting = registration.waiting;
    if (waiting) {
      // أول ما النسخة الجديدة تسيطر على الصفحة، نعمل إعادة تحميل مرة واحدة
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      });
      waiting.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const registration = await navigator.serviceWorker.register('/sw.js');
      const checkForUpdate = () => registration.update().catch(() => {});
      // فحص دوري كل دقيقة، وعند فتح/رجوع الصفحة
      setInterval(checkForUpdate, 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
      window.addEventListener('focus', checkForUpdate);
      window.addEventListener('online', checkForUpdate);

      // لو في نسخة مستنية من قبل ما الصفحة تفتح
      if (registration.waiting && navigator.serviceWorker.controller) showUpdateModal(registration);

      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          // النسخة الجديدة جاهزة وفي نسخة قديمة شغالة = ده تحديث
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateModal(registration);
          }
        });
      });
    } catch (e) {
      console.warn('Service worker registration failed', e);
    }
  });
}


// ---------- تثبيت التطبيق ----------
let installPrompt = null;
if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
  $('#install-btn').classList.add('hidden');
}
window.addEventListener('appinstalled', () => $('#install-btn').classList.add('hidden'));
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
$('#install-btn').addEventListener('click', async () => {
  if (installPrompt) {
    installPrompt.prompt();
    const choice = await installPrompt.userChoice.catch(() => null);
    if (choice && choice.outcome === 'accepted') toast('اتثبت التطبيق ❤️');
    installPrompt = null;
  } else if (window.matchMedia('(display-mode: standalone)').matches) {
    toast('التطبيق متثبت عندك أصلًا ❤️');
  } else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
    alert('عشان تثبت التطبيق على الآيفون:\n\n١- دوس زر المشاركة تحت في سفاري (المربع اللي طالع منه سهم)\n٢- انزل واختار «إضافة إلى الشاشة الرئيسية»\n٣- دوس «إضافة»\n\nهيظهر التطبيق على شاشتك زي أي تطبيق.');
  } else {
    toast('من قائمة المتصفح (⋮) اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»');
  }
});
$('#area-select').addEventListener('change', (e) => {
  $('#area-other-wrap').classList.toggle('hidden', e.target.value !== '__other');
});

// ---------- الإشعارات (اختيارية) ----------
const notifyOn = () => localStorage.getItem('blood_notify') === '1';
function renderNotifyBtn() {
  $('#notify-btn').textContent = notifyOn() ? 'الإشعارات شغالة ✅ دوس عشان تقفلها' : 'فعّل الإشعارات';
}
$('#notify-btn').addEventListener('click', async () => {
  if (notifyOn()) {
    localStorage.setItem('blood_notify', '0');
    renderNotifyBtn();
    toast('قفلنا الإشعارات، مش هنزعجك');
    return;
  }
  if (!('Notification' in window)) { toast('المتصفح ده مش بيدعم الإشعارات'); return; }
  const perm = await Notification.requestPermission().catch(() => 'denied');
  if (perm !== 'granted') { toast('لازم توافق على الإشعارات من المتصفح'); return; }
  localStorage.setItem('blood_notify', '1');
  renderNotifyBtn();
  toast('الإشعارات اتفعلت ❤️ هيجيلك طلب يناسب فصيلتك');
  subscribePush().catch(() => {});
});
renderNotifyBtn();

// اشتراك Push حقيقي (الإشعار يوصل والتطبيق مقفول)
async function subscribePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !API_BASE) return;
  const reg = await navigator.serviceWorker.ready;
  const keyRes = await fetch(API_BASE + '/api/push-key', {
    headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` },
  });
  if (!keyRes.ok) return;
  const { public_key } = await keyRes.json();
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: Uint8Array.from(atob(public_key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
  });
  await api('/api/push-subscribe', { subscription: sub.toJSON() });
}
if (notifyOn()) subscribePush().catch(() => {});

// إشعار محلي لما يظهر طلب جديد يناسب فصيلتي والتطبيق مفتوح
let seenMatching = null;
setInterval(() => {
  if (!state || !notifyOn() || Notification.permission !== 'granted') return;
  const matching = state.requests.filter((r) =>
    (r.status === 'searching' || r.status === 'found') && r.fits_me && r.eligible_me && !r.my_response);
  if (seenMatching) {
    for (const r of matching) {
      if (!seenMatching.has(r.id)) {
        new Notification('محتاجين دم فصيلة ' + r.blood_type, {
          body: r.hospital + ' — محتاجين ' + r.bags + ' كيس. التبرع مجاني.',
          icon: '/icon.svg',
        });
      }
    }
  }
  seenMatching = new Set(matching.map((r) => r.id));
}, 5000);
