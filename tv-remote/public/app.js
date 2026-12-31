const $ = (id) => document.getElementById(id);
let state = { status: 'connecting', favorites: [] };
let channels = [];
let apps = null;
let wantOn = false;

async function api(name, body = {}) {
  let res;
  try {
    res = await fetch(`/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('Can’t reach the computer running the remote.');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}
// One at a time, so quick taps reach the TV in the order they were made.
let line = Promise.resolve();
const send = (name, body) => (line = line.then(() => api(name, body)).then(() => true, (err) => { toast(err.message); return false; }));
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// ---- Buttons: fire on click; holding a repeatable one keeps sending ----
const command = (b) => (b.dataset.b ? ['button', { name: b.dataset.b }]
  : [b.dataset.do, { direction: Number(b.dataset.direction), count: Number(b.dataset.count) }]);
let hold = null;
let held = null;
function release() { if (hold) hold.active = false; hold = null; }
document.addEventListener('pointerdown', (e) => {
  held = null;
  const b = e.target.closest('[data-repeat]');
  if (!b) return;
  release();
  const mine = hold = { active: true };
  setTimeout(async () => {
    // Wait for each reply before sending the next, so nothing piles up after letting go.
    while (mine.active && !b.closest('[hidden]')) {
      held = b;
      if (!await send(...command(b))) break;
      await new Promise((r) => setTimeout(r, 110));
    }
  }, 400);
});
for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, release);
document.addEventListener('visibilitychange', release);
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-repeat]')) e.preventDefault(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-b],[data-do]');
  if (!b) return;
  if (held === b) { held = null; return; }
  navigator.vibrate?.(10);
  send(...command(b));
});

// ---- Setup and power ----
$('find').onclick = async () => {
  $('find').disabled = true;
  $('find').textContent = 'Looking…';
  $('found').replaceChildren();
  try {
    const { tvs } = await api('discover');
    $('found').replaceChildren(...(tvs.length
      ? tvs.map((t) => el('button', { onclick: () => send('connect', { host: t.host }) }, `${t.name} (${t.host})`))
      : [el('p', {}, 'No TV found. Check that it’s on, or enter its address below. It’s in the TV’s network settings.')]));
  } catch (err) { toast(err.message); }
  $('find').disabled = false;
  $('find').textContent = 'Find my TV';
};
$('manual').onsubmit = (e) => { e.preventDefault(); send('connect', { host: $('host').value.trim() }); };
const forget = () => { if (confirm('Disconnect from this TV and set up another?')) send('forget'); };
$('forget').onclick = $('change-tv').onclick = forget;
async function wake() {
  wantOn = await send('wake');
  render();
  setTimeout(() => { wantOn = false; render(); }, 25000);
}
$('power').onclick = () => (state.status === 'connected' ? send('off') : wake());

// ---- Typing ----
const LAYOUTS = {
  en: ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  ar: ['1234567890', 'ضصثقفغعهخحج', 'شسيبلاتنمكط', 'ذئءؤرىةوزظد'],
  symbols: ['1234567890', '@#$%&*-+=/', '()[]:;"\'_~', '!?.,<>|\\^'],
};
const MORE_ARABIC = 'أإآ';
let language = localStorage.getItem('language') === 'ar' ? 'ar' : 'en';
let symbols = false;
let shift = false;
const key = (label, props, data) => {
  const b = el('button', { type: 'button', ...props }, label);
  Object.assign(b.dataset, data);
  return b;
};
function drawKeyboard() {
  const focused = document.activeElement?.dataset?.id;
  const letters = (row) => [...row].map((c) => (shift ? c.toUpperCase() : c)).map((c) => key(c, {}, { key: c }));
  const rows = LAYOUTS[symbols ? 'symbols' : language].map(letters);
  const erase = key('⌫', { className: 'mod', ariaLabel: 'Delete' }, { do: 'erase', count: 1, repeat: '' });
  if (!symbols && language === 'en') {
    rows[3].unshift(key('⇧', { className: 'mod', ariaLabel: 'Shift', ariaPressed: String(shift) }, { mode: 'shift', id: 'shift' }));
  }
  if (!symbols && language === 'ar') rows.push([...letters(MORE_ARABIC), erase]);
  else rows[3].push(erase);
  rows.push([
    key(symbols ? (language === 'ar' ? 'أ ب' : 'abc') : '#+=', { className: 'mod' }, { mode: 'symbols', id: 'symbols' }),
    key(language === 'ar' ? 'EN' : 'ع', { className: 'mod', ariaLabel: language === 'ar' ? 'English keyboard' : 'Arabic keyboard' }, { mode: 'language', id: 'language' }),
    key('Space', { className: 'space' }, { key: ' ' }),
    key('.', {}, { key: '.' }),
    key('Enter', { className: 'mod primary' }, { do: 'submit' }),
  ]);
  $('keyboard').replaceChildren(...rows.map((r) => el('div', { className: 'keys' }, ...r)));
  if (focused) $('keyboard').querySelector(`[data-id=${focused}]`)?.focus();
}
function pressKey(b) {
  const { key: char, mode } = b.dataset;
  if (char) {
    navigator.vibrate?.(10);
    send('type', { text: char });
    if (!shift) return;
    shift = false;
  } else if (mode === 'shift') shift = !shift;
  else if (mode === 'symbols') { symbols = !symbols; shift = false; } else {
    language = language === 'ar' ? 'en' : 'ar';
    localStorage.setItem('language', language);
    symbols = shift = false;
  }
  drawKeyboard();
}
// Letters fire on touch, not release, so typing with two thumbs never drops one.
$('keyboard').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-key]');
  if (b && e.button === 0) pressKey(b);
});
$('keyboard').addEventListener('click', (e) => {
  const b = e.target.closest('[data-key],[data-mode]');
  // detail is 0 when a screen reader or a real keyboard activated the button.
  if (b && (b.dataset.mode || e.detail === 0)) pressKey(b);
});
drawKeyboard();
$('type').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('text').value;
  if (text && await send('type', { text })) $('text').value = '';
};

// ---- Channels ----
$('goto').onsubmit = async (e) => {
  e.preventDefault();
  const number = $('number').value.trim().replace(/[.\s]+/g, '-');
  if (!number) return;
  $('number').blur();
  if (await send('channel', { number })) $('number').value = '';
};
const sameFavorite = (a, b) => a.type === b.type && a.id === b.id;
const isFavorite = (f) => state.favorites.some((x) => sameFavorite(x, f));
function toggleFavorite(f) {
  const favorites = isFavorite(f) ? state.favorites.filter((x) => !sameFavorite(x, f)) : [...state.favorites, f];
  return send('favorites', { favorites });
}
const star = (f) => el('button', {
  className: 'star', ariaLabel: `Favorite ${f.name || f.number}`, ariaPressed: String(isFavorite(f)), onclick: () => toggleFavorite(f),
}, isFavorite(f) ? '★' : '☆');
function renderChannels() {
  const q = $('filter').value.trim().toLowerCase();
  $('channels').replaceChildren(...channels.filter((c) => `${c.number} ${c.name}`.toLowerCase().includes(q)).slice(0, 300)
    .map((c) => el('div', { className: 'item' },
      el('button', { onclick: () => send('channel', { id: c.id }) }, el('i', {}, c.number), c.name),
      star({ type: 'channel', id: c.id, number: c.number, name: c.name }))));
}
$('filter').oninput = renderChannels;
$('load-channels').onclick = async () => {
  $('load-channels').disabled = true;
  try {
    channels = (await api('channels')).items;
    $('filter').hidden = !channels.length;
    if (!channels.length) toast('The TV has no saved channels. Run a channel scan in its settings first.');
    renderChannels();
  } catch (err) { toast(err.message); }
  $('load-channels').disabled = false;
};
$('pad').append(...['1', '2', '3', '4', '5', '6', '7', '8', '9', 'DASH', '0', 'ENTER'].map((n) => {
  const b = el('button', {}, { DASH: '–', ENTER: 'OK' }[n] || n);
  b.dataset.b = n;
  if (n === 'DASH') b.ariaLabel = 'Dash';
  return b;
}));

// ---- Apps and inputs ----
async function loadApps() {
  try {
    const [a, i] = await Promise.all([api('apps'), api('inputs')]);
    apps = a.items;
    $('inputs').replaceChildren(...i.items.map((d) => el('button', { onclick: () => send('input', { id: d.id }) }, d.name)));
    renderApps();
    render();
  } catch (err) { toast(err.message); }
}
function renderApps() {
  $('apps').replaceChildren(...(apps || []).map((a) => el('div', { className: 'item' },
    el('button', { onclick: () => send('app', { id: a.id }) }, a.name), star({ type: 'app', id: a.id, number: null, name: a.name }))));
}

$('tabs').onclick = (e) => {
  const tab = e.target.dataset.tab;
  if (!tab) return;
  for (const b of $('tabs').children) b.toggleAttribute('aria-current', b === e.target);
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== tab;
  scrollTo(0, 0);
};

// ---- Drawing the state ----
const NOTICES = {
  connecting: ['Connecting to the TV…', 'This usually takes a few seconds.'],
  prompt: ['Look at your TV', 'It’s asking whether to allow this remote. Choose Accept with your normal remote. You only do this once.'],
  declined: ['The TV said no', 'The request was declined or timed out. Ask again, then choose Accept on the TV.', 'Ask again', () => send('retry')],
  offline: ['The TV isn’t answering', 'It’s off, or not on this network. This page reconnects by itself when it’s back.', 'Try again', () => send('retry')],
  lost: ['Can’t reach the computer', 'The computer running the remote is off, asleep, or on another network.'],
};
function render() {
  const s = state;
  const on = s.status === 'connected';
  $('setup').hidden = s.status !== 'setup';
  $('panels').hidden = $('tabs').hidden = !on;
  $('power').hidden = !on && !(s.status === 'offline' && s.canWake);
  $('power').ariaLabel = on ? 'Turn TV off' : 'Turn TV on';

  const notice = NOTICES[s.status];
  $('notice').hidden = !notice;
  if (notice) {
    let [title, text, label, action] = notice;
    if (s.status === 'offline' && wantOn) [title, text] = ['Turning the TV on…', 'This can take around 20 seconds.'];
    else if (s.status === 'offline' && s.canWake) [label, action] = ['Turn TV on', wake];
    $('notice-title').textContent = title;
    $('notice-text').textContent = text;
    $('notice-action').hidden = !label;
    $('notice-action').textContent = label || '';
    $('notice-action').onclick = action;
    $('forget').hidden = s.status === 'lost';
  }

  const appName = apps?.find((a) => a.id === s.app)?.name;
  $('now').textContent = (on && (s.channel ? `${s.channel.number} ${s.channel.name}` : appName)) || 'TV Remote';
  $('status').textContent = on ? 'Connected' : s.status === 'setup' ? 'Not set up yet' : 'Not connected';
  $('volume').textContent = s.volume >= 0 && s.volume !== null ? s.volume : '';
  $('mute').ariaPressed = String(Boolean(s.muted));
  $('type-hint').textContent = s.textReady ? 'A text box is selected on the TV. Go ahead.'
    : 'First select a text box on the TV, such as a search box, so its keyboard appears.';
  $('favorites').replaceChildren(...(s.favorites?.length
    ? s.favorites.map((f) => el('button', { onclick: () => (f.type === 'app' ? send('app', { id: f.id }) : send('channel', f.id ? { id: f.id } : { number: f.number })) },
      f.number ? `${f.number} ${f.name}` : f.name))
    : [el('p', {}, 'Tap the star next to a channel or app to keep it here.')]));
  $('demo').hidden = !s.demo;
  if (s.screen) {
    $('screen').textContent = [`Showing ${s.screen.channel || s.screen.app}`, s.screen.text && `Typed: “${s.screen.text}”`,
      s.screen.lastButton && `Last button: ${s.screen.lastButton}`].filter(Boolean).join(' · ');
  }
}

const events = new EventSource('/api/events');
events.onmessage = (e) => {
  const before = state;
  state = JSON.parse(e.data);
  if (state.status === 'connected' && before.status !== 'connected') { wantOn = false; loadApps(); }
  if (state.status === 'setup') { apps = null; channels = []; $('filter').hidden = true; renderChannels(); }
  render();
  if (JSON.stringify(before.favorites) !== JSON.stringify(state.favorites)) { renderChannels(); renderApps(); }
};
events.onerror = () => { state = { ...state, status: 'lost' }; render(); };
render();
