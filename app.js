import { useWeather, weatherOn } from './sky.js';
import { fromPdf, fromHtml, fromText, sentences, speakable } from './extract.js';
const $ = id => document.getElementById(id);

// ---- remembered settings and library (this device only) ----
let set = { rate: 1, voice: 'daniel', cites: true, refs: true, last: null };
try { Object.assign(set, JSON.parse(localStorage.getItem('wireless') || '{}')); } catch { }
if (!set.natural) { set.voice = 'daniel'; set.natural = true; } // everyone moves to the natural voice once
const saveSet = () => { try { localStorage.setItem('wireless', JSON.stringify(set)); } catch { } };
const mem = new Map(); let dbp;
const db = () => dbp ||= new Promise((ok, no) => { const r = indexedDB.open('wireless-library', 1); r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function store(op, arg) {
  if (op === 'put') mem.set(arg.id, arg); if (op === 'delete') mem.delete(arg);
  try { const s = (await db()).transaction('docs', op === 'get' || op === 'getAll' ? 'readonly' : 'readwrite').objectStore('docs'); return await new Promise((ok, no) => { const q = arg === undefined ? s[op]() : s[op](arg); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }); }
  catch { return op === 'get' ? mem.get(arg) : [...mem.values()]; }
}

const WELCOME = { id: 'welcome', title: 'Good day, and welcome', pos: 0, blocks: [
  { k: 'p', text: 'Press play and I shall read this page to you. The highlighter follows along, and you can tap any sentence to jump straight to it.' },
  { k: 'h', text: 'Reading a PDF' },
  { k: 'p', text: 'Download the PDF in your browser, then choose Open a PDF. Page numbers, running headers and citation numbers are left out, and words split across two lines are put back together.' },
  { k: 'h', text: 'Reading a web page' },
  { k: 'p', text: 'Open the page, select all, copy, then choose Paste a page. You can also print the page to a PDF from your browser and open that instead.' },
  { k: 'h', text: 'Setting the pace' },
  { k: 'p', text: 'Slide the control at the bottom, from half speed to three times. The pitch of my voice stays the same however quickly I go.' }] };

// ---- voice: a worker, or this page if workers are refused ----
let engine, seq = 0; const calls = new Map();
function boot() {
  return engine ||= new Promise(ok => {
    let done = false;
    const local = async () => {
      if (done) return; done = true;
      const m = await import('./voice-engine.js'); let line = Promise.resolve();
      ok((op, args, onp) => line = line.catch(() => { }).then(() => op === 'voice' ? m.setVoice(args[0], onp) : m.speak(...args)));
    };
    try {
      const w = new Worker(new URL('voice-worker.js', import.meta.url), { type: 'module' });
      w.onerror = local; setTimeout(local, 15000);
      w.onmessage = ({ data: d }) => {
        if (d.up) { if (done) return w.terminate(); done = true; return ok((op, args, onp) => new Promise((y, n) => { const id = ++seq; calls.set(id, { y, n, onp }); w.postMessage({ id, op, args }); })); }
        const c = calls.get(d.id); if (!c) return;
        if ('p' in d) return c.onp?.(d.p);
        calls.delete(d.id); d.err ? c.n(new Error(d.err)) : c.y(d.ok);
      };
    } catch { local(); }
  });
}
let voiceReady = null, voiceName = null;
function voice() {
  if (voiceReady && voiceName === set.voice) return voiceReady;
  voiceName = set.voice;
  const mine = voiceName;
  const p = boot().then(call => call('voice', [mine], f => { if (mine === set.voice && playing) say(f < 1 ? `Fetching voice ${Math.round(f * 100)}%` : 'Warming up'); }));
  p.catch(() => { if (voiceReady === p) voiceReady = null; });
  return voiceReady = p;
}

// ---- document on screen ----
let doc, units = [], cur = 0, chars = [], playing = false;
const say = s => { $('status').textContent = s; };
const note = s => { $('note').textContent = s || ''; $('note').hidden = !s; };
const clock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, p = n => String(n).padStart(2, '0'); return (h ? h + ':' + p(m) : m) + ':' + p(s % 60); };
const skip = i => set.refs && units[i]?.ref;

function show(d) {
  pause(); clearAudio(); doc = d; units = []; note('');
  const frag = document.createDocumentFragment();
  d.blocks.forEach((b, bi) => {
    const el = document.createElement(b.k === 'h' ? 'h2' : 'p'); if (b.ref) el.dataset.ref = 1;
    const ss = sentences(b.text);
    ss.forEach((t, i) => {
      const s = document.createElement('span'); s.textContent = t.trimEnd(); s.dataset.i = units.length;
      el.append(s, ' '); units.push({ t, b: bi, el: s, ref: b.ref, page: b.page, gap: i < ss.length - 1 ? (/[.!?]["”’)\]]*\s*$/.test(t) ? 0.22 : 0.05) : b.k === 'h' ? 0.55 : 0.45 });
    });
    frag.append(el);
  });
  $('text').replaceChildren(frag); $('title').textContent = d.title;
  $('seek').max = Math.max(0, units.length - 1); wave(); card();
  set.last = d.id; saveSet(); refs(); go(Math.min(d.pos || 0, units.length - 1), true);
  if ('mediaSession' in navigator && self.MediaMetadata) navigator.mediaSession.metadata = new MediaMetadata({ title: d.title, artist: 'Dulcet' });
}
function refs() {
  document.querySelectorAll('[data-ref]').forEach(e => e.classList.toggle('off', set.refs));
  let n = 0; chars = units.map((u, i) => { const a = n; if (!skip(i)) n += speakable(u.t, set.cites).length + u.gap * 15; return a; }); chars.push(n);
  const pages = doc.blocks.at(-1)?.page;
  $('info').textContent = `${pages ? pages + (pages === 1 ? ' page, ' : ' pages, ') : ''}about ${Math.max(1, Math.round(n / 15 / 60))} min at normal speed`;
  times();
}
function times() {
  const at = chars[cur] / 15, all = chars.at(-1) / 15;
  $('where').textContent = units[cur]?.page ? 'Page ' + units[cur].page : clock(at / set.rate);
  $('left').textContent = clock((all - at) / set.rate) + ' left';
  $('seek').value = cur; $('bars').style.setProperty('--f', units.length > 1 ? cur / (units.length - 1) * 100 + '%' : '0%');
}
let userScrolled = 0;
for (const e of ['wheel', 'touchmove']) $('main').addEventListener(e, () => userScrolled = Date.now(), { passive: true });
let posTimer;
function go(i, jump) {
  units[cur]?.el.classList.remove('now');
  cur = Math.max(0, Math.min(i, units.length - 1));
  const u = units[cur]; if (!u) return;
  u.el.classList.add('now');
  if (jump || Date.now() - userScrolled > 6000) {
    const m = $('main'), r = u.el.getBoundingClientRect(), q = m.getBoundingClientRect();
    if (jump ? r.top < q.top || r.bottom > q.bottom - 40 : r.top < q.top + 20 || r.bottom > q.top + q.height * 0.72) m.scrollTop += r.top - q.top - q.height * 0.28;
  }
  times(); card();
  clearTimeout(posTimer); posTimer = setTimeout(savePos, 800);
}
function savePos() { if (doc && doc.pos !== cur) { doc.pos = cur; if (doc.id !== 'welcome') store('put', doc); } }
addEventListener('pagehide', savePos); document.addEventListener('visibilitychange', () => document.hidden && savePos());

// The position bar is drawn from the document itself: taller bars are longer sentences.
function wave() {
  const n = 64, v = Array.from({ length: n }, (_, k) => { const a = Math.floor(k * units.length / n), s = units.slice(a, Math.max(a + 1, Math.floor((k + 1) * units.length / n))); return s.reduce((t, u) => t + Math.min(220, u.t.length), 0) / s.length; });
  const lo = Math.min(...v), hi = Math.max(...v, lo + 1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n * 5} 40" preserveAspectRatio="none">${v.map((x, k) => { const h = 7 + (x - lo) / (hi - lo) * 33; return `<rect x="${k * 5 + 1}" y="${20 - h / 2}" width="3" height="${h}" rx="1.5"/>`; }).join('')}</svg>`;
  $('bars').style.maskImage = $('bars').style.webkitMaskImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
// The robin's beak follows how loud the voice is at this moment.
function loudness(buf, dur) {
  const s = new Int16Array(buf, 44), w = Math.max(1, Math.round(s.length / dur / 20)), out = [];
  for (let i = 0; i < s.length; i += w) { let m = 0; for (let k = i; k < Math.min(i + w, s.length); k += 4) m = Math.max(m, Math.abs(s[k])); out.push(m / 29000); }
  return out;
}
const still = matchMedia('(prefers-reduced-motion:reduce)');
function sing() {
  const e = clips.get(sounding)?.env, v = playing && e && !still.matches ? e[Math.floor(audio.currentTime * 20)] || 0 : 0;
  document.body.style.setProperty('--open', Math.min(1, v * 1.2).toFixed(2));
  if (playing) requestAnimationFrame(sing);
}

// ---- playing: speech is made a few sentences ahead of the one being heard ----
const audio = new Audio(); audio.preload = 'auto'; audio.preservesPitch = true;
const HUSH = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YQIAAAAAAA==';
const ahead = () => playing ? 30 : 3; // sentences kept ready
let pace = 0, need = 1, told = false;
let clips = new Map(), epoch = 0, making = false, sounding = -1, lock;
function clearAudio() { epoch++; need = 1; clips.forEach(c => URL.revokeObjectURL(c.url)); clips.clear(); sounding = -1; }
const after = i => { do i++; while (skip(i)); return i; };
async function make() {
  if (making) return; making = true;
  try {
    for (; ;) {
      const e = epoch; await voice(); if (!set.got?.includes(set.voice)) { set.got = [...(set.got || []), set.voice]; saveSet(); } if (e !== epoch) continue;
      let i = cur, n = 0; while (i < units.length && n < ahead() && clips.has(i)) { i = after(i); n++; }
      if (i >= units.length || n >= ahead()) break;
      const began = performance.now(), r = await (await boot())('speak', [speakable(units[i].t, set.cites), units[i].gap]);
      if (r.dur > 1) pace = pace ? pace * 0.7 + (performance.now() - began) / 1000 / r.dur * 0.3 : (performance.now() - began) / 1000 / r.dur;
      if (e !== epoch) continue;
      clips.set(i, { url: URL.createObjectURL(new Blob([r.buf], { type: 'audio/wav' })), dur: r.dur, env: loudness(r.buf, r.dur) });
      if (playing && sounding !== cur && ready()) sound();
      for (const [k, c] of clips) if (k < cur - 4 || k > cur + 200) { URL.revokeObjectURL(c.url); clips.delete(k); }
    }
  } catch (err) { console.error(err); if (!playing) return making = false; pause(); note('The voice could not start: ' + err.message + ' Check your connection and press play again.'); }
  making = false;
}
// Once a voice is on the device, the next few sentences are prepared before play is pressed.
let warmT; const warm = () => { clearTimeout(warmT); if (set.got?.includes(set.voice)) warmT = setTimeout(() => location.hash === '#reading' && make(), 600); };
// After running dry, wait for a few sentences instead of stopping after every one.
function ready() { let i = cur, n = 0; while (n < need && i < units.length && clips.has(i)) { i = after(i); n++; } return n >= need || i >= units.length; }
function sound() {
  const c = clips.get(cur);
  if (!c || !ready()) { sounding = -1; say('Getting ready'); return make(); }
  sounding = cur; say(''); audio.src = c.url; audio.defaultPlaybackRate = audio.playbackRate = set.rate;
  audio.play().catch(e => { if (e.name === 'NotAllowedError') pause(); });
  make();
}
audio.onended = () => {
  if (!playing || sounding < 0) return;
  const n = after(cur); if (n >= units.length) { pause(); go(0, true); sounding = -1; return say('Finished'); }
  go(n);
  if (!clips.has(n)) {
    need = Math.min(8, need + 2);
    if (pace * set.rate > 1 && !told && !['alan', 'northern'].includes(set.voice)) { told = true; note(`This device needs a moment to prepare this voice at ${set.rate}×, so there may be pauses. A slower speed, or Alan in the settings, avoids them.`); }
  }
  sound();
};
function icon() {
  document.querySelectorAll('.pi').forEach(p => p.setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z')); for (const b of ['play', 'cplay']) $(b).setAttribute('aria-label', playing ? 'Pause' : 'Play'); if (playing) requestAnimationFrame(sing);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}
function play() {
  if (!units.length || playing) return; playing = true; icon(); note('');
  if (skip(cur)) { const n = after(cur); go(n < units.length ? n : 0, true); }
  if (sounding === cur && audio.currentTime && !audio.ended) { say(''); audio.play().catch(pause); make(); }
  else { if (!clips.has(cur)) { audio.src = HUSH; audio.play().catch(() => { }); } sound(); }
  navigator.wakeLock?.request('screen').then(l => playing ? lock = l : l.release()).catch(() => { });
}
function pause() { playing = false; audio.pause(); icon(); say(''); lock?.release?.().catch?.(() => { }); lock = null; }
function jump(i) {
  if (i < 0 || i >= units.length) i = Math.max(0, Math.min(i, units.length - 1));
  audio.pause(); sounding = -1; need = 1; go(i, true); if (playing) sound(); else warm();
}
const step = d => { let i = cur + d; while (skip(i) && !skip(cur)) i += d; if (i >= 0 && i < units.length) jump(i); };
function para(d) {
  const b = units[cur]?.b; let i = cur;
  if (d > 0) { while (i < units.length && units[i].b === b) i++; if (i < units.length && !skip(i)) jump(i); return; }
  if (i > 0 && units[i - 1].b !== b) i--; const t = units[i].b; while (i > 0 && units[i - 1].b === t) i--; jump(i);
}
function rate(r) {
  set.rate = Math.round(Math.max(0.5, Math.min(3, r)) * 20) / 20; saveSet();
  audio.defaultPlaybackRate = audio.playbackRate = set.rate; $('speed').value = set.rate; $('speed').style.setProperty('--s', (set.rate - 0.5) / 2.5 * 100 + '%'); $('rate').textContent = set.rate + '×'; if (doc) times();
}

// ---- opening things ----
async function add(d) {
  if (!d.blocks.length) throw new Error('No readable text was found.');
  const pos = d.blocks.slice(0, d.start || 0).reduce((n, b) => n + sentences(b.text).length, 0); // books open at chapter one
  d = { ...d, id: 'd' + Date.now(), pos, added: Date.now(), title: d.title || 'Untitled' };
  await store('put', d); show(d); view('reading');
}
async function openFile(f) {
  if (!f) return; pause(); note('Reading ' + f.name);
  const base = f.name.replace(/\.\w+$/, '').replace(/[_]+/g, ' ');
  try {
    let d;
    const buf = await f.arrayBuffer(), head = new TextDecoder('latin1').decode(buf.slice(0, 1024));
    if (head.includes('%PDF')) d = await fromPdf(buf, p => note(`Reading ${f.name}: ${Math.round(p * 100)}%`));
    else if (/\.html?$/i.test(f.name) || f.type === 'text/html') d = fromHtml(new TextDecoder().decode(buf), base);
    else if (/^text\/|^$/.test(f.type) && !head.includes('\0')) d = fromText(new TextDecoder().decode(buf), base);
    else throw new Error('Only PDFs, saved web pages and text files can be opened here.');
    d.title ||= base; await add(d);
  } catch (e) {
    note(e.name === 'PasswordException' ? 'This PDF is locked with a password. Save an unlocked copy and open that.' : e.name === 'InvalidPDFException' ? 'This PDF is damaged and could not be opened. Try downloading it again.' : e.message);
  }
}
$('openfile').onclick = () => $('file').click();
$('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); openFile(e.dataTransfer.files[0]); });

let rich = null;
$('openpaste').onclick = () => { $('pastemsg').textContent = ''; $('dpaste').showModal(); $('paste').focus(); };
$('paste').addEventListener('paste', e => { const h = e.clipboardData?.getData('text/html'); rich = h && !$('paste').value.trim() ? { h, t: null } : null; if (rich) setTimeout(() => rich && (rich.t = $('paste').value)); });
$('paste').addEventListener('input', () => { try { localStorage.setItem('wireless-draft', $('paste').value.slice(0, 1e6)); } catch { } });
try { $('paste').value = localStorage.getItem('wireless-draft') || ''; } catch { }
$('usepaste').onclick = async () => {
  const t = $('paste').value.trim();
  if (!t) return $('pastemsg').textContent = 'Paste some text first.';
  if (/^\S+$/.test(t) && /^(https?:\/\/|www\.)/i.test(t)) return $('pastemsg').textContent = 'That is only the link, and this page is not able to fetch other sites. Open it in your browser, then copy the text, or save it as a PDF and open that.';
  try {
    let d = rich && rich.t === $('paste').value ? fromHtml(rich.h) : null;
    if (!d || d.blocks.reduce((n, b) => n + b.text.length, 0) < t.length * 0.3) d = fromText(t);
    await add(d); $('paste').value = ''; rich = null; try { localStorage.removeItem('wireless-draft'); } catch { } $('dpaste').close();
  } catch (e) { $('pastemsg').textContent = e.message; }
};

const INKS = ['#0e3a4f', '#d8452a', '#2f7d95', '#7a4a38', '#a03a5a', '#3b5a9a'];
async function shelf() {
  const all = (await store('getAll')).sort((a, b) => b.added - a.added);
  $('empty').hidden = all.length > 0;
  $('list').replaceChildren(...all.map(d => {
    const el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s) e.textContent = s; return e; };
    const li = el('li'), o = el('button', 'doc'), x = el('button', 'del'), w = el('span'), cover = el('span', 'cover', (d.title.match(/[\p{L}\d]/u) || ['D'])[0].toUpperCase());
    cover.setAttribute('aria-hidden', 'true'); cover.style.background = INKS[[...d.title].reduce((n, c) => n + c.charCodeAt(0), 0) % INKS.length];
    const total = d.blocks.reduce((n, k) => n + sentences(k.text).length, 0);
    w.append(el('b', '', d.title), el('small', '', `${new Date(d.added).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}, ${total > 1 ? Math.round(d.pos / (total - 1) * 100) : 0}% read`));
    o.append(cover, w); o.onclick = () => { if (doc.id !== d.id) { savePos(); show(d); } view('reading'); };
    x.setAttribute('aria-label', 'Remove ' + d.title); x.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 4h8l1 2h4v2H3V6h4zM5 9h14l-1 12H6z"/></svg>';
    x.onclick = async () => { if (x.dataset.sure) { await store('delete', d.id); if (doc.id === d.id) show({ ...WELCOME }); shelf(); } else { x.dataset.sure = 1; x.textContent = 'Sure?'; } };
    li.append(o, x); return li;
  }));
}
// ---- two screens: home and reading; the phone's back button moves between them ----
function draw() {
  const r = location.hash === '#reading';
  $('read').hidden = !r; $('home').hidden = r;
  if (r) { userScrolled = 0; go(cur, true); warm(); } else { savePos(); shelf(); card(); }
}
function view(v) { if (v === 'reading' && location.hash !== '#reading') location.hash = 'reading'; draw(); }
addEventListener('hashchange', draw);
$('openlib').onclick = () => { location.hash = 'home'; draw(); };
function card() {
  $('ctitle').textContent = doc.title; $('cwhat').textContent = doc.id === 'welcome' ? 'New here? Start with' : cur ? 'Carry on with' : 'Ready to read';
  $('cbar').style.width = units.length > 1 ? cur / (units.length - 1) * 100 + '%' : 0;
}
$('ctitle').onclick = () => view('reading'); $('cplay').onclick = () => playing ? pause() : play();
$('openset').onclick = () => $('dset').showModal();
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => e.target === d && d.close()));

// ---- controls ----
$('play').onclick = () => playing ? pause() : play();
$('back').onclick = () => step(-1); $('fwd').onclick = () => step(1); $('pback').onclick = () => para(-1); $('pfwd').onclick = () => para(1);
$('seek').onchange = e => jump(+e.target.value);
$('seek').oninput = e => { $('bars').style.setProperty('--f', e.target.value / (units.length - 1 || 1) * 100 + '%'); };
$('speed').oninput = e => rate(+e.target.value); $('slower').onclick = () => rate(set.rate - 0.1); $('faster').onclick = () => rate(set.rate + 0.1);
$('text').onclick = e => { const s = e.target.closest('span[data-i]'); if (s && !String(getSelection())) { jump(+s.dataset.i); play(); } };
$('v-' + set.voice).checked = true; $('cites').checked = set.cites; $('refs').checked = set.refs;
document.querySelectorAll('[name=voice]').forEach(r => r.onchange = () => { set.voice = r.value; saveSet(); audio.pause(); clearAudio(); pace = 0; told = false; if (playing) sound(); });
$('cites').onchange = e => { set.cites = e.target.checked; saveSet(); audio.pause(); clearAudio(); refs(); if (playing) sound(); };
const sky = on => useWeather(on, ok => { $('wx').checked = weatherOn(); if (!ok) $('wxmsg').textContent = 'Your location was not available. Allow location for this app in your browser settings, then try again.'; if (!ok && !$('dset').open) note($('wxmsg').textContent); });
$('wx').checked = weatherOn(); $('wx').onchange = e => sky(e.target.checked); $('askweather').onclick = () => sky(true);
$('refs').onchange = e => { set.refs = e.target.checked; saveSet(); refs(); };
addEventListener('keydown', e => {
  if (e.target.matches('input,textarea,button') || document.querySelector('dialog[open]')) return;
  const k = { ' ': () => playing ? pause() : play(), ArrowLeft: () => step(-1), ArrowRight: () => step(1) }[e.key]; if (k) { e.preventDefault(); k(); }
});
if ('mediaSession' in navigator) for (const [a, f] of [['play', play], ['pause', pause], ['previoustrack', () => step(-1)], ['nexttrack', () => step(1)]]) try { navigator.mediaSession.setActionHandler(a, f); } catch { }

rate(set.rate);
const last = set.last; show({ ...WELCOME }); draw();
if (last && last !== "welcome") store("get", last).then(d => d && doc.id === "welcome" && !playing && (show(d), draw()));
