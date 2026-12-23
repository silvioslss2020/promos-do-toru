const CACHE = 'app-v1';
const FILES = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
});

self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// Text and images shared from other apps arrive as a POST; the page picks them up from the cache.
async function receive(request) {
  const form = await request.formData();
  const cache = await caches.open('recebido');
  const text = ['title', 'text', 'url'].map(k => form.get(k)).filter(Boolean);
  // The longest field holds the full message; add the url only when it is missing there.
  let message = [...text].sort((a, b) => b.length - a.length)[0] || '';
  const url = form.get('url');
  if (url && !message.includes(url)) message += ' ' + url;
  if (message) await cache.put('texto', new Response(message));
  const image = form.get('imagem');
  if (image && image.size) await cache.put('imagem', new Response(image, { headers: { 'content-type': image.type } }));
  return Response.redirect('./?recebido=1', 303);
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const saved = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
    if (saved) return saved;
    throw error;
  }
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/compartilhar')) e.respondWith(receive(e.request));
  else if (e.request.method === 'GET' && (url.origin === location.origin || /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname))) e.respondWith(networkFirst(e.request));
});
