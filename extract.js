// Turns a PDF, a web page or plain text into headings and paragraphs, then into speakable sentences.
const REFS = /^(\d+\.?\s*)?(references|bibliography|notes and references|references and notes|literature cited|works cited)\s*:?$/i;
const HEADS = /^(\d+(\.\d+)*\.?\s*)?(abstract|introduction|background|results|discussion|results and discussion|methods|methodology|experimental|experimental section|conclusions?|acknowledge?ments|references|summary|supporting information|appendix.*)$/i;
const tidy = s => s.replace(/[ﬀ-ﬆ]/g, c => c.normalize('NFKC')).replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
const mode = (list, weight) => { const m = new Map(); for (const x of list) { const [k, w] = weight(x); m.set(k, (m.get(k) || 0) + w); } return [...m].sort((a, b) => b[1] - a[1])[0]?.[0]; };

const median = a => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };

export async function fromPdf(buf, tick = () => {}) {
  const pdfjs = await import('./lib/pdf.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('lib/pdf.worker.js', import.meta.url).href;
  const task = pdfjs.getDocument({ data: buf, isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise, raw = [];
  const meta = (await pdf.getMetadata().catch(() => null))?.info?.Title;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p), H = page.getViewport({ scale: 1 }).height, y00 = page.view[1], words = [];
    for (const it of (await page.getTextContent()).items) {
      if (it.str === undefined) continue;
      const [a, b, c, d, x, y] = it.transform;
      if (Math.abs(b) > Math.abs(a) * 0.2) continue; // sideways stamps and axis labels
      words.push({ s: it.str, x, y, w: it.width, size: Math.round(Math.hypot(c, d) * 10) / 10 });
    }
    raw.push({ p, H, y00, words }); page.cleanup(); tick(p / pdf.numPages);
  }
  const pages = pdf.numPages; await task.destroy();
  const all = raw.flatMap(r => r.words.filter(w => w.s.trim()));
  if (all.reduce((n, w) => n + w.s.length, 0) < 20 * Math.min(pages, 5))
    throw new Error('This PDF is a scan: it holds pictures of pages and no text to read out. Run it through a text recognition (OCR) tool first, then open the result.');
  const sample = all.map(w => w.s).join('').replace(/[\s\d\p{P}\p{S}]/gu, ''), good = (sample.match(/[\p{Script=Latin}\p{Script=Greek}]/gu) || []).length;
  if (good < sample.length * 0.6) throw new Error('The text inside this PDF is scrambled: it looks right on the page, but its letters are stored as the wrong characters, so it cannot be read aloud. Text recognition (OCR) would fix it, or try another copy.');
  // ---- first look: what kind of PDF is this? ----
  // Typeset files use a few exact sizes. In a scanned book each word was measured by eye, so sizes and heights wobble.
  const share = new Map(); let total = 0; for (const w of all) { share.set(w.size, (share.get(w.size) || 0) + w.s.length); total += w.s.length; }
  const scan = [...share.values()].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0) < total * 0.5, lines = [];
  for (const r of raw) {
    let L = pageLines(r.words, r);
    if (jumbled(L)) L = byPosition(r);
    lines.push(...L);
  }
  const blocks = scan ? scanBlocks(lines, pages) : toBlocks(lines, pages);
  const big = lines.filter(l => l.page === 1).reduce((a, l) => Math.max(a, l.text.length > 7 ? l.size : 0), 0);
  const guess = lines.filter(l => l.page === 1 && l.size > big * 0.97).slice(0, 4).map(l => l.text).join(' ');
  // In a book, begin at the first chapter and leave the title pages and contents for anyone who scrolls up.
  const start = pages > 40 ? Math.max(0, blocks.findIndex((b, i) => b.k === 'h' && /^(chapter|prologue|part|book|introduction|1\b|I\b)/i.test(b.text) && blocks.slice(i + 1, i + 6).some(q => q.k === 'p' && q.text.length > 250))) : 0;
  return { start, title: tidy(meta && !/\.(docx?|dvi|tex|indd|pdf)|^untitled|^microsoft|^\W*$/i.test(meta) && meta.length > 7 ? meta : scan ? '' : guess).slice(0, 160), blocks };
}

function pageLines(words, { p, H, y00 }) {
  const out = []; let L = null;
  const flush = () => {
    if (!L) return;
    L.size = mode(L.runs, r => [r.size, r.str.length]); L.mid = median(L.runs.flatMap(r => Array(r.str.length).fill(r.size))); L.text = tidy(L.raw);
    if (L.text) out.push(L); L = null;
  };
  for (const { s: str, x, y, w, size } of words) {
    if (!str.trim()) { if (L && str) L.raw += ' '; continue; }
    const main = L && Math.max(...L.runs.map(r => r.size));
    if (L && (Math.abs(y - L.y) > 0.62 * Math.max(main, size) || x < L.x1 - 1.5 * main || x > L.x1 + 4 * main)) flush();
    if (!L) L = { page: p, y, x0: x, x1: x, raw: '', runs: [], fromTop: (H - (y - y00)) / H };
    else if (size > main * 1.2) L.y = y;
    const gap = x - L.x1, ref = Math.max(main || 0, size);
    let s = str;
    // A small raised number straight after a word is a citation mark, not part of the word.
    if (L.raw && size < ref * 0.82 && y > L.y + ref * 0.18 && /^[\d,\s–-]+$/.test(s) && /\d/.test(s) && !/^\s*[-–]/.test(s) && /[a-z)\].,;:”"]$/.test(L.raw)) s = ` [${s.trim()}]`;
    else if (gap > 0.16 * ref && !/\s$/.test(L.raw)) L.raw += ' ';
    L.raw += s; L.x1 = x + w; L.runs.push({ size, str });
  }
  flush();
  return out;
}

// In good order, a line in the same column is always below the one before it.
function jumbled(L) {
  let bad = 0, n = 0;
  for (let i = 1; i < L.length; i++) { const a = L[i - 1], b = L[i], over = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0); if (over > 0.3 * Math.min(a.x1 - a.x0, b.x1 - b.x0)) { n++; if (b.y > a.y + 0.3 * a.size) bad++; } }
  const short = L.filter(l => l.runs.length === 1 && l.text.length < 12).length;
  return L.length > 5 && (bad > Math.max(3, n * 0.2) || (short > L.length * 0.75 && L.length > 40 && bad > 2));
}
// Rebuilds a page from where the words sit: find the gutters between columns, then read each part downwards.
function byPosition(r) {
  const W = r.words.filter(w => w.s.trim()), size = median(W.map(w => w.size)) || 10, order = [];
  const cut = (list, along) => { // split wherever a clear empty strip runs right across
    const lo = along === 'x' ? w => w.x : w => w.y - 0.25 * w.size, hi = along === 'x' ? w => w.x + w.w : w => w.y + 0.75 * w.size;
    const s = [...list].sort((a, b) => lo(a) - lo(b)), parts = [[]]; let end = -Infinity;
    for (const w of s) { if (lo(w) > end + (along === 'x' ? 1.1 : 0.45) * size && parts.at(-1).length) parts.push([]); parts.at(-1).push(w); end = Math.max(end, hi(w)); }
    return along === 'x' ? parts : parts.reverse();
  };
  const walk = (list, depth) => {
    const cols = cut(list, 'x').filter(c => c.length); // a real column holds several lines
    if (cols.length > 1 && cols.every(c => c.length > 8 && new Set(c.map(w => Math.round(w.y / size))).size > 2) && depth < 8) return cols.forEach(c => walk(c, depth + 1));
    const rows = cut(list, 'y'); if (rows.length > 1 && depth < 8) return rows.forEach(c => walk(c, depth + 1));
    const left = [...list].sort((a, b) => b.y - a.y);
    while (left.length) { const y = left[0].y, line = []; for (let i = 0; i < left.length;) Math.abs(left[i].y - y) < 0.5 * size ? line.push(...left.splice(i, 1)) : i++; order.push(...line.sort((a, b) => a.x - b.x)); }
  };
  walk(W, 0);
  return pageLines(order, r);
}

const toRoman = n => [[100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']].reduce((s, [v, c]) => { while (n >= v) { s += c; n -= v; } return s; }, '');
function roman(t) { for (let n = 1; n < 200; n++) if (toRoman(n) === t.toUpperCase()) return n; return /^\d+$/.test(t) ? +t : 0; }
const ends = s => /[.!?:]["”’)\]]*(\s*\[[\d,\s–-]+\])?$/.test(s);
// Joins words split over two lines, keeping hyphens that belong ("palladium-catalysed").
function joiner(lines) {
  const vocab = new Set(), hyph = new Set();
  lines.forEach((l, i) => { // word halves at a line break are not counted as words
    const t = l.text.toLowerCase().replace(/[\p{L}-]+-$/u, ''), u = /\p{L}-$/u.test(lines[i - 1]?.text || '') ? t.replace(/^[\p{L}-]+/u, '') : t;
    for (const w of u.match(/[\p{L}]+(-[\p{L}]+)*/gu) || []) (w.includes('-') ? hyph : vocab).add(w);
  });
  return (a, b) => {
    const m = a.match(/([\p{L}]+)-$/u), n = b.match(/^[\p{Ll}]+/u);
    if (!m || !n) return /[-–/]$/.test(a) ? a + b : a + ' ' + b;
    const x = m[1].toLowerCase(), y = n[0];
    const split = hyph.has(x + '-' + y) || (!vocab.has(x + y) && vocab.has(x) && vocab.has(y) && x.length > 2 && y.length > 3);
    return (split ? a : a.slice(0, -1)) + b;
  };
}

// ---- scanned books: judge by position and shape, not by exact sizes ----
function scanBlocks(lines, pages) {
  const by = new Map(); for (const l of lines) by.set(l.page, [...(by.get(l.page) || []), l]);
  const body = median(lines.filter(l => l.text.length > 30).map(l => l.mid)) || median(lines.map(l => l.mid));
  const key = l => l.text.toLowerCase().replace(/[^a-z]/g, ''), caps = t => { const c = t.replace(/[^\p{L}]/gu, ''); return c.length > 2 && c.replace(/[^\p{Lu}]/gu, '').length > c.length * 0.8; };
  const tops = new Map(); for (const L of by.values()) for (const l of L.slice(0, 2)) if (key(l).length > 3) tops.set(key(l), (tops.get(key(l)) || 0) + 1);
  const near = (a, b) => { if (Math.abs(a.length - b.length) > 3) return false; let i = 0, j = 0; while (i < a.length && a[i] === b[i]) i++; while (j < a.length - i && a.at(-1 - j) === b.at(-1 - j)) j++; return Math.max(a.length, b.length) - i - j <= Math.max(2, a.length * 0.2); };
  const heads = [...tops].filter(([, n]) => n > 1).map(([k]) => k);
  const kept = [];
  for (const L of by.values()) {
    const P = L.filter(l => l.mid > body * 0.62 || l.text.length > 12); // specks of dirt read as letters
    const folio = l => l && l.text.replace(/\s/g, '').length < 9 && (l.text.match(/\p{L}/gu) || []).length < 3 && (l.fromTop > 0.8 || l.fromTop < 0.15);
    while (folio(P.at(-1))) P.pop();
    if (folio(P[0])) P.shift();
    const header = l => l && l.fromTop < 0.2 && l.text.length < 70 && P.length > 2 && heads.some(h => near(h, key(l)) || (key(l).length > 8 && h.length > 8 && (h.includes(key(l)) || key(l).includes(h))));
    if (header(P[0])) P.shift(); else if (header(P[1])) P.splice(0, P[0].text.length < 12 ? 2 : 0) && P.length && header(P[1]) && P.splice(1, 1);
    // A large first letter is put back on the front of its line.
    for (let i = 0; i < P.length - 1; i++) if (/^[“"'‘]?\p{Lu}{1,12}$/u.test(P[i].text) && P[i].mid > body * (P[i].text.length > 4 ? 1.05 : 1.45) && P[i + 1].x0 > P[i].x0 + body && P[i + 1].text.length > 20 && Math.abs(P[i + 1].y - P[i].y) < Math.max(P[i].mid * 2.6, body * 3)) {
      const c = P[i].text.replace(/(\p{Lu})(\p{Lu}+)$/u, (_, a, b) => a + b.toLowerCase()), n = P[i + 1], solo = c.replace(/[^\p{L}]/gu, '').length === 1;
      P[i + 1] = { ...n, x0: P[i].x0, text: c + (solo && !/^[IAO]$/.test(c.at(-1)) ? '' : ' ') + n.text.replace(/^\p{Lu}{2,}\b/u, w => w.length > 5 ? w[0] + w.slice(1).toLowerCase() : w.toLowerCase()), drop: true }; P.splice(i, 1);
    }
    const long = P.filter(l => l.text.length > 30), left = median(long.map(l => l.x0)), right = median(long.map(l => l.x1));
    const g = []; P.forEach((l, i) => i && P[i - 1].y > l.y && g.push(P[i - 1].y - l.y)); const lead = median(g) || body * 1.6;
    P.forEach((l, i) => kept.push({ ...l, left, right, lead, first: i === 0, few: long.length < 4 }));
  }
  const glue = joiner(kept), out = []; let B = null, Q = null;
  for (const l of kept) {
    const mid = Math.abs((l.x0 + l.x1) / 2 - (l.left + l.right) / 2) < (l.right - l.left) * 0.08, narrow = l.x0 > l.left + 2 * body && l.x1 < l.right - 2 * body;
    const h = l.text.length < 70 && !/[,;]$/.test(l.text) && (/^(chapter|part|book)\s+[\divxlc]+\b/i.test(l.text) || HEADS.test(l.text) || (caps(l.text) && (mid || l.mid > body * 1.2 || narrow)) || (l.mid > body * 1.45 && mid && narrow));
    let fresh = !B || h || B.h;
    if (!fresh) {
      const gap = Q.y - l.y;
      if (l.first) fresh = ends(Q.text) && (l.x0 > l.left + 0.9 * body || Q.x1 < Q.right - 3 * body);
      else fresh = gap > l.lead * 1.55 || l.few || (l.x0 > l.left + 0.9 * body && !l.drop && !Q.drop && (ends(Q.text) || Q.x1 < Q.right - 3 * body) && Q.x0 < l.x0 - 0.5 * body);
    }
    // A chapter title that runs over two lines is one title.
    if (h && B?.h && B.page === l.page && !l.first && caps(l.text) && caps(B.text) && !/^(chapter|part|book)\b.{0,12}$/i.test(B.text) && Q.y - l.y < l.lead * 1.6 && !l.few) fresh = false;
    if (fresh) out.push(B = { text: l.text, page: l.page, h }); else B.text = glue(B.text, l.text);
    Q = l;
  }
  const fix = t => t.replace(/([\p{L}])\s*['’]11\b/gu, "$1'll").replace(/\b(I|[Yy]ou|[Hh]e|[Ss]he|[Ww]e|[Tt]hey|[Ii]t|[Tt]hat|[Tt]here|[Ww]ho)\s*['’]\s*[1lI]{1,2}(?=\s)/g, "$1'll").replace(/([\p{L}])\s+(['’](?:ll|s|m|ve|re|d|t)\b)/gu, '$1$2').replace(/\s+([,;.!?])(?=\s|$)/g, '$1').replace(/[«»■•¦^*~|\\_]+/g, ' ').replace(/([“‘])\s+/g, '$1').replace(/\s+/g, ' ').trim();
  // Old type often makes "XVII" look like "XYII": chapters are counted, and a numeral that cannot be right is replaced.
  let ch = 0;
  for (const b of out) {
    const m = b.h && b.text.match(/^CHAPTER\W+(.{1,12})$/); if (!m || / \w{4}/.test(m[1])) continue;
    const v = roman(m[1].replace(/[^A-Z\d]/g, '')); ch = v && (!ch || (v > ch && v < ch + 4)) ? v : ch + 1; if (ch > 0) b.text = 'CHAPTER ' + toRoman(ch);
  }
  return markRefs(out.map(b => ({ k: b.h ? 'h' : 'p', text: fix(b.text), page: b.page })).filter(b => {
    const n = (b.text.match(/\p{L}/gu) || []).length, w = b.text.split(' ');
    return n > 2 && (w.some(x => x.replace(/[^\p{L}]/gu, '').length > 2) || /[.!?]/.test(b.text)) && n / b.text.replace(/\s/g, '').length > 0.55 && !(w.length > 2 && w.filter(x => x.replace(/[^\p{L}\d]/gu, '').length < 2).length > w.length * 0.5); // smudges and stamps
  }));
}

function toBlocks(lines, pages) {
  const body = mode(lines, l => [l.size, l.text.length]);
  // Running headers, footers and page numbers: same words near the edge of several pages.
  const edge = l => l.fromTop < 0.1 || l.fromTop > 0.9, key = l => l.text.replace(/\d+/g, '#').toLowerCase(), seen = new Map();
  for (const l of lines) if (edge(l)) { const k = key(l); seen.set(k, (seen.get(k) || new Set()).add(l.page)); }
  lines = lines.filter(l => !(edge(l) && (/^(page\s*)?[\divxlc]+(\s*(of|\/)\s*\d+)?$/i.test(l.text) || (pages > 1 && seen.get(key(l)).size >= Math.min(3, pages)))));
  const glue = joiner(lines);
  const gaps = []; lines.forEach((l, i) => { const p = lines[i - 1]; if (p && p.page === l.page && p.size === body && l.size === body && p.y > l.y) gaps.push(Math.round((p.y - l.y) * 2) / 2); });
  const lead = mode(gaps, g => [g, 1]) || body * 1.2, out = []; let B = null, P = null;
  for (const l of lines) {
    let fresh = !B;
    if (B) {
      const g = P.y - l.y, jump = l.page !== P.page || g < -1 || g > lead * 6, scale = Math.max(1, l.size / body);
      const head = HEADS.test(l.text) || HEADS.test(P.text);
      if (Math.abs(l.size - P.size) > body * 0.08 || head) fresh = true;
      else if (jump) fresh = ends(P.text);
      else fresh = g > lead * scale * 1.45 || (l.x0 > P.x0 + 0.7 * l.size && l.x0 < P.x0 + 4 * l.size && ends(P.text)) || (g < 1 && l.x0 > P.x1 + l.size);
    }
    if (fresh) out.push(B = { text: l.text, size: l.size, page: l.page }); else B.text = glue(B.text, l.text);
    P = l;
  }
  // A paragraph cut in two by a figure or footnote is put back together.
  const kept = [];
  for (const b of out) {
    const letters = (b.text.match(/\p{L}/gu) || []).length;
    if (letters < 2 || letters / b.text.replace(/\s/g, '').length < 0.4) continue; // tables of numbers, equations
    if (b.size < body * 0.72 && b.text.length < 40) continue; // labels inside figures
    if (/^\p{Ll}/u.test(b.text) && Math.abs(b.size - body) < 0.5) {
      // Only captions, headings and notes may be stepped over; never another paragraph of the text itself.
      const prev = kept.slice(-4).reverse().find(k => Math.abs(k.size - body) < 0.5);
      if (prev?.k === 'p' && !ends(prev.text)) { prev.text = glue(prev.text, b.text); continue; }
    }
    const h = HEADS.test(b.text) || (b.text.length < 140 && (b.size > body * 1.12 || (/^\d+(\.\d+)*\.?\s+\p{Lu}/u.test(b.text) && b.text.length < 80 && !/[.,;]$/.test(b.text))));
    kept.push({ k: h ? 'h' : 'p', text: b.text, size: b.size, page: b.page });
  }
  return markRefs(kept.map(({ k, text, page }) => ({ k, text, page })));
}

function markRefs(blocks) {
  let on = false;
  for (const b of blocks) {
    if (REFS.test(b.text)) on = true;
    else if (on && b.k === 'h' && /^(\w\.?\s+)?(append|suppl|support)/i.test(b.text)) on = false;
    if (on) b.ref = true;
  }
  return blocks;
}

export function fromHtml(html, name = '') {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = tidy(doc.querySelector('meta[property="og:title"]')?.content || doc.title || doc.querySelector('h1')?.textContent || name);
  doc.querySelectorAll('script,style,noscript,template,svg,nav,aside,footer,form,button,select,iframe,dialog,figure picture,[hidden],[aria-hidden=true],[role=navigation],[role=banner],[role=complementary]').forEach(e => e.remove());
  doc.querySelectorAll('sup').forEach(e => { if (/^\s*\[?[\d,\s–-]+\]?\s*$/.test(e.textContent) && e.querySelector('a')) e.textContent = ` [${e.textContent.replace(/[[\]]/g, '').trim()}]`; });
  doc.querySelectorAll('br').forEach(e => e.replaceWith(' '));
  const main = [...doc.querySelectorAll('article,main,[role=main]')].sort((a, b) => b.textContent.length - a.textContent.length)[0];
  const root = main && main.textContent.length > 400 ? main : doc.body;
  const SEL = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,dd,dt,pre,figcaption,td,div,section', blocks = [];
  for (const e of root.querySelectorAll(SEL)) {
    // Text sitting directly in this element; nested blocks speak for themselves.
    let t = ''; const walk = n => { for (const c of n.childNodes) c.nodeType === 3 ? t += c.data : c.nodeType === 1 && !c.matches(SEL) && walk(c); }; walk(e);
    t = tidy(t); if (!/\p{L}/u.test(t)) continue;
    const links = [...e.querySelectorAll('a')].reduce((n, a) => n + a.textContent.length, 0), h = /^H\d$/.test(e.tagName);
    if (!h && links > t.length * 0.6 && t.length < 200) continue; // menus and link lists
    blocks.push({ k: h ? 'h' : 'p', text: t });
  }
  if (!blocks.length) return fromText(root.textContent, name);
  return { title: title || blocks[0].text.slice(0, 80), blocks: markRefs(blocks) };
}

export function fromText(text, name = '') {
  text = text.replace(/\r\n?/g, '\n');
  const paras = (/\n\s*\n/.test(text) ? text.split(/\n\s*\n/) : text.split('\n')).map(tidy).filter(t => /[\p{L}\d]/u.test(t));
  const blocks = paras.map(t => ({ k: HEADS.test(t) || (t.length < 70 && !/[.!?:;,]["”’)]*$/.test(t) && paras.length > 2) ? 'h' : 'p', text: t }));
  return { title: name || (blocks[0]?.text.slice(0, 80) ?? ''), blocks: markRefs(blocks) };
}

const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('en-GB', { granularity: 'sentence' }) : null;
const ABBR = /(?:\b(?:et al|e\.g|i\.e|cf|ca|vs|viz|Figs?|Eqs?|Refs?|Nos?|Dr|Prof|Mr|Mrs|Ms|St|Sec|Ch|Vol|pp?|approx|equiv|Chem|Soc|Org|Lett|Am|Int|Ed|J)\.|\b\p{Lu}\.)\s*$/u;
export function sentences(text) {
  const raw = seg ? [...seg.segment(text)].map(s => s.segment) : text.match(/[^.!?]+[.!?]*\s*/g) || [text], out = [];
  for (const s of raw) {
    const p = out.at(-1);
    if (p && (ABBR.test(p) || /^[\s\p{Ll}\d,;)\]]/u.test(s) && !/[.!?]["”’)\]]*\s+$/.test(p) || /^\s*\[[\d,\s–-]+\]\s*$/.test(s))) out[out.length - 1] += s; else out.push(s);
  }
  // Very long sentences are split at a comma or space so speech starts quickly.
  return out.flatMap(s => {
    const r = [];
    while (s.length > 260) {
      let i = Math.max(s.lastIndexOf('; ', 240), s.lastIndexOf(', ', 240), s.lastIndexOf(': ', 240));
      if (i < 90) i = s.lastIndexOf(' ', 240); if (i < 1) i = 239;
      r.push(s.slice(0, i + 1)); s = s.slice(i + 1);
    }
    return [...r, s];
  }).filter(s => s.trim());
}

const GREEK = { α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', Δ: 'delta', ε: 'epsilon', η: 'eta', θ: 'theta', κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', π: 'pi', ρ: 'rho', σ: 'sigma', τ: 'tau', φ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega', Ω: 'ohms' };
const SAY = [
  [/https?:\/\/\S+|www\.\S+/g, 'link'], [/\b(doi:\s*)?10\.\d{4,}\/\S+/gi, 'D O I'],
  [/\bet al\./g, 'et al'], [/\be\.g\.,?/g, 'for example,'], [/\bi\.e\.,?/g, 'that is,'], [/\bvs\.?(?=\s)/g, 'versus'], [/\bca\.(?=\s)/g, 'circa'], [/\bcf\.(?=\s)/g, 'compare'],
  [/\bFigs\.(?=\s)/g, 'Figures'], [/\bFig\.(?=\s)/g, 'Figure'], [/\bEqs?\.(?=\s)/g, 'Equation'], [/\bRefs?\.(?=\s)/g, 'Reference'], [/\bequiv\.?(?=[\s,;)]|$)/g, 'equivalents'],
  [/\bmol\s?%/g, 'mole percent'], [/\bkcal\s?mol\s?[-−–⁻]\s?[1¹]/g, 'kilocalories per mole'], [/\bkJ\s?mol\s?[-−–⁻]\s?[1¹]/g, 'kilojoules per mole'], [/\bkcal\/mol/g, 'kilocalories per mole'], [/\bkJ\/mol/g, 'kilojoules per mole'],
  [/(\d)\s?[°◦º]\s?C\b/g, '$1 degrees Celsius'], [/[°º]/g, ' degrees '], [/(\d)\s?mL\b/g, '$1 millilitres'], [/(\d)\s?mmol\b/g, '$1 millimoles'], [/(\d)\s?mg\b/g, '$1 milligrams'], [/(\d)\s?[µμ]L\b/g, '$1 microlitres'], [/(\d)\s?[µμ]m\b/g, '$1 micrometres'], [/(\d)\s?nm\b/g, '$1 nanometres'], [/(\d)\s?h\b/g, '$1 hours'], [/(\d)\s?Å/g, '$1 angstroms'],
  [/(\d)\s?[–−-]\s?(?=\d)/g, '$1 to '], [/(^|\s)[−-](?=\d)/g, '$1minus '], [/±/g, ' plus or minus '], [/×/g, ' times '], [/≥|⩾/g, ' at least '], [/≤|⩽/g, ' at most '], [/≈|∼|~/g, ' about '], [/→/g, ' to '], [/=/g, ' equals '], [/\s<\s/g, ' less than '], [/\s>\s/g, ' greater than '], [/&/g, ' and '],
  [/[α-ωΔΩ]/g, c => ' ' + (GREEK[c] || c) + ' '], [/\s[—–]\s|—/g, ', '], [/["“”*_#|\\^{}<>•·]/g, ' '], [/[()[\]]/g, ', '], [/’/g, "'"], [/(,\s*)+([.,;:!?])/g, '$2'], [/^[\s,;:.]+/, ''], [/\s+([,.;:!?])/g, '$1'],
];
export function speakable(text, skipCites) {
  if (skipCites) text = text.replace(/\s*\[\s*\d+(\s*[,–−-]\s*\d+)*\s*,?\s*\]/g, '');
  text = text.replace(/\b(chapter|part|book|volume|act|scene|section)\s+([IVXLC]+)\b/gi, (a, w, n) => roman(n) ? `${w} ${roman(n)}` : a);
  // Titles set in capitals are read as words, not spelled out.
  if (text.length > 4 && !/\p{Ll}/u.test(text) && (/\s/.test(text.trim()) || text.trim().length > 6)) text = text.toLowerCase().replace(/^\P{L}*\p{L}/u, c => c.toUpperCase());
  for (const [a, b] of SAY) text = text.replace(a, b);
  return text.replace(/\s+/g, ' ').trim();
}
