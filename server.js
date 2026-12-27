// متبرعين بالدم — سيرفر مستقل (Node بدون أي مكتبات خارجية)
// قاعدة البيانات: Supabase لو متغيرات البيئة موجودة،
// وبدونها وضع محلي للاختبار فقط (البيانات في ملف data.local.json، لا يُستخدم للإنتاج).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);

export const BLOOD_TYPES = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];
// فصيلة المتبرع -> الفصائل اللي يقدر يتبرع لها (توافق علمي لكرات الدم الحمراء)
export const CAN_DONATE_TO = {
  'O-': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  'O+': ['O+', 'A+', 'B+', 'AB+'],
  'A-': ['A-', 'A+', 'AB-', 'AB+'],
  'A+': ['A+', 'AB+'],
  'B-': ['B-', 'B+', 'AB-', 'AB+'],
  'B+': ['B+', 'AB+'],
  'AB-': ['AB-', 'AB+'],
  'AB+': ['AB+'],
};
export const HOSPITALS = [
  'مستشفى جامعة المنصورة',
  'مستشفى الطوارئ بجامعة المنصورة',
  'مستشفى الباطنة التخصصي',
  'مستشفى المنصورة العام الجديد',
  'مستشفى المنصورة الدولي',
  'مستشفى المنصورة التخصصي',
  'مستشفى الأطفال الجامعي',
  'مركز الأورام جامعة المنصورة',
  'مستشفى الحميات بالمنصورة',
  'مستشفى الصدر بالمنصورة',
  'مستشفى السلام الدولي',
  'مستشفى الدلتا',
  'مستشفى الحكمة',
  'مستشفى الخير',
];
const ELIGIBLE_DAYS = 90; // 3 شهور بين كل تبرع والتاني

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const nowISO = () => new Date().toISOString();
const isEligible = (donor) => {
  if (!donor.last_donation) return true;
  const diff = Date.now() - new Date(donor.last_donation + 'T00:00:00').getTime();
  return diff >= ELIGIBLE_DAYS * 24 * 60 * 60 * 1000;
};
const eligibleFrom = (donor) => {
  if (!donor.last_donation) return null;
  const d = new Date(donor.last_donation + 'T00:00:00');
  d.setDate(d.getDate() + ELIGIBLE_DAYS);
  return d.toISOString().slice(0, 10);
};
const validPhone = (p) => /^01[0125]\d{8}$/.test(String(p || '').replace(/[\s-]/g, ''));
const cleanPhone = (p) => String(p || '').replace(/[\s-]/g, '');

// ---------- طبقة التخزين ----------
class LocalStore {
  constructor() {
    this.file = path.join(__dirname, 'data.local.json');
    this.data = { donors: [], requests: [], responses: [] };
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
  }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); }
  async all() { return structuredClone(this.data); }
  async upsertDonor(d) {
    const i = this.data.donors.findIndex((x) => x.owner_token_hash === d.owner_token_hash);
    if (i >= 0) this.data.donors[i] = { ...this.data.donors[i], ...d, updated_at: nowISO() };
    else this.data.donors.push({ id: crypto.randomUUID(), created_at: nowISO(), updated_at: nowISO(), ...d });
    this.save();
    return this.data.donors.find((x) => x.owner_token_hash === d.owner_token_hash);
  }
  async deleteDonor(ownerHash) {
    const donor = this.data.donors.find((x) => x.owner_token_hash === ownerHash);
    if (donor) this.data.responses = this.data.responses.filter((r) => r.donor_id !== donor.id);
    this.data.donors = this.data.donors.filter((x) => x.owner_token_hash !== ownerHash);
    this.save();
  }
  async createRequest(r) {
    const row = { id: crypto.randomUUID(), created_at: nowISO(), updated_at: nowISO(), ...r };
    this.data.requests.push(row); this.save(); return row;
  }
  async updateRequest(id, patch) {
    const r = this.data.requests.find((x) => x.id === id);
    if (r) Object.assign(r, patch, { updated_at: nowISO() });
    this.save(); return r;
  }
  async upsertResponse(resp) {
    const i = this.data.responses.findIndex((x) => x.request_id === resp.request_id && x.donor_id === resp.donor_id);
    if (i >= 0) this.data.responses[i] = { ...this.data.responses[i], ...resp, updated_at: nowISO() };
    else this.data.responses.push({ id: crypto.randomUUID(), created_at: nowISO(), updated_at: nowISO(), ...resp });
    this.save();
  }
}

class SupabaseStore {
  async rest(method, table, { query = '', body } = {}) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}${query}`, {
      method,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Supabase ${method} ${table}: ${res.status} ${await res.text()}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  async all() {
    const [donors, requests, responses] = await Promise.all([
      this.rest('GET', 'donors', { query: '?select=*' }),
      this.rest('GET', 'requests', { query: '?select=*&order=created_at.desc' }),
      this.rest('GET', 'responses', { query: '?select=*' }),
    ]);
    return { donors, requests, responses };
  }
  async upsertDonor(d) {
    const rows = await this.rest('POST', 'donors', {
      query: '?on_conflict=owner_token_hash',
      body: { ...d, updated_at: nowISO() },
    });
    return rows[0];
  }
  async deleteDonor(ownerHash) {
    await this.rest('DELETE', 'donors', { query: `?owner_token_hash=eq.${ownerHash}` });
  }
  async createRequest(r) {
    const rows = await this.rest('POST', 'requests', { body: r });
    return rows[0];
  }
  async updateRequest(id, patch) {
    const rows = await this.rest('PATCH', 'requests', {
      query: `?id=eq.${id}`,
      body: { ...patch, updated_at: nowISO() },
    });
    return rows[0];
  }
  async upsertResponse(resp) {
    await this.rest('POST', 'responses', {
      query: '?on_conflict=request_id,donor_id',
      body: { ...resp, updated_at: nowISO() },
    });
  }
}

const store = USE_SUPABASE ? new SupabaseStore() : new LocalStore();
if (!USE_SUPABASE) console.warn('[تحذير] وضع محلي للاختبار فقط — عيّن SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY للإنتاج.');

// ---------- تشكيل البيانات حسب الهوية (حماية الأرقام) ----------
function shapeState(data, ownerHash) {
  const myDonor = data.donors.find((d) => d.owner_token_hash === ownerHash) || null;
  const donorById = new Map(data.donors.map((d) => [d.id, d]));

  const requests = data.requests
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((r) => {
      const responses = data.responses.filter((x) => x.request_id === r.id);
      const accepted = responses.filter((x) => x.status === 'accepted');
      const mine = r.owner_token_hash === ownerHash;
      const myResponse = myDonor ? responses.find((x) => x.donor_id === myDonor.id) : null;
      const iAccepted = myResponse?.status === 'accepted';

      // متبرعين مطابقين جاهزين (عدد بس، من غير أي بيانات شخصية)
      const matchingDonors = data.donors.filter(
        (d) => d.owner_token_hash !== r.owner_token_hash &&
          CAN_DONATE_TO[d.blood_type]?.includes(r.blood_type) && isEligible(d)
      ).length;

      const canDonate = myDonor
        ? CAN_DONATE_TO[myDonor.blood_type]?.includes(r.blood_type)
        : false;

      return {
        id: r.id,
        blood_type: r.blood_type,
        hospital: r.hospital,
        bags: r.bags,
        status: r.status, // searching | found | completed | cancelled
        created_at: r.created_at,
        accepted_count: accepted.length,
        matching_donors: matchingDonors,
        mine,
        my_response: myResponse ? myResponse.status : null,
        // هل فصيلتي تناسب الطلب؟ وهل عدّى 3 شهور؟
        fits_me: Boolean(myDonor && canDonate && !mine),
        eligible_me: myDonor ? isEligible(myDonor) : false,
        eligible_from: myDonor && canDonate && !isEligible(myDonor) ? eligibleFrom(myDonor) : null,
        // رقم أهل الحالة يظهر بس للمتبرع اللي قبل
        contact_phone: iAccepted ? r.contact_phone : null,
        // المتبرعين اللي قبلوا: أسماؤهم وأرقامهم تظهر بس لصاحب الطلب
        accepted_donors: mine
          ? accepted.map((x) => {
              const d = donorById.get(x.donor_id);
              return d ? { name: d.name, blood_type: d.blood_type, area: d.area, phone: d.phone } : null;
            }).filter(Boolean)
          : [],
      };
    });

  return {
    mode: USE_SUPABASE ? 'supabase' : 'local-test',
    stats: {
      donors: data.donors.length,
      open_requests: data.requests.filter((r) => r.status === 'searching' || r.status === 'found').length,
    },
    hospitals: HOSPITALS,
    blood_types: BLOOD_TYPES,
    can_donate_to: CAN_DONATE_TO,
    my_donor: myDonor
      ? {
          name: myDonor.name, blood_type: myDonor.blood_type, area: myDonor.area,
          phone: myDonor.phone, last_donation: myDonor.last_donation,
          eligible: isEligible(myDonor), eligible_from: eligibleFrom(myDonor),
        }
      : null,
    requests,
  };
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json; charset=utf-8' };

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (c) => { buf += c; if (buf.length > 100_000) req.destroy(); });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const token = req.headers['x-device-token'] || '';
  const ownerHash = token ? sha256(token) : '';

  try {
    if (url.pathname === '/api/state' && req.method === 'GET') {
      return sendJSON(res, 200, shapeState(await store.all(), ownerHash));
    }

    if (url.pathname.startsWith('/api/')) {
      if (!token || token.length < 16) return sendJSON(res, 400, { error: 'هوية الجهاز ناقصة' });
      const body = req.method === 'POST' ? await readBody(req) : {};
      const data = await store.all();

      if (url.pathname === '/api/donor' && req.method === 'POST') {
        const name = String(body.name || '').trim();
        const area = String(body.area || '').trim();
        const phone = cleanPhone(body.phone);
        if (name.length < 2) return sendJSON(res, 400, { error: 'اكتب اسمك' });
        if (!BLOOD_TYPES.includes(body.blood_type)) return sendJSON(res, 400, { error: 'اختار فصيلة الدم' });
        if (area.length < 2) return sendJSON(res, 400, { error: 'اكتب المدينة أو الحي' });
        if (!validPhone(phone)) return sendJSON(res, 400, { error: 'رقم الموبايل مش صحيح' });
        let last = body.last_donation || null;
        if (last) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(last) || new Date(last) > new Date())
            return sendJSON(res, 400, { error: 'تاريخ آخر تبرع مش صحيح' });
        }
        await store.upsertDonor({
          owner_token_hash: ownerHash, name, blood_type: body.blood_type, area, phone, last_donation: last,
        });
        return sendJSON(res, 200, { ok: true });
      }

      if (url.pathname === '/api/donor/delete' && req.method === 'POST') {
        await store.deleteDonor(ownerHash);
        return sendJSON(res, 200, { ok: true });
      }

      if (url.pathname === '/api/requests' && req.method === 'POST') {
        const hospital = String(body.hospital || '').trim();
        const phone = cleanPhone(body.contact_phone);
        const bags = Number(body.bags);
        if (!BLOOD_TYPES.includes(body.blood_type)) return sendJSON(res, 400, { error: 'اختار فصيلة الدم' });
        if (hospital.length < 2) return sendJSON(res, 400, { error: 'اختار المستشفى أو اكتب المكان' });
        if (!Number.isInteger(bags) || bags < 1 || bags > 20) return sendJSON(res, 400, { error: 'عدد الأكياس من 1 لـ 20' });
        if (!validPhone(phone)) return sendJSON(res, 400, { error: 'رقم التواصل مش صحيح' });
        const openMine = data.requests.filter(
          (r) => r.owner_token_hash === ownerHash && (r.status === 'searching' || r.status === 'found')
        ).length;
        if (openMine >= 3) return sendJSON(res, 400, { error: 'عندك 3 طلبات مفتوحة، كمّل أو الغي واحد الأول' });
        const row = await store.createRequest({
          owner_token_hash: ownerHash, blood_type: body.blood_type, hospital,
          bags, contact_phone: phone, status: 'searching',
        });
        return sendJSON(res, 200, { ok: true, id: row.id });
      }

      const m = url.pathname.match(/^\/api\/requests\/([\w-]+)\/(respond|complete|cancel)$/);
      if (m && req.method === 'POST') {
        const [, id, action] = m;
        const request = data.requests.find((r) => r.id === id);
        if (!request) return sendJSON(res, 404, { error: 'الطلب مش موجود' });

        if (action === 'complete' || action === 'cancel') {
          if (request.owner_token_hash !== ownerHash) return sendJSON(res, 403, { error: 'ده مش طلبك' });
          if (request.status === 'completed' || request.status === 'cancelled')
            return sendJSON(res, 400, { error: 'الطلب مقفول أصلًا' });
          await store.updateRequest(id, { status: action === 'complete' ? 'completed' : 'cancelled' });
          return sendJSON(res, 200, { ok: true });
        }

        // respond
        const donor = data.donors.find((d) => d.owner_token_hash === ownerHash);
        if (!donor) return sendJSON(res, 400, { error: 'سجّل كمتبرع الأول' });
        if (request.owner_token_hash === ownerHash) return sendJSON(res, 400, { error: 'ده طلبك انت' });
        if (request.status !== 'searching' && request.status !== 'found')
          return sendJSON(res, 400, { error: 'الطلب مقفول' });
        const act = body.action;
        if (!['accept', 'decline', 'withdraw'].includes(act))
          return sendJSON(res, 400, { error: 'إجراء مش معروف' });
        if (act === 'accept') {
          if (!CAN_DONATE_TO[donor.blood_type]?.includes(request.blood_type))
            return sendJSON(res, 400, { error: 'فصيلتك مش مناسبة للطلب ده' });
          if (!isEligible(donor))
            return sendJSON(res, 400, { error: `لسه ماعدّاش 3 شهور على آخر تبرع، تقدر تتبرع من ${eligibleFrom(donor)}` });
        }
        await store.upsertResponse({
          request_id: id, donor_id: donor.id,
          status: act === 'accept' ? 'accepted' : act === 'decline' ? 'declined' : 'withdrawn',
        });
        // تحديث حالة الطلب حسب عدد اللي قبلوا
        const fresh = await store.all();
        const accepted = fresh.responses.filter((x) => x.request_id === id && x.status === 'accepted').length;
        await store.updateRequest(id, { status: accepted > 0 ? 'found' : 'searching' });
        return sendJSON(res, 200, { ok: true });
      }

      return sendJSON(res, 404, { error: 'مش موجود' });
    }

    // ملفات ثابتة
    const filePath = path.join(__dirname, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
    if (!filePath.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
    fs.readFile(filePath, (err, content) => {
      if (err) { res.writeHead(404); return res.end('مش موجود'); }
      // sw.js والصفحة من غير كاش عشان التحديثات توصل فورًا للمستخدم
      const noCache = url.pathname === '/sw.js' || url.pathname === '/' || url.pathname.endsWith('.html');
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        ...(noCache ? { 'Cache-Control': 'no-cache, no-store, must-revalidate' } : {}),
      });
      res.end(content);
    });
  } catch (e) {
    console.error(e);
    sendJSON(res, 500, { error: 'حصلت مشكلة، جرّب تاني' });
  }
});

server.listen(PORT, () => console.log(`متبرعين بالدم شغال على http://localhost:${PORT} (${USE_SUPABASE ? 'Supabase' : 'وضع محلي للاختبار'})`));
