// Keeps the app working offline and receives files sent from Android's Share menu.
const C = 'dulcet-4', SHELL = ['./', 'app.js', 'install.js', 'extract.js', 'voice-engine.js', 'voice-worker.js', 'natural-voice.js', 'sky.js', 'natural/tokens.json', 'natural/daniel.bin', 'natural/lewis.bin', 'natural/george.bin', 'fonts/figtree.woff2', 'fonts/young-serif.woff2', 'fonts/literata.woff2', 'fonts/literata-ext.woff2', 'fonts/literata-greek.woff2', 'lib/ort.js', 'lib/ort-glue.js', 'lib/phonemizer.js', 'lib/pdf.js', 'lib/pdf.worker.js', 'voices/alan.json', 'voices/northern.json', 'icon-192.png', 'manifest.webmanifest'];
oninstall = e => { skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))); };
onactivate = e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('dulcet-') && k !== C && k !== 'dulcet-shared').map(k => caches.delete(k)))).then(() => clients.claim()));
onfetch = e => {
  const u = new URL(e.request.url);
  if (e.request.method === 'POST' && u.pathname.endsWith('/share')) return e.respondWith((async () => {
    const f = await e.request.formData(), c = await caches.open('dulcet-shared'), file = f.get('file');
    if (file?.size) await c.put('file', new Response(file, { headers: { 'x-name': encodeURIComponent(file.name), 'content-type': file.type } }));
    else await c.put('text', new Response([f.get('text'), f.get('url')].filter(Boolean).join('\n')));
    return Response.redirect('./', 303);
  })());
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const big = /(voices|natural)\/(alan|northern|lm|dec|flow|text)\.bin$|\.wasm$/.test(u.pathname); // the page keeps these itself
  // Newest copy when online, saved copy when not.
  e.respondWith(fetch(e.request, big ? {} : { cache: 'no-cache' }).then(r => { if (r.ok && !big) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || Response.error())).then(shield));
};
// These headers let the voice use several processor cores.
function shield(r) {
  if (!r.status) return r;
  const h = new Headers(r.headers); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'credentialless'); h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
