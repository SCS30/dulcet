// Turns a PDF, a web page or plain text into headings and paragraphs, then into speakable sentences.
const REFS = /^(\d+\.?\s*)?(references|bibliography|notes and references|references and notes|literature cited|works cited)\s*:?$/i;
const HEADS = /^(\d+(\.\d+)*\.?\s*)?(abstract|introduction|background|results|discussion|results and discussion|methods|methodology|experimental|experimental section|conclusions?|acknowledge?ments|references|summary|supporting information|appendix.*)$/i;
const tidy = s => s.replace(/[ﬀ-ﬆ]/g, c => c.normalize('NFKC')).replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
const mode = (list, weight) => { const m = new Map(); for (const x of list) { const [k, w] = weight(x); m.set(k, (m.get(k) || 0) + w); } return [...m].sort((a, b) => b[1] - a[1])[0]?.[0]; };

export async function fromPdf(buf, tick = () => {}) {
  const pdfjs = await import('./lib/pdf.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('lib/pdf.worker.js', import.meta.url).href;
  const task = pdfjs.getDocument({ data: buf, isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise, lines = [];
  const meta = (await pdf.getMetadata().catch(() => null))?.info?.Title;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p), H = page.getViewport({ scale: 1 }).height, [, y00] = page.view;
    pageLines((await page.getTextContent()).items, p, H, y00, lines);
    page.cleanup(); tick(p / pdf.numPages);
  }
  const pages = pdf.numPages; await task.destroy();
  if (lines.reduce((a, l) => a + l.text.length, 0) < 20 * Math.min(pages, 5))
    throw new Error('This PDF is a scan: it holds pictures of pages and no text to read out. Run it through a text recognition (OCR) tool first, then open the result.');
  const blocks = toBlocks(lines, pages);
  const big = lines.filter(l => l.page === 1).reduce((a, l) => Math.max(a, l.text.length > 7 ? l.size : 0), 0);
  const guess = lines.filter(l => l.page === 1 && l.size > big * 0.97).slice(0, 4).map(l => l.text).join(' ');
  return { title: tidy(meta && !/\.(docx?|dvi|tex|indd|pdf)|^untitled|^microsoft|^\W*$/i.test(meta) && meta.length > 7 ? meta : guess).slice(0, 160), blocks };
}

function pageLines(items, page, H, y00, out) {
  let L = null;
  const flush = () => {
    if (!L) return;
    L.size = mode(L.runs, r => [r.size, r.str.length]); L.text = tidy(L.raw);
    if (L.text) out.push(L); L = null;
  };
  for (const it of items) {
    if (it.str === undefined) continue;
    const [a, b, c, d, x, y] = it.transform, size = Math.round(Math.hypot(c, d) * 10) / 10;
    if (Math.abs(b) > Math.abs(a) * 0.2) continue; // sideways stamps and axis labels
    if (!it.str.trim()) { if (L && it.str) L.raw += ' '; continue; }
    const main = L && Math.max(...L.runs.map(r => r.size));
    if (L && (Math.abs(y - L.y) > 0.62 * Math.max(main, size) || x < L.x1 - 1.5 * main || x > L.x1 + 4 * main)) flush();
    if (!L) L = { page, y, x0: x, x1: x, raw: '', runs: [], fromTop: (H - (y - y00)) / H };
    else if (size > main * 1.2) L.y = y;
    const gap = x - L.x1, ref = Math.max(main || 0, size);
    let s = it.str;
    // A small raised number straight after a word is a citation mark, not part of the word.
    if (L.raw && size < ref * 0.82 && y > L.y + ref * 0.18 && /^[\d,\s–-]+$/.test(s) && /\d/.test(s) && !/^\s*[-–]/.test(s) && /[a-z)\].,;:”"]$/.test(L.raw)) s = ` [${s.trim()}]`;
    else if (gap > 0.16 * ref && !/\s$/.test(L.raw)) L.raw += ' ';
    L.raw += s; L.x1 = x + it.width; L.runs.push({ size, str: it.str });
  }
  flush();
}

function toBlocks(lines, pages) {
  const body = mode(lines, l => [l.size, l.text.length]);
  // Running headers, footers and page numbers: same words near the edge of several pages.
  const edge = l => l.fromTop < 0.1 || l.fromTop > 0.9, key = l => l.text.replace(/\d+/g, '#').toLowerCase(), seen = new Map();
  for (const l of lines) if (edge(l)) { const k = key(l); seen.set(k, (seen.get(k) || new Set()).add(l.page)); }
  lines = lines.filter(l => !(edge(l) && (/^(page\s*)?[\divxlc]+(\s*(of|\/)\s*\d+)?$/i.test(l.text) || (pages > 1 && seen.get(key(l)).size >= Math.min(3, pages)))));
  const vocab = new Set(), hyph = new Set();
  lines.forEach((l, i) => { // word halves at a line break are not counted as words
    const t = l.text.toLowerCase().replace(/[\p{L}-]+-$/u, ''), u = /\p{L}-$/u.test(lines[i - 1]?.text || '') ? t.replace(/^[\p{L}-]+/u, '') : t;
    for (const w of u.match(/[\p{L}]+(-[\p{L}]+)*/gu) || []) (w.includes('-') ? hyph : vocab).add(w);
  });
  const glue = (a, b) => {
    const m = a.match(/([\p{L}]+)-$/u), n = b.match(/^[\p{Ll}]+/u);
    if (!m || !n) return /[-–/]$/.test(a) ? a + b : a + ' ' + b;
    const x = m[1].toLowerCase(), y = n[0];
    const split = hyph.has(x + '-' + y) || (!vocab.has(x + y) && vocab.has(x) && vocab.has(y) && x.length > 2 && y.length > 3);
    return (split ? a : a.slice(0, -1)) + b;
  };
  const gaps = []; lines.forEach((l, i) => { const p = lines[i - 1]; if (p && p.page === l.page && p.size === body && l.size === body && p.y > l.y) gaps.push(Math.round((p.y - l.y) * 2) / 2); });
  const lead = mode(gaps, g => [g, 1]) || body * 1.2, out = []; let B = null, P = null;
  const ends = s => /[.!?:]["”’)\]]*(\s*\[[\d,\s–-]+\])?$/.test(s);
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
      const prev = kept.slice(-4).reverse().find(k => k.k === 'p' && Math.abs(k.size - body) < 0.5);
      if (prev && !ends(prev.text)) { prev.text = glue(prev.text, b.text); continue; }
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
  for (const [a, b] of SAY) text = text.replace(a, b);
  return text.replace(/\s+/g, ' ').trim();
}
