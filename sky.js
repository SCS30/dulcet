// The sky behind the robin: the real height of the sun, the real phase of the moon and, if you allow it, your weather.
const R = Math.PI / 180, $ = id => document.getElementById(id);
let place = null, weather = null;
try { place = JSON.parse(localStorage.getItem('dulcet-place')); weather = JSON.parse(localStorage.getItem('dulcet-weather')); } catch { }
const spot = () => place || (/London|Belfast|Dublin/.test(Intl.DateTimeFormat().resolvedOptions().timeZone) ? { lat: 54, lon: -2 } : { lat: 45, lon: -new Date().getTimezoneOffset() / 4 });

function sun(t, { lat, lon }) {
  const d = t / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * R, q = 280.459 + 0.98564736 * d;
  const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * R, e = 23.439 * R;
  const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)), dec = Math.asin(Math.sin(e) * Math.sin(l));
  const h = ((((18.697374558 + 24.06570982441908 * d) * 15 + lon) * R - ra) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
  const alt = Math.asin(Math.sin(lat * R) * Math.sin(dec) + Math.cos(lat * R) * Math.cos(dec) * Math.cos(h)) / R;
  const half = Math.acos(Math.max(-1, Math.min(1, (Math.sin(-0.8 * R) - Math.sin(lat * R) * Math.sin(dec)) / (Math.cos(lat * R) * Math.cos(dec))))) || 0.01;
  return { alt, day: (h + half) / (2 * half), night: ((h > 0 ? h : h + 2 * Math.PI) - half) / (2 * Math.PI - 2 * half) }; // 0 to 1 across the day or the night
}
const moonAge = t => (((t - Date.UTC(2000, 0, 6, 18, 14)) / 864e5 / 29.530588853) % 1 + 1) % 1;

// Sun height in degrees, then: top of sky, horizon, sun, far hill, near hill.
const TONES = [[-18, '06131f', '143549', 'ff7a4d', '16394b', '0f2b3a'], [-9, '10223f', '4b5788', 'ff7a4d', '2c4461', '1a364a'], [-4, '2b3d6c', 'e0897c', 'ff6f4a', '66658a', '35526a'], [0, '6b8dc2', 'ffb58c', 'ff8154', 'a78c9e', '557089'], [6, '79bde0', 'ffe0c2', 'ffb06e', 'b0c8cb', '6496a5'], [18, '6fc3e2', 'dff1f6', 'ffc78f', 'a9d3de', '5f9fb3'], [45, '58b7e3', 'd9f0f8', 'ffdc85', 'a5d4e0', '5a9db3']];
const rgb = h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)), mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k), css = c => `rgb(${c.map(Math.round)})`;
function tones(alt) {
  let i = TONES.findIndex(t => t[0] > alt); if (i < 0) return TONES.at(-1).slice(1).map(rgb); if (!i) return TONES[0].slice(1).map(rgb);
  const a = TONES[i - 1], b = TONES[i], k = (alt - a[0]) / (b[0] - a[0]); return a.slice(1).map((h, j) => mix(rgb(h), rgb(b[j + 1]), k));
}
// World Meteorological Organization weather codes, in words, with how each is drawn.
function kind(c) {
  const w = [[0, 'clear skies'], [1, 'mostly clear'], [2, 'some cloud'], [3, 'overcast'], [48, 'fog', 'fog'], [57, 'drizzle', 'rain', 14], [61, 'light rain', 'rain', 22], [63, 'rain', 'rain', 40], [67, 'heavy rain', 'rain', 60], [71, 'light snow', 'snow', 22], [73, 'snow', 'snow', 40], [77, 'heavy snow', 'snow', 60], [80, 'light showers', 'rain', 24], [82, 'showers', 'rain', 46], [86, 'snow showers', 'snow', 36], [99, 'thunderstorms', 'rain', 60]].find(x => c <= x[0]) || [0, 'clear skies'];
  return { words: w[1], fall: w[2], much: w[3] || 0, storm: c >= 95 };
}
const seeded = s => () => (s = (s * 16807) % 2147483647) / 2147483647;
const PUFF = 'M0 24a16 16 0 0 1 28-10a20 20 0 0 1 36 4a13 13 0 0 1 14 16H0Z';

function paint(t = Date.now(), w = weather) {
  const s = sun(t, spot()), k = w && kind(w.code), cover = w ? w.cloud / 100 : 0.25, dull = w ? Math.max(0, cover - 0.45) * 1.3 : 0;
  let [top, low, disc, far, near] = tones(s.alt); const lum = c => (c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11), grey = c => { const l = lum(c) * 0.94; return [l * 0.95, l, l * 1.06]; };
  top = mix(top, grey(low.map((v, i) => (v + top[i]) / 2)), dull * 0.85); low = mix(low, grey(low), dull * 0.8);
  if (k?.fall === 'fog') { const f = mix(low, grey(low), 0.8); top = mix(top, f, 0.6); far = mix(far, f, 0.7); near = mix(near, f, 0.35); }
  if (k?.fall === 'snow' || (w?.temp <= 0 && w?.snow)) { const n = s.alt > -4 ? [246, 251, 255] : [150, 176, 196]; far = mix(far, n, 0.8); near = mix(near, n, 0.62); }
  const st = document.documentElement.style, dark = lum(top) < 105;
  for (const [n, c] of [['--sky1', top], ['--sky2', low], ['--sun', disc], ['--h1', far], ['--h2', near]]) st.setProperty(n, css(c));
  st.setProperty('--onsky', dark ? '#fff' : '#0d2a38'); st.setProperty('--cloud', css(mix(low, dark ? low.map(v => v * 1.35 + 24) : [255, 255, 255], dull > 0.3 ? 0.4 : 0.75)));
  for (const g of document.querySelectorAll('.air')) draw(g, +g.dataset.w, +g.dataset.h, s, k, cover, dark, t);
  const hr = new Date(t).getHours(), hi = hr < 5 ? 'Still up?' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  $('greet').textContent = w ? `${hi}${hi.endsWith('?') ? '' : '.'} ${Math.round(w.temp)}° and ${k.words}` : hi;
  $('askweather').hidden = !!place;
}
function draw(g, W, H, s, k, cover, dark, t) {
  const big = H > 200, rnd = seeded(7), out = [], sky = Math.min(1, Math.max(0, (-s.alt - 3) / 9)) * (1 - Math.min(1, cover * 1.05));
  if (sky > 0.03) { const from = big ? -500 : -1300, to = big ? 900 : W; for (let i = 0; i < (big ? 130 : 110); i++) { const x = from + rnd() * (to - from), y = rnd() * H * 0.62, r = 0.5 + rnd() * 1.1; out.push(`<circle ${i % 5 ? '' : 'class="twinkle" style="animation-delay:-' + (rnd() * 5).toFixed(1) + 's"'} cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(1)}" fill="#fff" opacity="${(sky * (0.4 + rnd() * 0.6)).toFixed(2)}"/>`); } }
  const veil = 1 - Math.max(0, cover - 0.75) * 2.6;
  if (s.alt > -7) { // the sun crosses from left to right; in December it stays low, as it should
    const r = big ? Math.max(56, 98 - Math.max(0, s.alt) * 1.1) : 44, f = Math.min(1.05, Math.max(-0.05, s.day)), x = big ? 96 + 260 * f : 262 + 104 * f, y = big ? 238 - Math.min(150, s.alt * (s.alt < 0 ? 17 : 3.4)) : 72 - Math.min(26, s.alt * (s.alt < 0 ? 9 : 0.7));
    out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="var(--sun)" opacity="${Math.max(0.35, veil).toFixed(2)}"/>`);
  } else {
    const a = moonAge(t), r = big ? 52 : 30, x = big ? 222 + 118 * Math.min(1, Math.max(0, s.night)) : 262 + 100 * Math.min(1, Math.max(0, s.night)), y = big ? 104 + Math.abs(s.night - 0.5) * 70 : 40;
    const c = Math.cos(2 * Math.PI * a), wax = a < 0.5, rx = Math.abs(c) * r; // the lit part: a half circle plus or minus a half ellipse
    const lit = `M0 ${-r}A${r} ${r} 0 0 ${wax ? 1 : 0} 0 ${r}A${rx.toFixed(2)} ${r} 0 0 ${(c > 0) === wax ? 0 : 1} 0 ${-r}Z`;
    out.push(`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(-18)" opacity="${Math.max(0.3, veil).toFixed(2)}"><circle r="${r}" fill="#fff" opacity=".09"/><path d="${lit}" fill="#fff0dc"/></g>`);
  }
  const n = Math.round(cover * (big ? 11 : 9)) + (cover > 0.08 ? 1 : 0), cl = seeded(23);
  for (let i = 0; i < n; i++) { const z = (big ? 0.8 : 0.45) + cl() * (big ? 0.9 : 0.4), x = big ? [330, 14, 210, -170, 470, -60, 120, 390, 620, -330, 270, 540][i] : W - 60 - ((i * 137) % 900), y = big ? [84, 156, 40, 90, 130, 60, 96, 24, 70, 140, 128, 30][i] : 8 + cl() * 34; out.push(`<path class="drift" style="animation-duration:${(70 + cl() * 60).toFixed(0)}s;animation-delay:-${(cl() * 60).toFixed(0)}s" d="${PUFF}" transform="translate(${x} ${y}) scale(${z.toFixed(2)})" fill="var(--cloud)" opacity="${(0.55 + cl() * 0.4).toFixed(2)}"/>`.replace(/<path class="drift" style="([^"]*)" d="([^"]*)" transform="([^"]*)"/, '<g class="drift" style="$1"><path d="$2" transform="$3"') + '</g>'); }
  g.innerHTML = out.join('');
  const front = g.parentNode.querySelector('.fall'); if (!front) return;
  if (!k?.fall || k.fall === 'fog') { front.innerHTML = k?.fall === 'fog' ? `<g fill="var(--sky2)" opacity=".42"><rect class="drift" x="-1500" y="${H * 0.7}" width="3400" height="${H * 0.12}" rx="20"/><rect class="drift" style="animation-delay:-30s" x="-1500" y="${H * 0.84}" width="3400" height="${H * 0.07}" rx="16"/></g>` : ''; return; }
  const f = seeded(41), from = big ? -500 : -1300, span = (big ? 1400 : 1700), one = [], snow = k.fall === 'snow';
  for (let i = 0; i < k.much * (big ? 3 : 3.5); i++) { const x = from + f() * span, y = f() * H; one.push(snow ? `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(1 + f() * 2).toFixed(1)}"/>` : `<path d="M${x.toFixed(0)} ${y.toFixed(0)}l-3 ${big ? 13 : 9}"/>`); }
  const layer = one.join('');
  front.innerHTML = `<g class="${snow ? 'snowing' : 'raining'}" style="--fall:${H}px" ${snow ? 'fill="#fff" opacity=".9"' : `stroke="${dark ? '#bfe0ee' : '#3f7f98'}" stroke-width="1.6" stroke-linecap="round" opacity=".55"`}><g transform="translate(0 ${-H})">${layer}</g><g>${layer}</g></g>`;
}

// Your position is rounded to about 10 km before it is sent to the forecast service, and is kept only on this device.
async function fetchWeather() {
  if (!place) return;
  if (!weather || Date.now() - weather.at > 15 * 6e4) try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,weather_code,cloud_cover,snow_depth`), c = (await r.json()).current;
    weather = { at: Date.now(), temp: c.temperature_2m, code: c.weather_code, cloud: c.cloud_cover, snow: c.snow_depth > 0.01 };
    localStorage.setItem('dulcet-weather', JSON.stringify(weather));
  } catch { if (weather && Date.now() - weather.at > 3 * 36e5) weather = null; }
  paint();
}
export function useWeather(on, done = () => { }) {
  if (!on) { place = weather = null; try { localStorage.removeItem('dulcet-place'); localStorage.removeItem('dulcet-weather'); } catch { } paint(); return done(true); }
  if (!navigator.geolocation) return done(false);
  navigator.geolocation.getCurrentPosition(p => {
    place = { lat: Math.round(p.coords.latitude * 10) / 10, lon: Math.round(p.coords.longitude * 10) / 10 };
    try { localStorage.setItem('dulcet-place', JSON.stringify(place)); } catch { } fetchWeather(); done(true);
  }, () => done(false), { maximumAge: 36e5, timeout: 15000 });
}
export const weatherOn = () => !!place;
export { paint };
paint(); fetchWeather();
setInterval(() => { if (!document.hidden) { paint(); fetchWeather(); } }, 6e4);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { paint(); fetchWeather(); } });
