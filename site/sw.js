// مِسَار — عامل الخدمة: يستقبل الإشعارات ويفتح مسار عند الضغط عليها.
// ما يخزّن صفحات (كل البيانات تجي من Supabase مباشرة).

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'مِسَار', {
    body: d.body || '',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    lang: 'ar',
    dir: 'rtl',
    tag: d.tag || 'masar',
    renotify: true,
    data: { url: d.url || 'app.html' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || 'app.html', self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) { await c.focus(); c.navigate(url).catch(() => {}); return; }
    }
    await self.clients.openWindow(url);
  })());
});
