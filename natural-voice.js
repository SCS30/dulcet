// The natural voices: Kyutai's Pocket TTS, run on the device. Text -> tokens -> a language model that
// writes sound one 80 ms frame at a time -> a decoder that turns the frames into audio at 24 kHz.
export const NATURAL = ['daniel', 'lewis', 'george'];
export const FILES = { 'natural/lm.bin': 76179948, 'natural/dec.bin': 14687013, 'natural/flow.bin': 9962530, 'natural/text.bin': 8194370 };
const L = 6, W = 1024; // layers; numbers kept per layer, per step, for each of key and value
let ort, S, trie, prefix;

export async function init(o, files, tokens) {
  ort = o; S = {};
  for (const [k, v] of Object.entries(files)) S[k.match(/\/(\w+)\./)[1]] = await ort.InferenceSession.create(v, { executionProviders: ['wasm'] });
  trie = new Map(tokens.map(([t, id, score]) => [t, [id, score]]));
}

// SentencePiece: the best-scoring way to cut the text into known pieces.
function encode(text) {
  const c = [...('▁' + text.replace(/ /g, '▁'))], n = c.length, best = Array(n + 1).fill(-1e30), next = [], id = [];
  best[n] = 0;
  for (let i = n - 1; i >= 0; i--) {
    let s = '';
    for (let j = i; j < Math.min(n, i + 24); j++) { s += c[j]; const t = trie.get(s); if (t && t[1] + best[j + 1] > best[i]) { best[i] = t[1] + best[j + 1]; next[i] = j + 1; id[i] = [t[0]]; } }
    if (!id[i]) { id[i] = [...new TextEncoder().encode(c[i])].map(b => trie.get(`<0x${b.toString(16).toUpperCase().padStart(2, '0')}>`)?.[0]).filter(x => x !== undefined); best[i] = best[i + 1] - 100; next[i] = i + 1; }
  }
  const out = []; for (let i = 0; i < n; i = next[i]) out.push(...id[i]);
  return out;
}

// The model's memory of what it has read and said. It only ever grows, so it is kept here and added to.
class Memory {
  constructor(cap, from) { this.cap = cap; this.n = 0; this.d = Array.from({ length: L }, () => new Float32Array(2 * cap * W)); if (from) this.copy(from); }
  copy(m) { m.d.forEach((a, i) => { this.d[i].set(a.subarray(0, m.n * W)); this.d[i].set(a.subarray(m.cap * W, (m.cap + m.n) * W), this.cap * W); }); this.n = m.n; }
  add(r, k) { for (let i = 0; i < L; i++) { this.d[i].set(r['k' + i].data, this.n * W); this.d[i].set(r['v' + i].data, (this.cap + this.n) * W); } this.n += k; }
  feeds() { const f = {}; for (let i = 0; i < L; i++) { f['state_' + 3 * i] = new ort.Tensor('float32', this.d[i], [2, 1, this.cap, 16, 64]); f[`state_${3 * i + 1}`] = new ort.Tensor('float32', new Float32Array(0), [0]); f[`state_${3 * i + 2}`] = new ort.Tensor('int64', BigInt64Array.of(BigInt(this.n)), [1]); } return f; }
}
const F = (d, s) => new ort.Tensor('float32', d, s), NONE = () => F(new Float32Array(0), [1, 0, 32]), QUIET = () => F(new Float32Array(0), [1, 0, W]);
async function step(mem, seq, emb, k) { const r = await S.lm.run({ sequence: seq, text_embeddings: emb, ...mem.feeds() }); mem.add(r, k); return r; }

export async function speaker(half) { // the voice sample, already encoded, stored as 16-bit floats
  const h = new Uint16Array(half), x = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) { const e = h[i] >> 10 & 31, m = h[i] & 1023; x[i] = (h[i] >> 15 ? -1 : 1) * (e ? (1 + m / 1024) * 2 ** (e - 15) : m * 2 ** -24); }
  const k = x.length / W, mem = new Memory(k); await step(mem, NONE(), F(x, [1, k, W]), k); prefix = mem;
}

const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
async function frames(text) {
  const ids = encode(text), limit = Math.round(text.length * 1.25 + 45);
  const emb = (await S.text.run({ token_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]) })).embeddings;
  let mem = new Memory(prefix.n + ids.length + 64, prefix); await step(mem, NONE(), emb, ids.length);
  let cur = new Float32Array(32).fill(NaN), end = -1; const out = [], one = [1, 1];
  for (let i = 0; i < limit; i++) {
    if (mem.n === mem.cap) mem = new Memory(mem.cap + 64, mem);
    const r = await step(mem, F(cur, [1, 1, 32]), QUIET(), 1);
    if (end < 0 && r.eos_logit.data[0] > -4) end = i;
    if (end > 0 && i >= end + 3) return out;
    const x = Float32Array.from({ length: 32 }, () => gauss() * Math.sqrt(0.7));
    const d = (await S.flow.run({ c: r.conditioning, s: F(Float32Array.of(0), one), t: F(Float32Array.of(1), one), x: F(x, [1, 32]) })).flow_dir.data;
    cur = x.map((v, k) => v + d[k]); out.push(cur);
  }
  return Object.assign(out, { ran: true }); // never reached a natural end
}

const ATT = [2, 1, 8, 1000, 64];
function blank() { // the decoder's starting state, read off the model's own input list
  const f = {}; let i = 0;
  const put = (t, s) => { const n = s.reduce((a, b) => a * b, 1); f['state_' + i++] = new ort.Tensor(t, t === 'bool' ? new Uint8Array(n) : t === 'int64' ? new BigInt64Array(n) : new Float32Array(n), s); };
  for (const spec of LAYOUT) put(...spec);
  return f;
}
const b = ['bool', [1]], z = ['int64', [1]], t = (...s) => ['float32', s];
const LAYOUT = [b, t(1, 512, 6), b, t(1, 64, 2), t(1, 256, 6), b, t(1, 256, 2), b, t(1, 128, 0), t(1, 128, 5), b, t(1, 128, 2), b, t(1, 64, 0), t(1, 64, 4), b, t(1, 64, 2), b, t(1, 32, 0),
  t(...ATT), z, z, t(...ATT), z, z, b, t(1, 512, 16), b, t(1, 1, 6), b, t(1, 64, 2), b, t(1, 32, 0), b, t(1, 512, 2), b, t(1, 64, 4), b, t(1, 128, 2), b, t(1, 64, 0), b, t(1, 128, 5), b, t(1, 256, 2), b, t(1, 128, 0), b, t(1, 256, 6),
  t(...ATT), z, z, t(...ATT), z, z, t(1, 512, 16)];

export async function say(text) {
  text = text.replace(/(\d)\.(\d+)/g, (_, a, d) => `${a} point ${[...d].join(' ')}`).trim();
  if (/[\p{L}\p{N}]$/u.test(text)) text += '.';
  text = text[0].toUpperCase() + text.slice(1);
  let fr = await frames(text); if (fr.ran) { const again = await frames(text); if (!again.ran) fr = again; }
  let st = blank(); const parts = [];
  for (let i = 0; i < fr.length; i += 25) {
    const k = fr.slice(i, i + 25), x = new Float32Array(k.length * 32); k.forEach((f, j) => x.set(f, j * 32));
    const r = await S.dec.run({ latent: F(x, [1, k.length, 32]), ...st }); parts.push(r.audio_frame.data);
    st = {}; for (let j = 0; j < LAYOUT.length; j++) st['state_' + j] = r['out_state_' + j];
  }
  const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { pcm.set(p, o); o += p.length; }
  return trim(pcm);
}
function trim(p) { // silence at either end is replaced by the app's own pauses
  const w = 240, loud = i => { let m = 0; for (let k = i; k < i + w && k < p.length; k++) m = Math.max(m, Math.abs(p[k])); return m > 0.012; };
  let a = 0, z = p.length - w; while (a < z && !loud(a)) a += w; while (z > a && !loud(z)) z -= w;
  return p.slice(Math.max(0, a - 720), Math.min(p.length, z + w * 7));
}
