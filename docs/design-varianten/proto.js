/* Gemeinsame Spiellogik der Design-Prototypen. Beispieldaten, kein Server, kein Ton. */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const MIN = 1960, MAX = 2026;
const SONG = { artist: 'Nirvana', title: 'Smells Like Teen Spirit', year: 1991 };
const PLACED = [
  { artist: 'Queen', title: 'Bohemian Rhapsody', year: 1975 },
  { artist: 'a-ha', title: 'Take On Me', year: 1985 },
  { artist: 'Daft Punk', title: 'One More Time', year: 2000 },
  { artist: 'Adele', title: 'Rolling in the Deep', year: 2010 },
];
const PLAYERS = [
  { name: 'Gian', me: true, score: 11, years: PLACED.map((p) => p.year) },
  { name: 'Lena', score: 9, years: [1969, 1995, 2013] },
  { name: 'Marco', score: 7, years: [1977, 1982, 2019] },
  { name: 'Sina', score: 4, years: [1987, 2004] },
];
const OPTIONS = {
  mode: [['Timeline', 'Zug um Zug, mit Jahr'], ['Buzzer', 'Wer zuerst buzzert'], ['Snippet', '0,1 s bis 15 s'], ['Wessen Song?', 'Wer hört ihn am meisten']],
  category: [['Random Hits'], ['Einer kennt ihn'], ['Eure Top-Songs'], ['Alle kennen ihn'], ['Playlists']],
  guess: [['Tippen'], ['Ansagen']],
  time: [['Aus'], ['30 s'], ['45 s'], ['60 s'], ['90 s']],
};
const CHECKED = { mode: 0, category: 2, guess: 0, time: 3 };
const state = { year: 1993, playing: false, pos: 8, left: 42, points: 3 };
let onYear = () => {}, onResult = () => {};

/* Einheitliche Strich-Icons statt Emoji */
const ICON = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  pause: '<path d="M6 5h4v14H6zM14 5h4v14h-4z" fill="currentColor"/>',
  ok: '<path d="M4.5 12.5l5 5 10-11" fill="none" stroke="currentColor" stroke-width="2.6"/>',
  no: '<path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.6"/>',
};
const icon = (n, s = 24) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true">${ICON[n]}</svg>`;

function show(name) {
  if (!$(`[data-screen="${name}"]`)) name = 'start';
  $$('[data-screen]').forEach((s) => (s.style.display = s.dataset.screen === name ? (s.dataset.display || 'block') : 'none'));
  document.body.dataset.at = name;
  scrollTo(0, 0);
  setYear(state.year);
  if (name === 'result') renderResult();
}
const go = (n) => { if (location.hash === '#' + n) show(n); else location.hash = n; };
addEventListener('hashchange', () => show(location.hash.slice(1)));

function setYear(y) {
  state.year = Math.max(MIN, Math.min(MAX, Math.round(y)));
  $$('[data-year]').forEach((e) => (e.textContent = state.year));
  $$('.zone').forEach((z) => { z.setAttribute('aria-valuenow', state.year); });
  onYear(state.year);
}
/* Ziehen irgendwo in der Zone; Pfeiltasten für Tastatur. pad = Rand links/rechts als Anteil der Breite */
function yearZone(el, padL = 0, padR = padL) {
  Object.entries({ role: 'slider', tabindex: 0, 'aria-label': 'Jahr', 'aria-valuemin': MIN, 'aria-valuemax': MAX }).forEach(([k, v]) => el.setAttribute(k, v));
  const at = (e) => {
    const r = el.getBoundingClientRect();
    setYear(MIN + ((e.clientX - r.left) / r.width - padL) / (1 - padL - padR) * (MAX - MIN));
  };
  el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); el.classList.add('drag'); at(e); });
  el.addEventListener('pointermove', (e) => el.classList.contains('drag') && at(e));
  ['pointerup', 'pointercancel'].forEach((t) => el.addEventListener(t, () => el.classList.remove('drag')));
  el.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key];
    if (d) { e.preventDefault(); setYear(state.year + d); }
  });
}
const frac = (y) => (y - MIN) / (MAX - MIN);

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function grade() {
  const a = $('#artist'), t = $('#title');
  const slot = (y) => PLACED.filter((p) => p.year < y).length;
  return {
    Interpret: state.demo ? true : norm(a.value) === norm(SONG.artist),
    Titel: state.demo ? true : norm(t.value) === norm(SONG.title),
    'Genaues Jahr': state.year === SONG.year,
    'Platz in der Timeline': slot(state.year) === slot(SONG.year),
  };
}
function renderResult() {
  const g = grade();
  state.points = Object.values(g).filter(Boolean).length;
  $$('[data-points]').forEach((e) => (e.textContent = state.points));
  $$('[data-points-word]').forEach((e) => (e.textContent = state.points === 1 ? 'Punkt' : 'Punkte'));
  $$('[data-checks]').forEach((ul) => (ul.innerHTML = Object.entries(g)
    .map(([k, ok]) => `<li class="${ok ? 'ok' : 'no'}">${icon(ok ? 'ok' : 'no', 20)}<span>${k}</span><span class="sr">${ok ? 'richtig' : 'falsch'}</span></li>`).join('')));
  onResult(g, state.points);
}
function setPlay(p) {
  state.playing = p;
  document.body.classList.toggle('playing', p);
  $$('[data-play]').forEach((b) => { b.innerHTML = icon(p ? 'pause' : 'play', +b.dataset.play || 24); b.setAttribute('aria-label', p ? 'Pause' : 'Song abspielen'); });
}
function tick() {
  if (state.playing) { state.pos += 0.1; if (state.pos >= 30) { state.pos = 0; setPlay(false); } }
  if (document.body.dataset.at === 'game' && state.left > 0) state.left -= 0.1;
  const r = document.documentElement.style;
  r.setProperty('--p', state.pos / 30); r.setProperty('--t', state.left / 60);
  $$('[data-pos]').forEach((e) => (e.textContent = `0:${String(Math.floor(state.pos)).padStart(2, '0')}`));
  $$('[data-left]').forEach((e) => (e.textContent = Math.ceil(state.left)));
}
function boot() {
  $$('[data-opts]').forEach((el) => {
    const k = el.dataset.opts;
    el.classList.add('opts'); el.setAttribute('role', 'radiogroup');
    el.innerHTML = OPTIONS[k].map(([l, s], i) => `<label><input type="radio" name="${k}" ${CHECKED[k] === i ? 'checked' : ''}><span><b>${l}</b>${s ? `<small>${s}</small>` : ''}</span></label>`).join('');
  });
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.go === 'result') state.demo = false; if (b.dataset.go === 'game') state.left = 60; go(b.dataset.go); }));
  $$('[data-play]').forEach((b) => b.addEventListener('click', () => setPlay(!state.playing)));
  $$('[data-step]').forEach((b) => b.addEventListener('click', () => { const o = $('[data-rounds]'); o.textContent = Math.max(3, Math.min(10, +o.textContent + +b.dataset.step)); }));
  $$('[data-join]').forEach((b) => b.addEventListener('click', () => { const j = b.dataset.join === '1'; $$('[data-join]').forEach((x) => x.setAttribute('aria-pressed', x === b)); $('#codebox').hidden = !j; $('#enter').textContent = j ? 'Beitreten' : 'Spiel erstellen'; }));
  state.demo = true;
  setPlay(false); setInterval(tick, 100); tick();
  show(location.hash.slice(1) || 'start');
}
