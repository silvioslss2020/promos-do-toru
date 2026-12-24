const CACHE = 'app-6fdce728d473';
const FILES = ['./', 'manifest.webmanifest', 'print.js', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('app-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

// Text and images shared from other apps arrive as a POST. The page reads them from the cache,
// and the text also goes in the address in case the cache is not available.
async function receive(request) {
  const form = await request.formData();
  const data = {};
  for (const [key, value] of form) if (typeof value === 'string' && value.trim()) data[key] = value;
  const image = form.getAll('imagem').find(file => file.size);
  try {
    const cache = await caches.open('recebido');
    await cache.put('dados', new Response(JSON.stringify(data)));
    if (image) await cache.put('imagem', new Response(image, { headers: { 'content-type': image.type } }));
  } catch (error) {
    console.error(error);
  }
  return Response.redirect('./?' + new URLSearchParams({ ...data, recebido: '1' }), 303);
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  if (new URL(request.url).searchParams.has('v')) return fetch(request);
  const page = request.mode === 'navigate';
  try {
    // Pages skip the browser's own cache so that a new version shows up right away.
    const response = page ? await fetch(request.url, { cache: 'no-cache' }) : await fetch(request);
    if (response.ok) await cache.put(page ? './' : request, response.clone());
    return response;
  } catch (error) {
    const saved = await cache.match(page ? './' : request);
    if (saved) return saved;
    throw error;
  }
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/compartilhar')) e.respondWith(receive(e.request));
  else if (e.request.method === 'GET' && (url.origin === location.origin || /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname))) e.respondWith(networkFirst(e.request));
});
