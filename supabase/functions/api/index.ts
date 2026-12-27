// متبرعين بالدم — API على Supabase Edge Functions
// بيشتغل جوه Supabase نفسه، فبيستخدم مفتاح الخدمة من بيئة Supabase تلقائيًا
// ومفيش أي مفتاح سري بيتنقل أو يتحط في أي مكان تاني.
// @ts-ignore npm specifier
import webpush from 'npm:web-push@3.6.7';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const BLOOD_TYPES = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];
const CAN_DONATE_TO: Record<string, string[]> = {
  'O-': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  'O+': ['O+', 'A+', 'B+', 'AB+'],
  'A-': ['A-', 'A+', 'AB-', 'AB+'],
  'A+': ['A+', 'AB+'],
  'B-': ['B-', 'B+', 'AB-', 'AB+'],
  'B+': ['B+', 'AB+'],
  'AB-': ['AB-', 'AB+'],
  'AB+': ['AB+'],
};
const HOSPITALS = [
  'مستشفى جامعة المنصورة', 'مستشفى الطوارئ بجامعة المنصورة', 'مستشفى الباطنة التخصصي',
  'مستشفى المنصورة العام الجديد', 'مستشفى المنصورة الدولي', 'مستشفى المنصورة التخصصي',
  'مستشفى الأطفال الجامعي', 'مركز الأورام جامعة المنصورة', 'مستشفى الحميات بالمنصورة',
  'مستشفى الصدر بالمنصورة', 'مستشفى السلام الدولي', 'مستشفى الدلتا', 'مستشفى الحكمة', 'مستشفى الخير',
];
const ELIGIBLE_DAYS = 90;

const ALLOWED_ORIGINS = ['https://blood-donors-ph40.onrender.com', 'http://localhost:3000', 'http://127.0.0.1:3000'];
let CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGINS[0],
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-device-token',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (code: number, obj: unknown) =>
  new Response(JSON.stringify(obj), { status: code, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });

async function sha256(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const isEligible = (d: any) =>
  !d.last_donation || Date.now() - new Date(d.last_donation + 'T00:00:00').getTime() >= ELIGIBLE_DAYS * 864e5;
const eligibleFrom = (d: any) => {
  if (!d.last_donation) return null;
  const t = new Date(d.last_donation + 'T00:00:00');
  t.setDate(t.getDate() + ELIGIBLE_DAYS);
  return t.toISOString().slice(0, 10);
};
const cleanPhone = (p: unknown) => String(p || '').replace(/[\s-]/g, '');
const validPhone = (p: string) => /^01[0125]\d{8}$/.test(p);
const nowISO = () => new Date().toISOString();

async function rest(method: string, table: string, query = '', body?: unknown) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}${query}`, {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Supabase ${method} ${table}: ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
async function all() {
  const [donors, requests, responses] = await Promise.all([
    rest('GET', 'donors', '?select=*'),
    rest('GET', 'requests', '?select=*&order=created_at.desc'),
    rest('GET', 'responses', '?select=*'),
  ]);
  return { donors, requests, responses };
}

function shapeState(data: any, ownerHash: string) {
  const myDonor = data.donors.find((d: any) => d.owner_token_hash === ownerHash) || null;
  const donorById = new Map(data.donors.map((d: any) => [d.id, d]));
  const requests = data.requests
    .filter((r: any) => r.status === 'searching' || r.status === 'found' || r.owner_token_hash === ownerHash)
    .slice()
    .sort((a: any, b: any) => +new Date(b.created_at) - +new Date(a.created_at))
    .map((r: any) => {
      const responses = data.responses.filter((x: any) => x.request_id === r.id);
      const accepted = responses.filter((x: any) => x.status === 'accepted');
      const mine = r.owner_token_hash === ownerHash;
      const myResponse = myDonor ? responses.find((x: any) => x.donor_id === myDonor.id) : null;
      const iAccepted = myResponse?.status === 'accepted';
      const matchingDonors = data.donors.filter(
        (d: any) => d.owner_token_hash !== r.owner_token_hash &&
          CAN_DONATE_TO[d.blood_type]?.includes(r.blood_type) && isEligible(d),
      ).length;
      const canDonate = myDonor ? CAN_DONATE_TO[myDonor.blood_type]?.includes(r.blood_type) : false;
      return {
        id: r.id, blood_type: r.blood_type, hospital: r.hospital, bags: r.bags,
        status: r.status, created_at: r.created_at,
        accepted_count: accepted.length, matching_donors: matchingDonors, mine,
        my_response: myResponse ? myResponse.status : null,
        fits_me: Boolean(myDonor && canDonate && !mine),
        eligible_me: myDonor ? isEligible(myDonor) : false,
        eligible_from: myDonor && canDonate && !isEligible(myDonor) ? eligibleFrom(myDonor) : null,
        contact_phone: iAccepted ? r.contact_phone : null,
        accepted_donors: mine
          ? accepted.map((x: any) => {
              const d: any = donorById.get(x.donor_id);
              return d ? { name: d.name, blood_type: d.blood_type, area: d.area, phone: d.phone } : null;
            }).filter(Boolean)
          : [],
      };
    });
  return {
    mode: 'supabase',
    stats: {
      donors: data.donors.length,
      open_requests: data.requests.filter((r: any) => r.status === 'searching' || r.status === 'found').length,
    },
    hospitals: HOSPITALS, blood_types: BLOOD_TYPES, can_donate_to: CAN_DONATE_TO,
    my_donor: myDonor
      ? { name: myDonor.name, blood_type: myDonor.blood_type, area: myDonor.area, phone: myDonor.phone,
          last_donation: myDonor.last_donation, eligible: isEligible(myDonor), eligible_from: eligibleFrom(myDonor) }
      : null,
    requests,
  };
}


// تحقق ضد الروبوتات من غير SMS: المتصفح يحل مسألة حسابية صغيرة (ثانية تقريبًا)
// قبل التسجيل أو نشر طلب، فالإزعاج الجماعي يبقى مكلف وبطيء.
async function powSecret() {
  const rows = await rest('GET', 'app_settings', '?key=eq.pow_secret&select=value');
  if (rows && rows[0]) return rows[0].value.secret;
  const secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await rest('POST', 'app_settings', '?on_conflict=key', { key: 'pow_secret', value: { secret } });
  return secret;
}
async function hmacHex(secret: string, msg: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const POW_DIFFICULTY = 18;
async function makeChallenge() {
  const challenge = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const expires = Date.now() + 5 * 60_000;
  const signature = await hmacHex(await powSecret(), challenge + '.' + expires);
  return { challenge, expires, difficulty: POW_DIFFICULTY, signature };
}
async function verifyPow(pow: any) {
  if (!pow || !pow.challenge || !pow.nonce || !pow.signature || !pow.expires) return false;
  if (Date.now() > Number(pow.expires)) return false;
  const expected = await hmacHex(await powSecret(), pow.challenge + '.' + pow.expires);
  if (expected !== pow.signature) return false;
  const hash = await sha256(pow.challenge + ':' + pow.nonce);
  const bits = parseInt(hash.slice(0, 8), 16);
  return bits < 2 ** (32 - POW_DIFFICULTY);
}

async function vapidKeys() {
  const rows = await rest('GET', 'app_settings', '?key=eq.vapid&select=value');
  if (rows && rows[0]) return rows[0].value;
  const keys = webpush.generateVAPIDKeys();
  await rest('POST', 'app_settings', '?on_conflict=key', { key: 'vapid', value: keys });
  return keys;
}
async function notifyMatchingDonors(request: any, data: any) {
  try {
    const keys = await vapidKeys();
    webpush.setVapidDetails('mailto:blood-donors@example.com', keys.publicKey, keys.privateKey);
    const eligibleHashes = new Set(data.donors
      .filter((d: any) => d.owner_token_hash !== request.owner_token_hash &&
        CAN_DONATE_TO[d.blood_type]?.includes(request.blood_type) && isEligible(d))
      .map((d: any) => d.owner_token_hash));
    if (!eligibleHashes.size) return;
    const subs = await rest('GET', 'push_subscriptions', '?select=*');
    const payload = JSON.stringify({
      title: 'محتاجين دم فصيلة ' + request.blood_type,
      body: request.hospital + ' — محتاجين ' + request.bags + ' كيس. التبرع مجاني تمامًا.',
    });
    await Promise.allSettled(subs
      .filter((x: any) => eligibleHashes.has(x.owner_token_hash))
      .map((x: any) => webpush.sendNotification(x.subscription, payload)));
  } catch (e) { console.error('push failed', e); }
}

// حد بسيط ضد الإزعاج: عدد الطلبات من نفس العنوان في الدقيقة
const hits = new Map<string, number[]>();
function rateLimited(req: Request) {
  const ip = (req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 120;
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') || '';
  CORS = { ...CORS, 'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] };
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (rateLimited(req)) return json(429, { error: 'طلبات كتير بسرعة، استنى دقيقة وجرب تاني' });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*\/api/, '') || '/';
  const token = req.headers.get('x-device-token') || '';
  const ownerHash = token ? await sha256(token) : '';
  try {
    if (path === '/state' && req.method === 'GET') return json(200, shapeState(await all(), ownerHash));
    if (path === '/challenge' && req.method === 'GET') return json(200, await makeChallenge());
    if (path === '/push-key' && req.method === 'GET') {
      const keys = await vapidKeys();
      return json(200, { public_key: keys.publicKey });
    }
    // نسخة احتياطية يومية مشفرة من برنامج محل الملابس (الكاشير) عند المطوّر.
    // الحمولة مشفرة عند المحل بكلمة سره، فالسيرفر بيخزنها زي ما هي ومبيفكهاش.
    if (path === '/shop-backup' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      if (!(await verifyPow(body.pow))) return json(400, { error: 'التحقق فشل، جرب تاني' });
      const shopId = String(body.shop_id || '').trim();
      const shopName = String(body.shop_name || '').trim().slice(0, 120);
      const day = String(body.day || '').trim();
      const payload = String(body.payload || '');
      if (!/^[A-Za-z0-9-]{8,64}$/.test(shopId)) return json(400, { error: 'معرف المحل مش صحيح' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json(400, { error: 'التاريخ مش صحيح' });
      if (!payload || !/^[A-Za-z0-9+/=\s]+$/.test(payload)) return json(400, { error: 'النسخة مش مقروءة' });
      // حد أقصى 25MB بعد فك base64
      if (Math.floor(payload.length * 3 / 4) > 25 * 1024 * 1024)
        return json(413, { error: 'النسخة أكبر من 25 ميجا' });
      await rest('POST', 'shop_backups', '?on_conflict=shop_id,day', {
        shop_id: shopId, shop_name: shopName, day, payload,
      });
      // نحتفظ بآخر 7 نسخ لكل محل ونمسح الأقدم
      const rows = await rest('GET', 'shop_backups',
        `?shop_id=eq.${encodeURIComponent(shopId)}&select=id&order=created_at.desc`);
      const old = (rows || []).slice(7).map((r: any) => r.id);
      if (old.length) await rest('DELETE', 'shop_backups', `?id=in.(${old.join(',')})`);
      return json(200, { ok: true, kept: Math.min((rows || []).length, 7) });
    }
    if (!token || token.length < 16) return json(400, { error: 'هوية الجهاز ناقصة' });
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const data = await all();

    if (path === '/donor' && req.method === 'POST') {
      if (!(await verifyPow(body.pow))) return json(400, { error: 'التحقق فشل، حدّث الصفحة وجرب تاني' });
      const name = String(body.name || '').trim();
      const area = String(body.area || '').trim();
      const phone = cleanPhone(body.phone);
      if (name.length < 2 || name.length > 80) return json(400, { error: 'اكتب اسمك' });
      if (!BLOOD_TYPES.includes(body.blood_type)) return json(400, { error: 'اختار فصيلة الدم' });
      if (area.length < 2 || area.length > 120) return json(400, { error: 'اكتب المدينة أو الحي' });
      if (!validPhone(phone)) return json(400, { error: 'رقم الموبايل مش صحيح' });
      const last = body.last_donation || null;
      if (last && (!/^\d{4}-\d{2}-\d{2}$/.test(last) || new Date(last) > new Date()))
        return json(400, { error: 'تاريخ آخر تبرع مش صحيح' });
      const samePhone = data.donors.filter((d: any) => d.phone === phone && d.owner_token_hash !== ownerHash).length;
      if (samePhone >= 2) return json(400, { error: 'الرقم ده مسجل قبل كده' });
      await rest('POST', 'donors', '?on_conflict=owner_token_hash', {
        owner_token_hash: ownerHash, name, blood_type: body.blood_type, area, phone,
        last_donation: last, updated_at: nowISO(),
      });
      return json(200, { ok: true });
    }
    if (path === '/push-subscribe' && req.method === 'POST') {
      if (!data.donors.some((d: any) => d.owner_token_hash === ownerHash))
        return json(400, { error: 'سجّل كمتبرع الأول' });
      const sub = body.subscription;
      if (!sub || !sub.endpoint) return json(400, { error: 'اشتراك مش صحيح' });
      await rest('POST', 'push_subscriptions', '?on_conflict=endpoint', {
        owner_token_hash: ownerHash, endpoint: sub.endpoint, subscription: sub,
      });
      return json(200, { ok: true });
    }
    if (path === '/donor/delete' && req.method === 'POST') {
      await rest('DELETE', 'donors', `?owner_token_hash=eq.${ownerHash}`);
      return json(200, { ok: true });
    }
    if (path === '/requests' && req.method === 'POST') {
      if (!(await verifyPow(body.pow))) return json(400, { error: 'التحقق فشل، حدّث الصفحة وجرب تاني' });
      const hospital = String(body.hospital || '').trim();
      const phone = cleanPhone(body.contact_phone);
      const bags = Number(body.bags);
      if (!BLOOD_TYPES.includes(body.blood_type)) return json(400, { error: 'اختار فصيلة الدم' });
      if (hospital.length < 2 || hospital.length > 160) return json(400, { error: 'اختار المستشفى أو اكتب المكان' });
      if (!Number.isInteger(bags) || bags < 1 || bags > 20) return json(400, { error: 'عدد الأكياس من 1 لـ 20' });
      if (!validPhone(phone)) return json(400, { error: 'رقم التواصل مش صحيح' });
      const openMine = data.requests.filter(
        (r: any) => r.owner_token_hash === ownerHash && (r.status === 'searching' || r.status === 'found'),
      ).length;
      if (openMine >= 3) return json(400, { error: 'عندك 3 طلبات مفتوحة، كمّل أو الغي واحد الأول' });
      const openSamePhone = data.requests.filter(
        (r: any) => r.contact_phone === phone && (r.status === 'searching' || r.status === 'found'),
      ).length;
      if (openSamePhone >= 3) return json(400, { error: 'الرقم ده عنده طلبات مفتوحة كتير' });
      const rows = await rest('POST', 'requests', '', {
        owner_token_hash: ownerHash, blood_type: body.blood_type, hospital, bags,
        contact_phone: phone, status: 'searching',
      });
      await notifyMatchingDonors(rows[0], data);
      return json(200, { ok: true, id: rows[0].id });
    }
    const m = path.match(/^\/requests\/([\w-]+)\/(respond|complete|cancel)$/);
    if (m && req.method === 'POST') {
      const [, id, action] = m;
      const request = data.requests.find((r: any) => r.id === id);
      if (!request) return json(404, { error: 'الطلب مش موجود' });
      if (action === 'complete' || action === 'cancel') {
        if (request.owner_token_hash !== ownerHash) return json(403, { error: 'ده مش طلبك' });
        if (request.status === 'completed' || request.status === 'cancelled')
          return json(400, { error: 'الطلب مقفول أصلًا' });
        await rest('PATCH', 'requests', `?id=eq.${id}`, {
          status: action === 'complete' ? 'completed' : 'cancelled', updated_at: nowISO(),
        });
        return json(200, { ok: true });
      }
      const donor = data.donors.find((d: any) => d.owner_token_hash === ownerHash);
      if (!donor) return json(400, { error: 'سجّل كمتبرع الأول' });
      if (request.owner_token_hash === ownerHash) return json(400, { error: 'ده طلبك انت' });
      if (request.status !== 'searching' && request.status !== 'found') return json(400, { error: 'الطلب مقفول' });
      const act = body.action;
      if (!['accept', 'decline', 'withdraw'].includes(act)) return json(400, { error: 'إجراء مش معروف' });
      if (act === 'accept') {
        if (!CAN_DONATE_TO[donor.blood_type]?.includes(request.blood_type))
          return json(400, { error: 'فصيلتك مش مناسبة للطلب ده' });
        if (!isEligible(donor))
          return json(400, { error: `لسه ماعدّاش 3 شهور على آخر تبرع، تقدر تتبرع من ${eligibleFrom(donor)}` });
      }
      await rest('POST', 'responses', '?on_conflict=request_id,donor_id', {
        request_id: id, donor_id: donor.id,
        status: act === 'accept' ? 'accepted' : act === 'decline' ? 'declined' : 'withdrawn',
        updated_at: nowISO(),
      });
      const fresh = await all();
      const accepted = fresh.responses.filter((x: any) => x.request_id === id && x.status === 'accepted').length;
      await rest('PATCH', 'requests', `?id=eq.${id}`, {
        status: accepted > 0 ? 'found' : 'searching', updated_at: nowISO(),
      });
      return json(200, { ok: true });
    }
    return json(404, { error: 'مش موجود' });
  } catch (e) {
    console.error(e);
    return json(500, { error: 'حصلت مشكلة، جرّب تاني' });
  }
});

// نشر تلقائي من GitHub
