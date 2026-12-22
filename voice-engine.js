// Turns a sentence into speech on the device: text -> phonemes (eSpeak) -> audio (Piper voice model).
import * as ort from './lib/ort.js';
import { phonemize } from './lib/phonemizer.js';

const SIZE = { 'lib/ort.wasm': 11210254, 'voices/alan.bin': 31975025, 'voices/northern.bin': 31975025 };
let session, cfg, current, wasm;

const idb = () => new Promise((ok, no) => {
  const r = indexedDB.open('wireless-voices', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('f');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function cached(path) {
  try {
    const db = await idb();
    return await new Promise((ok, no) => { const q = db.transaction('f').objectStore('f').get(path); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  } catch { return null; }
}
async function keep(path, buf) {
  try { const db = await idb(); db.transaction('f', 'readwrite').objectStore('f').put(buf, path); } catch { /* storage full or blocked: it downloads again next time */ }
}
async function load(path, tick) {
  const hit = await cached(path);
  if (hit?.byteLength === SIZE[path]) { tick(SIZE[path]); return new Uint8Array(hit); }
  const res = await fetch(new URL(path, import.meta.url));
  if (!res.ok) throw new Error('The voice could not be downloaded (' + res.status + ').');
  const out = new Uint8Array(SIZE[path]); let n = 0;
  for (const rd = res.body.getReader(); ;) {
    const { done, value } = await rd.read(); if (done) break;
    if (n + value.length > out.length) throw new Error('The voice download was not the expected size.');
    out.set(value, n); n += value.length; tick(n);
  }
  if (n !== out.length) throw new Error('The voice download was cut short.');
  keep(path, out.buffer);
  return out;
}

export async function setVoice(name, progress = () => {}) {
  if (current === name) return;
  const paths = wasm ? [`voices/${name}.bin`] : ['lib/ort.wasm', `voices/${name}.bin`];
  const got = {}, total = paths.reduce((a, p) => a + SIZE[p], 0);
  const tick = p => n => { got[p] = n; progress(Object.values(got).reduce((a, b) => a + b, 0) / total); };
  const files = await Promise.all(paths.map(p => load(p, tick(p))));
  if (!wasm) {
    wasm = files[0];
    ort.env.wasm.wasmPaths = { mjs: new URL('lib/ort-glue.js', import.meta.url).href };
    ort.env.wasm.wasmBinary = wasm.buffer;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  }
  const c = await (await fetch(new URL(`voices/${name}.json`, import.meta.url))).json();
  const s = await ort.InferenceSession.create(files.at(-1), { executionProviders: ['wasm'] });
  session?.release?.();
  session = s; cfg = c; current = name;
}

async function toIds(text) {
  const M = cfg.map, ids = [M['^'], M['_']];
  const push = ch => { if (ch in M) ids.push(M[ch], M['_']); };
  // Split at punctuation that ends a clause, so the voice can pause and change tone there.
  for (const part of text.match(/.+?(?:[,;:.!?]+(?=\s|$)|$)/g) || []) {
    const m = part.match(/^(.*?)([,;:.!?]*)$/), words = m[1].trim();
    if (words) for (const ch of (await phonemize(words, cfg.espeak)).join(' ').normalize('NFD')) push(ch);
    if (m[2]) { push(m[2].at(-1)); push(' '); }
  }
  ids.push(M['$']);
  return ids;
}

function wav(pcm, rate, gap) {
  const n = pcm.length + Math.round(gap * rate), b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  let peak = 0.01; for (const x of pcm) peak = Math.max(peak, Math.abs(x));
  const g = Math.min(4, 0.89 / peak) * 32767, out = new Int16Array(b, 44);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * g;
  return { buf: b, dur: n / rate };
}

export async function speak(text, gap) {
  const ids = await toIds(text);
  if (ids.length < 6) return wav(new Float32Array(0), cfg.rate, 0.1);
  const r = await session.run({
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]),
    scales: new ort.Tensor('float32', Float32Array.of(cfg.inf.noise_scale, cfg.inf.length_scale, cfg.inf.noise_w), [3]),
  });
  return wav(Object.values(r)[0].data, cfg.rate, gap);
}
