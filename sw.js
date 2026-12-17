// Só existe para o Rotaxé aparecer no menu Compartilhar do Android. Não faz cache do app.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'POST' || url.origin !== location.origin || !url.pathname.endsWith('/compartilhar')) return;
  e.respondWith((async () => {
    try {
      const files = (await e.request.formData()).getAll('prints').filter(f => f.type?.startsWith('image/'));
      const cache = await caches.open('rotaxe-prints');
      await Promise.all(files.map((f, i) => cache.put(`./print-${Date.now()}-${i}`, new Response(f, { headers: { 'Content-Type': f.type } }))));
    } catch {}
    return Response.redirect('./?prints=1', 303);
  })());
});
