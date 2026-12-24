// Permite usar el editor sin conexión. Los mapas no se guardan: sus servidores no lo permiten.
const CACHE_NAME = 'gpx-editor-4';
const ASSETS = [
    './', 'index.html', 'ayuda.html', 'privacidad.html', 'manifest.json',
    'css/app.css', 'css/paginas.css',
    'js/gpx_engine.js', 'js/gpx_edits.js', 'js/storage.js', 'js/demo.js', 'js/app.js',
    'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
    'vendor/leaflet/images/layers.png', 'vendor/leaflet/images/layers-2x.png',
    'icons/icon-192.png', 'icons/favicon.png',
];

self.addEventListener('install', e => {
    e.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })))));
    self.skipWaiting();
});

self.addEventListener('activate', e => {
    e.waitUntil(caches.keys()
        .then(keys => Promise.all(keys.filter(k => k.startsWith('gpx-editor-') && k !== CACHE_NAME).map(k => caches.delete(k))))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
    if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
    // Primero la red, para recibir las mejoras; sin conexión, la copia guardada.
    e.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
            const response = await fetch(e.request);
            if (response.ok) e.waitUntil(cache.put(e.request.url.split(/[?#]/)[0], response.clone()));
            return response;
        } catch (err) {
            const saved = await cache.match(e.request, { ignoreSearch: true });
            if (saved) return saved;
            throw err;
        }
    })());
});
