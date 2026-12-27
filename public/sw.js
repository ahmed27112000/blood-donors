// متبرعين بالدم — Service Worker
// غيّر رقم النسخة مع كل تحديث تنشره، والبرنامج هيشوف التحديث لوحده
// ويظهر للمستخدم نافذة «في تحديث جديد».
const VERSION = '1.0.0';
const CACHE = `blood-donors-${VERSION}`;
const CORE = ['/', '/index.html', '/style.css', '/app.js', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  // منستناش: بنجهز النسخة الجديدة ونستنى المستخدم يدوس «تحديث»
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(CORE))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // الـ API دايمًا من الشبكة، مفيش كاش لبيانات الناس
  if (url.pathname.startsWith('/api/')) return;
  if (event.request.method !== 'GET') return;
  // الصفحة والملفات: الشبكة الأول عشان التحديث يوصل، والكاش بديل لو النت قطع
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match('/index.html')))
  );
});
