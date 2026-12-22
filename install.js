navigator.serviceWorker?.register('sw.js', { updateViaCache: 'none' }).catch(console.error);
// The several-core headers only apply once the service worker is in charge, so the first visit reloads itself once.
if (navigator.serviceWorker && !self.crossOriginIsolated && !sessionStorage.getItem('again')) navigator.serviceWorker.ready.then(async () => {
  if (!navigator.serviceWorker.controller) await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  if (document.getElementById('play').getAttribute('aria-label') === 'Play' && !document.querySelector('dialog[open]')) { sessionStorage.setItem('again', 1); location.reload(); }
});
navigator.storage?.persist?.();
const c = await caches.open('dulcet-shared'), f = await c.match('file'), t = await c.match('text');
if (f) {
  await c.delete('file');
  const d = new DataTransfer(), i = document.getElementById('file'); d.items.add(new File([await f.blob()], decodeURIComponent(f.headers.get('x-name')), { type: f.headers.get('content-type') }));
  i.files = d.files; i.dispatchEvent(new Event('change'));
} else if (t) { await c.delete('text'); document.getElementById('openpaste').click(); document.getElementById('paste').value = await t.text(); document.getElementById('usepaste').click(); }
