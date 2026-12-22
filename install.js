navigator.serviceWorker?.register('sw.js').catch(console.error);
navigator.storage?.persist?.();
const c = await caches.open('dulcet-shared'), f = await c.match('file'), t = await c.match('text');
if (f) {
  await c.delete('file');
  const d = new DataTransfer(), i = document.getElementById('file'); d.items.add(new File([await f.blob()], decodeURIComponent(f.headers.get('x-name')), { type: f.headers.get('content-type') }));
  i.files = d.files; i.dispatchEvent(new Event('change'));
} else if (t) { await c.delete('text'); document.getElementById('openpaste').click(); document.getElementById('paste').value = await t.text(); document.getElementById('usepaste').click(); }
