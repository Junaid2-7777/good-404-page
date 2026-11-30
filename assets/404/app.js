// 404 — app shell.
// Owns the DOM, the loading phase, scene flow (map → junction → corridor),
// the shared Morse clock, input, HUD, sound/language toggles, the quick exit,
// the SOS secret and the guestbook. Heavy scenes are imported lazily with a
// visible progress bar; the explanation and every exit work before they load.

import { makeCanvas, prefersReducedMotion } from './pixel.js';
import { HOME, SECRET, matchRoute } from './routes.js';
import { deriveSignal, createTimeline, decodeMorse } from './signal.js';
import { t, setLang, getLang, detectLang, LANGS, NOTE_PARTS, noteText, notePartLabel } from './i18n.js';

/* ------------------------------------------------------------------ */
/* constants & tiny helpers                                            */
/* ------------------------------------------------------------------ */

const UNIT_NORMAL = 0.12;
const UNIT_SLOW = 0.18;
const TAIL_NORMAL = 0.18;
const TAIL_SLOW = 0.22;

/**
 * Every address keeps its own rhythm, but a sparse call sign (all dots, like /hes)
 * would leave the visitor frozen most of the time. Measure how much of the loop is
 * actually walkable (masked stretches minus a human reaction time) and, if needed,
 * tighten the letter spacing first, then slow the key a little. Same letters, same
 * order, same seed — just a fairer tempo.
 */
const REACTION = 0.25;      // s of every masked stretch lost to reacting
const WALKABLE = 0.42;      // target share of the loop you can spend walking

function walkableShare(tl) {
  const n = 480, dt = tl.duration / n;
  let run = 0, total = 0;
  for (let i = 0; i <= n; i++) {
    const on = i < n && tl.sample((i + 0.5) * dt).masked;
    if (on) run += dt;
    else if (run) { total += Math.max(0, run - REACTION); run = 0; }
  }
  return total / tl.duration;
}

function makeTimeline(letters, slow) {
  const base = slow ? UNIT_SLOW : UNIT_NORMAL;
  const tail = slow ? TAIL_SLOW : TAIL_NORMAL;
  let tl = null;
  for (const k of [1, 1.15, 1.3, 1.45]) {
    for (let f = 2.0; f >= 1.2 - 1e-9; f -= 0.2) {
      tl = createTimeline(letters, { unit: base * k, farnsworth: f, tail });
      if (walkableShare(tl) >= WALKABLE) return tl;
    }
  }
  return tl;
}
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Resolves on the next frame, or after 60 ms when the tab is hidden (rAF paused).
const nextFrame = () => new Promise((r) => {
  let done = false;
  const go = () => { if (!done) { done = true; r(); } };
  requestAnimationFrame(go);
  setTimeout(go, 60);
});
const root = document.documentElement;

// UI strings that are not part of the shared i18n table.
const EXTRA = {
  en: { stepBack: 'Step back', walk: 'Walk forward', key: 'Telegraph key — tap Morse', offAir: 'The station is off air. The way home still works.', languageIs: 'Language: {name}', slow: 'Slow down. The note will keep.', remembers: 'The station remembers you. Visit {n}.', visit: 'VISIT', skipLink: 'Skip to the way home', firstHalf: 'First half', secondHalf: 'Second half', close: 'Close',
    rug: 'A rug. Your steps make no sound here.', pickup: 'You pocket a rusty bolt. Throw it (E) to lure it away.', thrown: 'Clink. It turns toward the sound.',
    lock: 'The door is locked. Key {letter} {code} — or type {letter}.', lockWrong: 'Wrong code. The handle rattles…', lockOpen: 'The lock gives.',
    hunt: 'It is hunting you. Stand still.', trySlow: 'Hard call sign? Try Slow signal.', noteCooldown: 'You just left a note. You can leave another in {n} min.', noteDaily: 'That is plenty of notes for today. Let someone else have a turn.', noteDup: 'Someone just left those exact words. Pick different ones.', noteBusy: 'The floor is crowded right now. Try again later.', soundHint: 'Sound on. Press M (or the speaker) to mute.', gotIt: 'Got it',
    coachSoundOn: 'Sound is on', coachSoundOnBody: 'Mute it here — or press M.', coachSoundOff: 'Sound is off', coachSoundOffBody: 'The crackle helps. Turn it on here — or press M.',
    coachMoveTitle: 'Hold → (or D) to walk', coachMoveTitleTouch: 'Hold ▶ to walk', coachMoveAlt: 'You can also press and hold the scene.',
    coachWalk: 'WALK', coachWalkWhen: 'while it crackles', coachStop: 'STOP', coachStopWhen: 'when it goes quiet', coachMeter: 'Watch the signal meter above.',
    coachDoorTitle: 'Key {letter} to open the door', coachDoorHow: 'Hold Space: short = · long = −', coachDoorHowTouch: 'Hold the key button: short = · long = −', coachDoorType: 'or type {letter}', coachDoorWrong: 'Wrong code — the handle rattles. Try again.', throwBtn: 'Throw a bolt', hunted: 'HUNTED', lockHint: 'Locked. Key {letter} {code} on the telegraph (Space), or type {letter}.' },
  hi: { stepBack: 'पीछे हटें', walk: 'आगे चलें', key: 'टेलीग्राफ़ की — मोर्स टैप करें', offAir: 'स्टेशन बंद है। घर का रास्ता अब भी खुला है।', languageIs: 'भाषा: {name}', slow: 'थोड़ा रुकिए। नोट कहीं नहीं जाएगा।', remembers: 'स्टेशन आपको पहचानता है। यह आपकी {n}वीं यात्रा है।', visit: 'यात्रा', skipLink: 'सीधे घर के रास्ते पर जाएँ', firstHalf: 'पहला हिस्सा', secondHalf: 'दूसरा हिस्सा', close: 'बंद करें',
    rug: 'दरी। यहाँ क़दमों की आवाज़ नहीं होती।', pickup: 'आपने एक ज़ंग लगा बोल्ट उठाया। उसे भटकाने के लिए फेंकें (E)।', thrown: 'खनक। वह आवाज़ की ओर मुड़ता है।',
    lock: 'दरवाज़ा बंद है। {letter} {code} टैप करें — या {letter} टाइप करें।', lockWrong: 'ग़लत कोड। हैंडल खड़खड़ाया…', lockOpen: 'ताला खुल गया।',
    hunt: 'वह आपका शिकार कर रहा है। रुक जाइए।', trySlow: 'मुश्किल कॉल साइन? धीमा सिग्नल आज़माएँ।', noteCooldown: 'आपने अभी एक नोट छोड़ा है। अगला {n} मिनट में छोड़ सकते हैं।', noteDaily: 'आज के लिए इतने नोट काफ़ी हैं। किसी और को भी मौक़ा दीजिए।', noteDup: 'किसी ने अभी यही शब्द छोड़े हैं। कुछ और चुनें।', noteBusy: 'अभी फ़र्श पर भीड़ है। थोड़ी देर बाद कोशिश करें।', soundHint: 'आवाज़ चालू है। म्यूट करने के लिए M (या स्पीकर) दबाएँ।', gotIt: 'समझ गया',
    coachSoundOn: 'आवाज़ चालू है', coachSoundOnBody: 'यहाँ म्यूट करें — या M दबाएँ।', coachSoundOff: 'आवाज़ बंद है', coachSoundOffBody: 'खड़खड़ मदद करती है। यहाँ चालू करें — या M दबाएँ।',
    coachMoveTitle: 'चलने के लिए → (या D) दबाए रखें', coachMoveTitleTouch: 'चलने के लिए ▶ दबाए रखें', coachMoveAlt: 'आप दृश्य को दबाए भी रख सकते हैं।',
    coachWalk: 'चलें', coachWalkWhen: 'जब खड़खड़ हो', coachStop: 'रुकें', coachStopWhen: 'जब सन्नाटा हो', coachMeter: 'ऊपर सिग्नल मीटर देखें।',
    coachDoorTitle: 'दरवाज़ा खोलने के लिए {letter} टैप करें', coachDoorHow: 'Space दबाए रखें: छोटा = · लंबा = −', coachDoorHowTouch: 'की बटन दबाए रखें: छोटा = · लंबा = −', coachDoorType: 'या {letter} टाइप करें', coachDoorWrong: 'ग़लत कोड — हैंडल खड़खड़ाया। फिर कोशिश करें।', throwBtn: 'बोल्ट फेंकें', hunted: 'शिकार', lockHint: 'बंद है। टेलीग्राफ़ पर {letter} {code} टैप करें (Space), या {letter} टाइप करें।' },
  es: { stepBack: 'Retroceder', walk: 'Avanzar', key: 'Manipulador telegráfico — toca Morse', offAir: 'La estación está fuera del aire. El camino a casa sigue abierto.', languageIs: 'Idioma: {name}', slow: 'Más despacio. La nota no se va.', remembers: 'La estación te recuerda. Visita {n}.', visit: 'VISITA', skipLink: 'Saltar al camino a casa', firstHalf: 'Primera mitad', secondHalf: 'Segunda mitad', close: 'Cerrar',
    rug: 'Una alfombra. Aquí tus pasos no suenan.', pickup: 'Te guardas un perno oxidado. Lánzalo (E) para despistarlo.', thrown: 'Clinc. Se gira hacia el sonido.',
    lock: 'La puerta está cerrada. Teclea {letter} {code} — o escribe {letter}.', lockWrong: 'Código incorrecto. El picaporte traquetea…', lockOpen: 'La cerradura cede.',
    hunt: 'Te está cazando. Quédate quieto.', trySlow: '¿Indicativo difícil? Prueba la señal lenta.', noteCooldown: 'Acabas de dejar una nota. Podrás dejar otra en {n} min.', noteDaily: 'Ya son bastantes notas por hoy. Deja que otro tenga su turno.', noteDup: 'Alguien acaba de dejar esas mismas palabras. Elige otras.', noteBusy: 'El suelo está lleno ahora mismo. Inténtalo más tarde.', soundHint: 'Sonido activado. Pulsa M (o el altavoz) para silenciar.', gotIt: 'Entendido',
    coachSoundOn: 'El sonido está activado', coachSoundOnBody: 'Siléncialo aquí — o pulsa M.', coachSoundOff: 'El sonido está apagado', coachSoundOffBody: 'La estática ayuda. Actívalo aquí — o pulsa M.',
    coachMoveTitle: 'Mantén → (o D) para caminar', coachMoveTitleTouch: 'Mantén ▶ para caminar', coachMoveAlt: 'También puedes mantener pulsada la escena.',
    coachWalk: 'CAMINA', coachWalkWhen: 'mientras crepita', coachStop: 'PARA', coachStopWhen: 'cuando calla', coachMeter: 'Mira el medidor de señal arriba.',
    coachDoorTitle: 'Teclea {letter} para abrir la puerta', coachDoorHow: 'Mantén Espacio: corto = · largo = −', coachDoorHowTouch: 'Mantén el botón: corto = · largo = −', coachDoorType: 'o escribe {letter}', coachDoorWrong: 'Código incorrecto — el picaporte traquetea. Otra vez.', throwBtn: 'Lanzar perno', hunted: 'CAZADO', lockHint: 'Cerrada. Teclea {letter} {code} en el telégrafo (Espacio), o escribe {letter}.' },
};
const tx = (key, params) => {
  const table = EXTRA[getLang()] || EXTRA.en;
  let s = table[key] ?? EXTRA.en[key] ?? key;
  if (params) for (const k in params) s = s.split(`{${k}}`).join(String(params[k]));
  return s;
};

const isTyping = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
const isInteractive = (el) => !!el && (isTyping(el) || el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SUMMARY');

/** Render a template like "Did you mean {label}?" into `el`, inserting DOM nodes for slots. */
function renderTemplate(el, key, slots) {
  const marks = {};
  for (const k in slots) marks[k] = `\u0001${k}\u0001`;
  const str = t(key, marks);
  el.textContent = '';
  for (const part of str.split('\u0001')) {
    if (slots[part]) el.append(slots[part]);
    else if (part) el.append(document.createTextNode(part));
  }
}

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */

const signal = deriveSignal(location.pathname);
const match = matchRoute(location.pathname);
const altExit = match && !match.isHome ? match : null;
const HOME_EXIT = { id: 'home', label: HOME.label, path: HOME.path, href: HOME.href };

const S = {
  scene: 'loading',
  ready: false,
  failed: false,
  pendingFind: false,
  reduced: prefersReducedMotion(),
  slow: false,
  timeline: null, // set below once `signal` is known
  sigT: 0,
  input: { left: false, right: false },
  exit: null,
  secret: false,
  cutting: false,
  caught: 0,
  // lazily loaded modules / instances
  font: null,
  audio: null,
  map: null,
  characters: null,
  corridorMod: null,
  corridor: null,
  notes: [],
  notesEnabled: false,
};

S.timeline = makeTimeline(signal.letters, false);

/* ------------------------------------------------------------------ */
/* DOM refs                                                            */
/* ------------------------------------------------------------------ */

const el = {
  stage: $('stage'),
  wrap: $('stage-wrap'),
  loaderFill: $('loader-fill'),
  loaderBar: $('loader-bar'),
  loaderLabel: $('loader-label'),
  toast: $('stage-toast'),
  live: $('live'),
  title: $('title'),
  path: $('path'),
  explain: $('explain'),
  suggest: $('suggest'),
  caption: $('stage-caption'),
  findWay: $('find-way'),
  easyOut: $('easy-out'),
  goHome: $('go-home'),
  secretItem: $('secret-item'),
  secretLink: $('secret-link'),
  panels: { map: $('panel-map'), junction: $('panel-junction'), corridor: $('panel-corridor'), cut: $('panel-cut') },
  exits: $('menu-exits'),
  meter: $('meter'),
  meterLetters: $('meter-letters'),
  meterPulses: $('meter-pulses'),
  hudPath: $('hud-path'),
  state: $('state'),
  stateText: $('state-text'),
  skip: $('skip-offer'),
  slow: $('slow-signal'),
  padBack: $('pad-back'),
  padWalk: $('pad-walk'),
  padKey: $('pad-key'),
  padThrow: $('pad-throw'),
  throwBtn: $('throw-btn'),
  throwCount: $('throw-count'),
  hint: $('hint'),
  sound: $('sound-btn'),
  lang: $('lang-btn'),
  offline: $('offline-chip'),
  notesForm: $('notes-form'),
  noteA: $('note-a'),
  noteB: $('note-b'),
  notePreview: $('note-preview'),
  notesList: $('notes-list'),
  notesCount: $('notes-count'),
  notesStatus: $('notes-status'),
};
const g = el.stage.getContext('2d');

/* ------------------------------------------------------------------ */
/* text, language, exits                                               */
/* ------------------------------------------------------------------ */

function exitAnchor(exit) {
  const a = document.createElement('a');
  a.href = exit.href;
  a.textContent = exit.label;
  a.title = exit.path;
  return a;
}

function applyText() {
  root.lang = getLang();
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-x]')) node.textContent = tx(node.dataset.x);
  for (const node of document.querySelectorAll('[data-x-label]')) node.setAttribute('aria-label', tx(node.dataset.xLabel));

  const code = el.path;
  code.textContent = signal.path.length > 42 ? signal.path.slice(0, 20) + '…' + signal.path.slice(-20) : signal.path;
  renderTemplate(el.title, 'pageNotFound', { path: code });
  el.explain.textContent = navigator.onLine === false ? t('offlineExplain') : t('explain');

  if (altExit) {
    renderTemplate(el.suggest, 'didYouMean', { label: exitAnchor(altExit) });
    el.suggest.hidden = false;
  }
  if (S.visits >= 2) {
    el.caption.textContent = `${tx('visit')} ${String(S.visits).padStart(2, '0')}`;
    el.caption.hidden = false;
  }

  const lang = LANGS.find((l) => l.code === getLang()) || LANGS[0];
  el.lang.textContent = lang.label;
  el.lang.setAttribute('aria-label', tx('languageIs', { name: lang.name }));
  el.sound.setAttribute('aria-label', S.audio && S.audio.enabled ? t('soundOn') : t('soundOff'));
  el.loaderBar.setAttribute('aria-label', t('loadingLabel'));
  el.padBack.setAttribute('aria-label', tx('stepBack'));
  el.padWalk.setAttribute('aria-label', tx('walk'));
  el.padKey.setAttribute('aria-label', tx('key'));
  el.stage.setAttribute('aria-label', S.scene === 'corridor' ? t('corridorLabel') : t('mapLabel'));
  if (S.failed) el.loaderLabel.textContent = tx('offAir');

  buildExitMenu();
  if (S.exit) el.skip.textContent = t('skipOffer', { label: exitName(S.exit) });
  buildNoteSelects();
  renderNotes();
  document.title = `404 · ${signal.path} — ${t('pageNotFound', { path: '' }).replace(/[:：]\s*$/, '').trim()}`;
}

function exitList() {
  const list = [HOME_EXIT];
  if (altExit) list.push({ id: 'alt', label: altExit.label, path: altExit.path, href: altExit.href });
  if (S.secret) list.push({ id: 'secret', label: SECRET.label, path: SECRET.path, href: SECRET.href });
  return list;
}

function buildExitMenu() {
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.exit : null;
  el.exits.textContent = '';
  for (const exit of exitList()) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'menu-item' + (exit.id === 'secret' ? ' menu-secret' : '');
    b.dataset.exit = exit.id;
    const name = document.createElement('span');
    name.textContent = exit.id === 'home' ? t('exitHome') : exit.id === 'secret' ? t('followKnocking') : exit.label;
    const path = document.createElement('span');
    path.className = 'tag tag-path';
    path.textContent = exit.path;
    b.append(name, path);
    b.addEventListener('click', () => enterCorridor(exit));
    b.addEventListener('focus', () => selectExit(exit.id));
    b.addEventListener('mouseenter', () => selectExit(exit.id));
    li.append(b);
    el.exits.append(li);
  }
  if (S.selectedExit) selectExit(S.selectedExit);
  if (focused) {
    const again = el.exits.querySelector(`[data-exit="${focused}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

/** The visible name of an exit in the current language. */
const exitName = (exit) => (exit.id === 'home' ? t('exitHome') : exit.id === 'secret' ? t('followKnocking') : exit.label);

/** Highlight one exit in both the DOM menu (▶) and the junction artwork. */
function selectExit(id) {
  S.selectedExit = id;
  for (const b of el.exits.querySelectorAll('.menu-item')) b.classList.toggle('is-active', b.dataset.exit === id);
  if (S.map) S.map.setSelected(id);
}

function syncMapExits() {
  if (!S.map) return;
  S.map.setExits({
    home: { label: HOME.path },
    alt: altExit ? { label: altExit.path } : null,
    secret: S.secret ? { label: SECRET.path } : null,
  });
}

/* ------------------------------------------------------------------ */
/* announcements                                                       */
/* ------------------------------------------------------------------ */

let toastTimer = 0;
const lastSaid = new Map();

function say(text, { danger = false, toast = true, key = text } = {}) {
  const now = performance.now();
  if (lastSaid.has(key) && now - lastSaid.get(key) < 2500) return;
  lastSaid.set(key, now);
  el.live.textContent = '';
  // re-set on the next tick so repeated messages are announced again
  setTimeout(() => { el.live.textContent = text; }, 30);
  if (!toast) return;
  el.toast.textContent = text;
  el.toast.classList.toggle('is-danger', danger);
  el.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-on'), 2600);
}

const DANGER = new Set(['creak', 'near', 'caught', 'lockWrong', 'hunt']);
const APP_EVENTS = new Set(['rug', 'pickup', 'thrown', 'lock', 'lockWrong', 'lockOpen', 'hunt']);
const QUIET_EVENTS = new Set(['lock']); // the door card already says it
const prettyCode = (code) => String(code || '').replace(/\./g, '·').replace(/-/g, '−');
let checkpoints = 0;
function announce(key, params) {
  // The first lamp is where you start; only later lamps are worth a message.
  if (key === 'checkpoint' && checkpoints++ === 0) return;
  const p = { ...(params || {}) };
  if (key === 'door' && !p.label && S.exit) p.label = exitName(S.exit);
  if (p.code) p.code = prettyCode(p.code);
  if (key === 'lockWrong') S.lastWrong = performance.now();
  const text = APP_EVENTS.has(key) ? tx(key, p) : t(key === 'loose' ? 'looseBoard' : key, p);
  if (QUIET_EVENTS.has(key)) { say(text, { toast: false, key }); return; }
  say(text, { danger: DANGER.has(key), key });
}

/* ------------------------------------------------------------------ */
/* scenes                                                              */
/* ------------------------------------------------------------------ */

function setScene(name) {
  S.scene = name;
  if (name !== 'corridor') hideStageCoach();
  if (name !== 'corridor' && S.audio && S.audio.heartbeat) S.audio.heartbeat(0);
  if (name !== 'corridor' && S.audio && S.audio.transmit) S.audio.transmit(false, 'radio');
  root.dataset.scene = name;
  const panel = name === 'loading' ? 'map' : name;
  const was = S.panel;
  for (const [k, p] of Object.entries(el.panels)) p.hidden = k !== panel;
  // Animate a section in when it replaces another one (not on first paint: that text is already readable).
  if (was && was !== panel && !S.reduced) {
    const p = el.panels[panel];
    p.classList.remove('is-entering');
    void p.offsetWidth;
    p.classList.add('is-entering');
    clearTimeout(S.enterTimer);
    S.enterTimer = setTimeout(() => p.classList.remove('is-entering'), 900);
  }
  S.panel = panel;
  el.meter.hidden = name !== 'corridor';
  el.hudPath.textContent = name === 'corridor' ? signal.path : '';
  el.stage.setAttribute('aria-label', name === 'corridor' ? t('corridorLabel') : t('mapLabel'));
  if (name === 'corridor') {
    el.stage.setAttribute('role', 'application');
    el.stage.setAttribute('aria-describedby', 'hint');
    el.stage.tabIndex = 0;
  } else {
    el.stage.setAttribute('role', 'img');
    el.stage.removeAttribute('aria-describedby');
    el.stage.removeAttribute('tabindex');
  }
  if (S.audio) S.audio.ambience(name === 'corridor' ? 'corridor' : name === 'cut' ? 'off' : 'map');
  syncMusic();
  setStageAspect();
}

function setStageAspect() {
  let w = 640, h = 300;
  if (S.scene === 'corridor' && S.corridor) {
    // Fill the free space: the corridor's view widens or narrows to the area's shape.
    const area = document.getElementById('stage-area').getBoundingClientRect();
    const fit = area.height > 0 ? area.width / area.height : 16 / 9;
    S.corridor.resize(Math.max(1.2, Math.min(16 / 9, fit)));
    w = S.corridor.width; h = S.corridor.height;
  } else if (S.map) {
    w = S.map.width; h = S.map.height;
  }
  root.style.setProperty('--stage-aspect', `${w} / ${h}`);
  root.style.setProperty('--stage-ratio', String(w / h));
  sizeStage();
}

function sizeStage() {
  const r = el.wrap.getBoundingClientRect();
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (el.stage.width !== w || el.stage.height !== h) {
    el.stage.width = w;
    el.stage.height = h;
  }
  g.imageSmoothingEnabled = false;
}

/* --- map → junction ------------------------------------------------ */

async function findWay() {
  if (S.cutting) return;
  if (!S.ready) {
    soundOnPlay();
    S.pendingFind = true;
    el.findWay.setAttribute('aria-busy', 'true');
    say(t('loadingTuning'), { toast: false });
    return;
  }
  soundOnPlay();
  S.audio && S.audio.ui('select');
  const exits = exitList();
  if (exits.length === 1) return enterCorridor(HOME_EXIT); // no convincing match → walk home now
  setScene('junction');
  syncMapExits();
  selectExit(exits[1].id);
  const first = el.exits.querySelector(`[data-exit="${exits[1].id}"]`);
  const zoom = S.map.zoomToJunction();
  if (first) first.focus({ preventScroll: true });
  await zoom;
}

async function backToMap() {
  if (S.cutting) return;
  S.audio && S.audio.ui('back');
  clearInput();
  const from = S.scene;
  if (from === 'corridor') staticFlash();
  setScene('map');
  if (from === 'junction' || from === 'corridor') {
    if (from === 'corridor') { S.corridor = null; }
    S.selectedExit = null; S.map.setSelected(null);
    await S.map.zoomToMap();
  }
  el.findWay.focus({ preventScroll: true });
}

/* --- corridor ------------------------------------------------------- */

let cbuf = null;

/** Build a corridor for an exit (about 0.2 s of baking, so we try to do it while idle). */
function buildCorridor(exit) {
  return S.corridorMod.createCorridor({
    signal,
    timeline: S.timeline,
    timelineRef: () => S.timeline,
    exit: { label: exit.id === 'home' ? HOME.label : exit.label, path: exit.path, href: exit.href },
    seed: signal.seed,
    reducedMotion: () => S.reduced,
    characters: S.characters,
    audio: S.audio,
    notes: wallNotes(),
    announce,
    onExit: () => leaveTo(exit.href),
    marks: loadMarks(),
    onCaught: (count, x) => {
      S.caught = typeof count === 'number' ? count : S.caught + 1;
      if (S.caught >= 2) el.skip.hidden = false;
      if (S.caught === 2 && !S.slow) {
        el.slow.classList.add('is-suggested');
        setTimeout(() => say(tx('trySlow'), { key: 'trySlow' }), 1400);
      }
      if (typeof x === 'number') saveMark(x);
    },
  });
}

/** Pre-build the corridor the visitor will most likely walk, while the page is idle. */
const prebuilt = new Map();
function prebuildCorridor() {
  if (!S.characters || !S.corridorMod) return;
  const exit = exitList()[altExit ? 1 : 0];
  if (prebuilt.has(exit.id)) return;
  try { prebuilt.set(exit.id, buildCorridor(exit)); } catch { /* built on demand instead */ }
}

async function enterCorridor(exit) {
  if (S.cutting || !S.ready || S.entering) return;
  if (!S.gameReady) {
    // The corridor is still baking: show it's on the way, then continue.
    const from = S.scene;
    S.entering = true;
    for (const b of el.exits.querySelectorAll('.menu-item')) b.setAttribute('aria-busy', 'true');
    el.findWay.setAttribute('aria-busy', 'true');
    await S.gameLoaded;
    S.entering = false;
    for (const b of el.exits.querySelectorAll('.menu-item')) b.removeAttribute('aria-busy');
    el.findWay.removeAttribute('aria-busy');
    if (S.cutting || !S.gameReady || S.scene !== from) return; // they went back meanwhile
  }
  S.audio && S.audio.ui('select');
  S.exit = exit;
  S.caught = 0;
  el.skip.hidden = true;
  el.skip.href = exit.href;
  el.skip.textContent = t('skipOffer', { label: exitName(exit) });
  S.corridor = prebuilt.get(exit.id) || buildCorridor(exit);
  prebuilt.delete(exit.id);
  if (S.corridor.setNotes) S.corridor.setNotes(wallNotes());
  hud.decoys = -1;
  hud.lock = '';
  S.moveStart = undefined;
  S.doorCoachDismissed = false;
  hideStageCoach();
  buildMeter();
  staticFlash();
  setScene('corridor');
  el.stage.focus({ preventScroll: true });
  checkpoints = 0;
  say(t('hintWalk'), { toast: false, key: 'hint' });
  soundOffNudge();
  // Never make anyone earn their exit: after 40 s the shortcut appears anyway.
  clearTimeout(S.skipTimer);
  S.skipTimer = setTimeout(() => { if (S.scene === 'corridor') el.skip.hidden = false; }, 40000);
}

/* The station remembers: where you were caught at this address, and how often you came. */
const MARKS_KEY = `404-marks-${signal.seed}`;
function loadMarks() {
  try { return JSON.parse(localStorage.getItem(MARKS_KEY) || '[]').filter((n) => typeof n === 'number'); } catch { return []; }
}
function saveMark(x) {
  try { localStorage.setItem(MARKS_KEY, JSON.stringify([...loadMarks(), Math.round(x)].slice(-6))); } catch { /* private mode */ }
}
function countVisit() {
  try {
    const n = Number(localStorage.getItem('404-visits') || 0) + 1;
    localStorage.setItem('404-visits', String(n));
    return n;
  } catch { return 1; }
}

/** A burst of static between scenes (skipped with reduced motion). */
function staticFlash() {
  if (S.reduced) return;
  el.wrap.classList.remove('is-static');
  void el.wrap.offsetWidth; // restart the animation
  el.wrap.classList.add('is-static');
  clearTimeout(S.staticTimer);
  S.staticTimer = setTimeout(() => el.wrap.classList.remove('is-static'), 450);
}

function leaveTo(href) {
  S.cutting = true;
  clearInput();
  location.assign(href);
}

/* --- quick exit: the breaker trips ---------------------------------- */

async function quickExit(e) {
  if (e && (e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return; // new tab etc.
  const href = HOME.href;
  if (S.reduced) return; // let the link navigate immediately
  if (e) e.preventDefault();
  if (S.cutting) return;
  S.cutting = true;
  clearInput();
  const go = () => location.assign(href);
  const fallback = setTimeout(go, 3200);
  if (S.audio) S.audio.breaker();
  if (S.scene === 'corridor') { S.corridor = null; }
  setScene('cut');
  say(t('signalCut'), { toast: false });
  if (S.ready && S.map) {
    await S.map.tripBreaker();
  } else {
    root.classList.add('is-cut');
    await sleep(1100);
  }
  await sleep(450);
  clearTimeout(fallback);
  go();
}

// Restored from the back/forward cache after leaving → reset to a calm map.
addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  S.cutting = false;
  root.classList.remove('is-cut');
  if (S.ready) {
    S.map = S.mapMod.createStationMap({ seed: signal.seed, reducedMotion: S.reduced });
    syncMapExits();
    setScene('map');
  }
});

/* ------------------------------------------------------------------ */
/* HUD: Morse meter + state                                            */
/* ------------------------------------------------------------------ */

const hud = { letter: -1, pulse: NaN, state: '', decoys: -1, lock: '' };

function buildMeter() {
  el.meterLetters.textContent = '';
  signal.letters.forEach((L, i) => {
    const s = document.createElement('span');
    s.className = 'meter-letter' + (L.source === 'below' ? ' is-below' : '');
    s.textContent = L.ch;
    s.title = L.source === 'below' ? `${L.code} · ${t('fromBelow')}` : L.code;
    s.dataset.i = String(i);
    el.meterLetters.append(s);
  });
  hud.letter = -1;
  hud.pulse = NaN;
}

function updateHud(sample) {
  const li = sample.letterIndex;
  if (li !== hud.letter) {
    hud.letter = li;
    for (const s of el.meterLetters.children) s.classList.toggle('is-current', Number(s.dataset.i) === li);
    const L = signal.letters[li];
    el.meterPulses.textContent = '';
    el.meterPulses.classList.toggle('is-below', !!L && L.source === 'below');
    if (L) for (const ch of L.code) {
      const p = document.createElement('span');
      p.className = 'pulse' + (ch === '-' ? ' is-dash' : '');
      el.meterPulses.append(p);
    }
    hud.pulse = NaN;
  }
  const pulseKey = sample.pulseIndex * 4 + (sample.gap === 'intra' ? 1 : sample.gap === 'none' ? 0 : 2);
  if (pulseKey !== hud.pulse) {
    hud.pulse = pulseKey;
    // Lit = sounding now; done = already sent in this letter (only while the letter is in progress).
    const done = sample.gap === 'letter' || sample.gap === 'word' ? 0 : donePulses(sample);
    const kids = el.meterPulses.children;
    for (let i = 0; i < kids.length; i++) {
      kids[i].classList.toggle('is-on', i === sample.pulseIndex);
      kids[i].classList.toggle('is-done', i !== sample.pulseIndex && i < done);
    }
  }
  const h = S.corridor && S.corridor.getHud ? S.corridor.getHud() : {};
  const hunted = !!h.hunting && !sample.masked;
  const state = hunted ? 'hunted' : sample.masked ? (sample.source === 'below' ? 'knock' : 'crackle') : 'quiet';
  if (state !== hud.state) {
    hud.state = state;
    el.stateText.textContent = state === 'hunted' ? tx('hunted') : t(state === 'knock' ? 'stateKnock' : state === 'crackle' ? 'stateCrackle' : 'stateQuiet');
    el.state.classList.toggle('is-safe', state === 'knock' || state === 'crackle');
    el.state.classList.toggle('is-hunted', state === 'hunted');
  }
  // bolts in hand
  const decoys = h.decoys || 0;
  if (decoys !== hud.decoys) {
    hud.decoys = decoys;
    el.throwBtn.hidden = decoys < 1;
    el.padThrow.hidden = decoys < 1;
    el.throwCount.textContent = decoys > 1 ? `×${decoys}` : '';
  }
  // the locked door replaces the walking hint
  const lockKey = h.lock && !h.lock.open ? `${h.lock.letter}${h.lock.entered || ''}` : '';
  if (lockKey !== hud.lock) {
    hud.lock = lockKey;
    el.hint.textContent = lockKey ? tx('lockHint', { letter: h.lock.letter, code: prettyCode(h.lock.code) }) : t('hintWalk');
  }
  updateCoach(h);
  // a heartbeat that quickens as it closes in (sound only)
  if (S.audio && S.audio.heartbeat) S.audio.heartbeat(Math.max(h.aware || 0, h.listenerNear && !sample.masked ? 0.5 : 0));
}

/** Number of finished pulses in the current letter (from the timeline). */
function donePulses(sample) {
  const spans = S.timeline.pulses;
  let n = 0;
  for (const p of spans) if (p.letterIndex === sample.letterIndex && p.t1 <= sample.t) n++;
  return n;
}

/* ------------------------------------------------------------------ */
/* coach popups: where the mute is, how to walk, how to key the door    */
/* ------------------------------------------------------------------ */

const touchUI = () => matchMedia('(hover: none) and (pointer: coarse)').matches;
const coachEl = $('coach');
const stageCoach = { el: $('stage-coach'), title: $('stage-coach-title'), body: $('stage-coach-body'), kind: '', key: '' };
let coachTimer = 0;
let coachTarget = null;

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

/** Callout under a control, with an arrow pointing at it. */
function coachAt(target, title, body, ms = 6500) {
  coachTarget = target;
  $('coach-title').textContent = title;
  $('coach-body').textContent = body;
  coachEl.hidden = false;
  placeCoach();
  target.classList.add('is-coached');
  clearTimeout(coachTimer);
  coachTimer = setTimeout(hideCoach, ms);
  say(`${title}. ${body}`, { toast: false, key: 'coach-' + title });
}
function placeCoach() {
  if (coachEl.hidden || !coachTarget) return;
  const r = coachTarget.getBoundingClientRect();
  const w = coachEl.offsetWidth;
  const cx = r.left + r.width / 2;
  const left = Math.max(12, Math.min(innerWidth - w - 12, cx - w / 2));
  coachEl.style.left = `${Math.round(left)}px`;
  coachEl.style.top = `${Math.round(r.bottom + 14)}px`;
  $('coach-arrow').style.left = `${Math.round(cx - left)}px`;
}
function hideCoach() {
  coachEl.hidden = true;
  if (coachTarget) coachTarget.classList.remove('is-coached');
  coachTarget = null;
}
addEventListener('resize', placeCoach);

/** Card over the scene. `kind` lets updates replace the same card in place. */
function showStageCoach(kind, key, build) {
  stageCoach.kind = kind;
  if (stageCoach.key === key && !stageCoach.el.hidden) return;
  stageCoach.key = key;
  stageCoach.title.textContent = '';
  stageCoach.body.textContent = '';
  build(stageCoach.title, stageCoach.body);
  stageCoach.el.classList.toggle('is-door', kind === 'door');
  if (stageCoach.el.hidden) {
    stageCoach.el.hidden = false;
    say(stageCoach.el.innerText.replace(/\s+/g, ' ').trim(), { toast: false, key: 'stagecoach-' + kind });
  }
}
function hideStageCoach(kind) {
  if (kind && stageCoach.kind !== kind) return;
  stageCoach.el.hidden = true;
  stageCoach.kind = '';
  stageCoach.key = '';
}
$('stage-coach-close').addEventListener('click', () => {
  if (stageCoach.kind === 'move') S.moveCoachDone = true;
  if (stageCoach.kind === 'door') S.doorCoachDismissed = true;
  hideStageCoach();
  if (S.scene === 'corridor') el.stage.focus({ preventScroll: true });
});

function buildMoveCoach(title, body) {
  title.textContent = touchUI() ? tx('coachMoveTitleTouch') : tx('coachMoveTitle');
  const line = h('p');
  line.append(h('span', 'chip-walk', tx('coachWalk')), ` ${tx('coachWalkWhen')} · `, h('span', 'chip-stop', tx('coachStop')), ` ${tx('coachStopWhen')}`);
  body.append(line, h('p', 'coach-extra', tx('coachMeter')), h('p', 'coach-extra', tx('coachMoveAlt')));
}

function buildDoorCoach(lock, wrong) {
  return (title, body) => {
    title.textContent = tx('coachDoorTitle', { letter: lock.letter });
    const code = h('div', 'code');
    code.append(h('span', 'code-letter', lock.letter));
    const entered = lock.entered || '';
    [...lock.code].forEach((ch, i) => {
      const cls = 'sym ' + (ch === '-' ? 'sym-dash' : 'sym-dot') + (i < entered.length ? ' is-done' : i === entered.length ? ' is-next' : '');
      code.append(h('span', cls));
    });
    body.append(code);
    if (wrong) body.append(h('p', '', tx('coachDoorWrong')));
    body.append(h('p', '', touchUI() ? tx('coachDoorHowTouch') : tx('coachDoorHow')));
    if (!touchUI()) body.append(h('p', '', tx('coachDoorType', { letter: lock.letter })));
  };
}

/** Per-frame: decide which scene card (if any) should be up. */
function updateCoach(hudState) {
  const h0 = hudState || {};
  // door first: the most specific instruction wins
  if (h0.lock && !h0.lock.open && !S.doorCoachDismissed) {
    const wrong = !!(h0.lock.wrong || h0.lock.wrongT > 0) || S.lastWrong > performance.now() - 1400;
    showStageCoach('door', `${h0.lock.letter}|${h0.lock.entered || ''}|${wrong}`, buildDoorCoach(h0.lock, wrong));
    stageCoach.el.classList.toggle('is-wrong', wrong);
    return;
  }
  if (stageCoach.kind === 'door') hideStageCoach('door');
  // how to walk: after the opening shot, until the visitor has really moved
  if (!S.moveCoachDone && !h0.intro) {
    if ((h0.progress || 0) > (S.moveStart ?? (S.moveStart = h0.progress || 0)) + 0.035) {
      S.moveCoachDone = true;
      hideStageCoach('move');
      return;
    }
    showStageCoach('move', 'move-' + getLang(), buildMoveCoach);
  }
}

/* ------------------------------------------------------------------ */
/* main loop                                                           */
/* ------------------------------------------------------------------ */

let mapBuf = null;
let last = 0;

function frame(now) {
  requestAnimationFrame(frame);
  step(now);
}

/** Advance the clock, the active scene and the HUD to time `now` (ms), then draw. */
function step(now) {
  const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
  last = now;
  if (!S.ready) return;

  const prev = S.sigT;
  S.sigT += dt;
  const sample = S.timeline.sample(S.sigT);
  // The beacon is only heard in the corridor, where it's the cue to walk;
  // on the map and junction the theme music plays instead (the lamps still pulse).
  if (S.audio && S.audio.enabled && S.scene === 'corridor') {
    for (const ev of S.timeline.edges(prev, S.sigT)) {
      if (ev.pulse.source === 'below') { if (ev.type === 'on') S.audio.knock(ev.pulse.kind); }
      else S.audio.transmit(ev.type === 'on', 'radio');
    }
  }
  tickKey(now);

  if (S.scene === 'corridor' && S.corridor) {
    S.corridor.update(dt, sample, S.input);
    if (!cbuf || cbuf.c.width !== S.corridor.width || cbuf.c.height !== S.corridor.height) {
      cbuf = makeCanvas(S.corridor.width, S.corridor.height);
    }
    S.corridor.render(cbuf.g);
    present(cbuf.c);
    updateHud(sample);
  } else if (S.map) {
    S.map.update(dt, sample);
    S.map.render(mapBuf.g);
    present(mapBuf.c);
  }
}

function present(src) {
  g.imageSmoothingEnabled = false;
  g.drawImage(src, 0, 0, src.width, src.height, 0, 0, el.stage.width, el.stage.height);
}

/* ------------------------------------------------------------------ */
/* loading phase                                                       */
/* ------------------------------------------------------------------ */

function progress(p) {
  const pct = Math.round(Math.max(0, Math.min(1, p)) * 100);
  el.loaderFill.style.width = pct + '%';
  el.loaderBar.setAttribute('aria-valuenow', String(pct));
}

const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1200 }) : setTimeout(fn, 200));

async function load() {
  progress(0.12);
  // Every module was modulepreloaded by the HTML, so these resolve in parallel.
  let got = 0;
  const tick = (m) => { got++; progress(0.12 + (got / 5) * 0.68); return m; };
  const fontP = import('./font.js').then(tick);
  const mapP = import('./map.js').then(tick);
  const audioP = import('./audio.js').then(tick);
  const charsP = import('./characters.js').then(tick);
  const corridorP = import('./corridor.js').then(tick);
  // Nothing may reject unobserved (that would log an error).
  for (const p of [audioP, charsP, corridorP]) p.catch(() => {});

  try {
    [S.font, S.mapMod] = await Promise.all([fontP, mapP]);
    await nextFrame();
    S.map = S.mapMod.createStationMap({ seed: signal.seed, reducedMotion: S.reduced });
    mapBuf = makeCanvas(S.map.width, S.map.height);
    syncMapExits();
    progress(1);
  } catch (err) {
    // Never strand the visitor: the explanation and links already work.
    S.failed = true;
    el.loaderLabel.textContent = tx('offAir');
    el.findWay.closest('li').hidden = true;
    return;
  }

  S.ready = true;
  root.classList.add('is-ready');
  if (S.scene === 'loading') setScene('map');
  else setStageAspect();
  const intro = S.map.intro();
  if (S.visits >= 2) setTimeout(() => say(tx('remembers', { n: S.visits }), { key: 'remembers', toast: false }), 900);

  audioP.then((m) => { if (!S.audio) S.audio = m.createAudio(); syncMusic(); }).catch(() => {});

  // The corridor's sprites and art bake off the critical path.
  S.gameLoaded = Promise.all([charsP, corridorP]).then(([charMod, corridorMod]) => new Promise((resolve) => {
    S.corridorMod = corridorMod;
    idle(() => {
      try {
        S.characters = charMod.createCharacters();
        S.gameReady = true;
      } catch { /* corridor unavailable: the exits still work */ }
      resolve();
      idle(prebuildCorridor);
    });
  })).catch(() => {});

  if (S.pendingFind && !S.cutting) {
    S.pendingFind = false;
    el.findWay.removeAttribute('aria-busy');
    await intro;
    findWay();
  }
}

/* ------------------------------------------------------------------ */
/* input                                                               */
/* ------------------------------------------------------------------ */

function clearInput() {
  S.input.left = false;
  S.input.right = false;
  el.padBack.classList.remove('is-held');
  el.padWalk.classList.remove('is-held');
}

function menuItems() {
  const panel = el.panels[S.scene === 'loading' ? 'map' : S.scene];
  if (!panel) return [];
  return [...panel.querySelectorAll('.menu .menu-item')].filter((n) => n.offsetParent !== null);
}

function moveMenu(dir) {
  const items = menuItems();
  if (!items.length) return;
  let i = items.indexOf(document.activeElement);
  i = i < 0 ? (dir > 0 ? 0 : items.length - 1) : (i + dir + items.length) % items.length;
  items[i].focus();
  for (const it of items) it.classList.toggle('is-active', it === items[i]);
  S.audio && S.audio.ui('move');
}

const WALK_RIGHT = new Set(['ArrowRight', 'd', 'D']);
const WALK_LEFT = new Set(['ArrowLeft', 'a', 'A']);

addEventListener('keydown', (e) => {
  const target = e.target;
  if (notesDialog.open) return;
  if (e.key === 'Escape') {
    if (S.scene === 'junction' || S.scene === 'corridor') { e.preventDefault(); backToMap(); }
    return;
  }
  if (isTyping(target)) return;

  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typed(e.key);
  const lockOpen = S.scene === 'corridor' && S.corridor && S.corridor.getHud && S.corridor.getHud().lock && !S.corridor.getHud().lock.open;
  if ((e.key === 'm' || e.key === 'M') && !e.repeat && !lockOpen) { setSound(!(S.audio && S.audio.enabled)); return; }

  if (S.scene === 'corridor' && S.corridor) {
    if (S.corridor.skipIntro) S.corridor.skipIntro(); // any key ends the opening shot
    const h = S.corridor.getHud ? S.corridor.getHud() : {};
    if (h.lock && !h.lock.open && /^[a-z0-9]$/i.test(e.key) && S.corridor.letterTyped) {
      if (!e.repeat) S.corridor.letterTyped(e.key.toUpperCase());
      e.preventDefault();
      return;
    }
    if ((e.key === 'e' || e.key === 'E') && !e.repeat) { throwDecoy(); e.preventDefault(); return; }
  }

  if (S.scene === 'corridor') {
    if (WALK_RIGHT.has(e.key)) { S.input.right = true; el.padWalk.classList.add('is-held'); e.preventDefault(); }
    else if (WALK_LEFT.has(e.key)) { S.input.left = true; el.padBack.classList.add('is-held'); e.preventDefault(); }
  } else if (S.scene === 'map' || S.scene === 'loading' || S.scene === 'junction') {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveMenu(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveMenu(-1); }
  }

  if (e.key === ' ' && !isInteractive(target) && !e.repeat) {
    e.preventDefault();
    keyDown();
  }
});

addEventListener('keyup', (e) => {
  if (WALK_RIGHT.has(e.key)) { S.input.right = false; el.padWalk.classList.remove('is-held'); }
  if (WALK_LEFT.has(e.key)) { S.input.left = false; el.padBack.classList.remove('is-held'); }
  if (e.key === ' ') keyUp();
});
addEventListener('blur', () => { clearInput(); keyUp(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearInput(); keyUp(); if (S.audio) S.audio.transmit(false, 'radio'); }
});

function holdButton(btn, on, off) {
  const down = (e) => { e.preventDefault(); btn.classList.add('is-held'); try { btn.setPointerCapture(e.pointerId); } catch { /* noop */ } on(); };
  const up = () => { btn.classList.remove('is-held'); off(); };
  btn.addEventListener('pointerdown', down);
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', up);
  btn.addEventListener('lostpointercapture', up);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  btn.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); e.stopPropagation(); btn.classList.add('is-held'); on(); } });
  btn.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); up(); } });
  btn.addEventListener('blur', up);
}
holdButton(el.padWalk, () => { S.input.right = true; }, () => { S.input.right = false; });
holdButton(el.padBack, () => { S.input.left = true; }, () => { S.input.left = false; });
holdButton(el.padKey, () => keyDown(), () => keyUp());

/** Flick a bolt: a noise somewhere else for the listener to chase. */
function throwDecoy() {
  if (S.scene !== 'corridor' || !S.corridor || !S.corridor.throwDecoy) return;
  S.corridor.throwDecoy();
}
el.throwBtn.addEventListener('click', throwDecoy);
el.padThrow.addEventListener('click', throwDecoy);

// Clicking a door on the junction close-up picks it.
el.stage.addEventListener('click', (e) => {
  if (S.scene !== 'junction' || !S.map || !S.map.hitTest) return;
  const r = el.stage.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * S.map.width;
  const y = ((e.clientY - r.top) / r.height) * S.map.height;
  const id = S.map.hitTest(x, y);
  const exit = id && exitList().find((x2) => x2.id === id);
  if (exit) enterCorridor(exit);
});

for (const item of document.querySelectorAll('#menu-map .menu-item')) {
  const mark = () => { for (const it of menuItems()) it.classList.toggle('is-active', it === item); };
  item.addEventListener('mouseenter', mark);
  item.addEventListener('focus', mark);
}

el.findWay.addEventListener('click', findWay);
el.easyOut.addEventListener('click', quickExit);
$('back-map-1').addEventListener('click', backToMap);
$('back-map-2').addEventListener('click', backToMap);

el.slow.addEventListener('click', () => {
  S.slow = !S.slow;
  el.slow.setAttribute('aria-pressed', String(S.slow));
  el.slow.classList.remove('is-suggested');
  const old = S.timeline;
  S.timeline = makeTimeline(signal.letters, S.slow);
  S.sigT = (S.sigT % old.duration) * (S.timeline.duration / old.duration);
  if (S.audio) S.audio.transmit(false, 'radio');
  if (S.corridor && S.corridor.setTimeline) S.corridor.setTimeline(S.timeline);
  buildMeter();
});

/* ------------------------------------------------------------------ */
/* sound + language                                                    */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* sound: silent on arrival; "Find your way back" (a click) turns it on */
/* unless the visitor has chosen silence before. M toggles anytime.     */
/* ------------------------------------------------------------------ */

const MUTE_KEY = '404-muted';
const prefersSilence = () => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } };

async function setSound(on, { remember = true } = {}) {
  if (!S.audio) {
    try { S.audio = (await import('./audio.js')).createAudio(); syncMusic(); } catch { return; }
  }
  await S.audio.setEnabled(on);
  el.sound.setAttribute('aria-pressed', String(S.audio.enabled));
  el.sound.setAttribute('aria-label', S.audio.enabled ? t('soundOn') : t('soundOff'));
  el.sound.classList.toggle('is-on', S.audio.enabled);
  if (S.audio.enabled) S.audio.ambience(S.scene === 'corridor' ? 'corridor' : S.scene === 'cut' ? 'off' : 'map');
  if (remember) { try { localStorage.setItem(MUTE_KEY, S.audio.enabled ? '0' : '1'); } catch { /* private mode */ } }
}

el.sound.addEventListener('click', () => { hideCoach(); setSound(!(S.audio && S.audio.enabled)); });

/** The theme plays on the map and junction (once sound is on), never in the corridor. */
function syncMusic() {
  if (S.audio && S.audio.music) S.audio.music(S.scene === 'map' || S.scene === 'junction' || S.scene === 'loading');
}

/** Called from the click on "Find your way back": that gesture is what lets sound start. */
function soundOnPlay() {
  if (S.audio && S.audio.enabled) return;
  if (prefersSilence()) return;
  setSound(true, { remember: false }).then(() => {
    if (S.audio && S.audio.enabled) coachAt(el.sound, tx('coachSoundOn'), tx('coachSoundOnBody'));
  });
}

/** In the corridor with sound off: point at the speaker once per visit. */
function soundOffNudge() {
  if (S.soundNudged || (S.audio && S.audio.enabled)) return;
  S.soundNudged = true;
  setTimeout(() => {
    if (S.scene === 'corridor' && !(S.audio && S.audio.enabled)) coachAt(el.sound, tx('coachSoundOff'), tx('coachSoundOffBody'), 7000);
  }, 1800);
}

el.lang.addEventListener('click', () => {
  const i = LANGS.findIndex((l) => l.code === getLang());
  setLang(LANGS[(i + 1) % LANGS.length].code);
  applyText();
  if (S.scene === 'corridor') buildMeter();
});

/* ------------------------------------------------------------------ */
/* the secret: SOS (typed, or tapped on the telegraph key)             */
/* ------------------------------------------------------------------ */

let typedBuf = '';
function typed(ch) {
  typedBuf = (typedBuf + ch.toLowerCase()).slice(-6);
  if (typedBuf.endsWith('sos')) { typedBuf = ''; unlockSecret(); }
}

const key = { down: false, t0: 0, code: '', lastUp: 0, letters: '' };
function keyDown() {
  if (key.down) return;
  key.down = true;
  key.t0 = performance.now();
  if (S.audio) S.audio.key(true);
  el.padKey.classList.add('is-held');
}
function keyUp() {
  if (!key.down) return;
  key.down = false;
  const held = (performance.now() - key.t0) / 1000;
  key.code += held < 0.25 ? '.' : '-';
  key.lastUp = performance.now();
  if (S.audio) S.audio.key(false);
  el.padKey.classList.remove('is-held');
  if (S.scene === 'corridor' && S.corridor && S.corridor.keyed) S.corridor.keyed(key.code.slice(-1));
  showKeyed();
}
function tickKey(now) {
  if (key.down || !key.code) return;
  const idle = (now - key.lastUp) / 1000;
  if (idle > 0.7) {
    const ch = decodeMorse(key.code);
    key.code = '';
    if (ch) {
      key.letters = (key.letters + ch.toLowerCase()).slice(-6);
      if (key.letters.endsWith('sos')) { key.letters = ''; unlockSecret(); return; }
      showKeyed(ch);
    }
  }
  if (idle > 3 && key.letters) key.letters = '';
}
function showKeyed(ch) {
  const pretty = (key.letters.toUpperCase() + (ch ? '' : ' ' + key.code.replace(/\./g, '·').replace(/-/g, '−'))).trim();
  if (!pretty) return;
  el.toast.textContent = pretty;
  el.toast.classList.remove('is-danger');
  el.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-on'), 1800);
}

function unlockSecret() {
  if (S.cutting) return;
  const first = !S.secret;
  S.secret = true;
  say(t('sosHeard'), { danger: true, key: 'sos' });
  // The floor answers ··· −−− ··· (the corridor plays its own knocks in sync with the animation).
  if (S.audio && S.audio.enabled && !(S.scene === 'corridor' && S.corridor)) {
    const u = 150;
    const pattern = ['dot', 'dot', 'dot', 'gap', 'dash', 'dash', 'dash', 'gap', 'dot', 'dot', 'dot'];
    let at = 400;
    for (const p of pattern) {
      if (p === 'gap') { at += u * 3; continue; }
      setTimeout(() => S.audio && S.audio.knock(p), at);
      at += (p === 'dash' ? 3 : 1) * u + u;
    }
  }
  if (S.corridor && S.corridor.secretAnswer) S.corridor.secretAnswer();
  if (!first) return;
  el.secretItem.hidden = false;
  el.secretLink.href = SECRET.href;
  syncMapExits();
  buildExitMenu();
  setTimeout(() => say(t('secretUnlocked', { path: SECRET.path }), { key: 'secret' }), 2600);
}

/* ------------------------------------------------------------------ */
/* guestbook of the lost                                               */
/* ------------------------------------------------------------------ */

function buildNoteSelects() {
  const lang = getLang();
  const fill = (sel, parts, which) => {
    const keep = sel.value;
    sel.textContent = '';
    parts.forEach((_, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = notePartLabel(which, i, lang);
      sel.append(o);
    });
    if (keep) sel.value = keep;
  };
  fill(el.noteA, NOTE_PARTS.a, 'a');
  fill(el.noteB, NOTE_PARTS.b, 'b');
  updateNotePreview();
}

function updateNotePreview() {
  el.notePreview.textContent = '“' + noteText(Number(el.noteA.value || 0), Number(el.noteB.value || 0), getLang()) + '”';
}
el.noteA.addEventListener('change', updateNotePreview);
el.noteB.addEventListener('change', updateNotePreview);

function localNotes() {
  try { return JSON.parse(localStorage.getItem('404-notes') || '[]'); } catch { return []; }
}

function renderNotes() {
  const list = S.notes.slice(0, 5);
  el.notesList.textContent = '';
  for (const n of list) {
    const li = document.createElement('li');
    li.textContent = noteText(n.a, n.b, getLang());
    el.notesList.append(li);
  }
  el.notesCount.textContent = S.notes.length ? ` ${S.notesCount || S.notes.length}` : '';
  if (S.corridor && S.corridor.setNotes) S.corridor.setNotes(wallNotes());
}

/** Notes chalked on the corridor wall: Latin-script text (the pixel font has no Devanagari). */
function wallNotes() {
  const lang = getLang() === 'es' ? 'es' : 'en';
  return S.notes.slice(0, 4).map((n) => ({ text: noteText(n.a, n.b, lang) }));
}

async function loadNotes() {
  S.notes = localNotes();
  try {
    const res = await fetch('/api/notes', { headers: { accept: 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      if (data && data.enabled) {
        S.notesEnabled = true;
        S.notes = Array.isArray(data.notes) ? data.notes : [];
        S.notesCount = data.count;
      }
    }
  } catch { /* offline: local notes only */ }
  renderNotes();
}

/* Anti-spam: one note every 5 minutes, three a day, never twice in a row the same (the server enforces it too). */
const NOTE_COOLDOWN = 5 * 60 * 1000;
const NOTE_DAILY = 3;
function noteLog() {
  try {
    const log = JSON.parse(localStorage.getItem('404-note-log') || '[]').filter((t) => typeof t === 'number' && Date.now() - t < 864e5);
    return log;
  } catch { return []; }
}
function noteBlocked() {
  const log = noteLog();
  const last = log.length ? Math.max(...log) : 0;
  if (Date.now() - last < NOTE_COOLDOWN) return tx('noteCooldown', { n: Math.max(1, Math.ceil((NOTE_COOLDOWN - (Date.now() - last)) / 60000)) });
  if (log.length >= NOTE_DAILY) return tx('noteDaily');
  return '';
}
function logNote() {
  try { localStorage.setItem('404-note-log', JSON.stringify([...noteLog(), Date.now()])); } catch { /* private mode */ }
}
const noteSend = el.notesForm.querySelector('.notes-send');
function syncNoteButton(explain = true) {
  const why = noteBlocked();
  noteSend.disabled = !!why || !!S.noteSending;
  noteSend.setAttribute('aria-disabled', String(noteSend.disabled));
  if (why && explain && !S.noteSending) el.notesStatus.textContent = why;
}
$('notes-open').addEventListener('click', () => syncNoteButton());
setInterval(() => { if (notesDialog.open) syncNoteButton(false); }, 15000);

el.notesForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (S.noteSending) return;
  const why = noteBlocked();
  if (why) { el.notesStatus.textContent = why; syncNoteButton(); return; }
  const a = Number(el.noteA.value), b = Number(el.noteB.value);
  if (S.notes[0] && S.notes[0].a === a && S.notes[0].b === b) { el.notesStatus.textContent = tx('noteDup'); return; }
  const note = { a, b, ts: Date.now() };
  let saved = false;
  S.noteSending = true;
  syncNoteButton();
  try {
    if (S.notesEnabled) {
      try {
        const res = await fetch('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a, b }) });
        const data = res.ok ? await res.json() : null;
        if (data && data.ok) saved = true;
        else if (data && data.reason) {
          const msg = { slow: tx('noteCooldown', { n: Math.ceil((data.retryIn || 300) / 60) }), limit: tx('noteDaily'), duplicate: tx('noteDup'), busy: tx('noteBusy') }[data.reason];
          if (msg) { el.notesStatus.textContent = msg; return; }
        }
      } catch { /* fall through to local */ }
    }
  } finally {
    S.noteSending = false;
  }
  logNote();
  syncNoteButton(false); // keep the "saved" message; the reason shows on the next attempt
  if (!saved) {
    const mine = [note, ...localNotes()].slice(0, 12);
    try { localStorage.setItem('404-notes', JSON.stringify(mine)); } catch { /* private mode */ }
  }
  S.notes = [note, ...S.notes];
  if (S.notesCount) S.notesCount += 1;
  renderNotes();
  el.notesStatus.textContent = saved ? t('noteSaved') : t('noteLocal');
});

/* ------------------------------------------------------------------ */
/* online / offline, reduced motion, resize                            */
/* ------------------------------------------------------------------ */

function syncOnline() {
  const off = navigator.onLine === false;
  el.offline.hidden = !off;
  el.explain.textContent = off ? t('offlineExplain') : t('explain');
}
addEventListener('online', syncOnline);
addEventListener('offline', syncOnline);

const rm = matchMedia('(prefers-reduced-motion: reduce)');
const onRm = () => { S.reduced = rm.matches; };
if (rm.addEventListener) rm.addEventListener('change', onRm); else if (rm.addListener) rm.addListener(onRm);

if ('ResizeObserver' in window) new ResizeObserver(() => sizeStage()).observe(el.wrap);
addEventListener('resize', () => { if (S.scene === 'corridor') setStageAspect(); else sizeStage(); });

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

/* notes dialog */
const notesDialog = $('notes');
$('notes-open').addEventListener('click', () => {
  if (typeof notesDialog.showModal === 'function') notesDialog.showModal();
  else notesDialog.setAttribute('open', '');
});

/* Hold the scene to walk (mouse and touch): most of the stage walks forward, the left quarter steps back. */
let stagePointer = null;
el.stage.addEventListener('pointerdown', (e) => {
  if (S.scene !== 'corridor' || e.button > 0) return;
  e.preventDefault();
  if (S.corridor && S.corridor.skipIntro) S.corridor.skipIntro();
  const r = el.stage.getBoundingClientRect();
  const forward = (e.clientX - r.left) / r.width > 0.25;
  stagePointer = e.pointerId;
  try { el.stage.setPointerCapture(e.pointerId); } catch { /* noop */ }
  if (forward) S.input.right = true; else S.input.left = true;
  el.stage.focus({ preventScroll: true });
});
const releaseStage = (e) => {
  if (stagePointer === null || e.pointerId !== stagePointer) return;
  stagePointer = null;
  S.input.right = false;
  S.input.left = false;
};
el.stage.addEventListener('pointerup', releaseStage);
el.stage.addEventListener('pointercancel', releaseStage);
el.stage.addEventListener('lostpointercapture', releaseStage);
el.stage.addEventListener('contextmenu', (e) => { if (S.scene === 'corridor') e.preventDefault(); });

S.visits = countVisit();
setLang(detectLang());
applyText();
syncOnline();
setScene('loading');
el.findWay.classList.add('is-active');
requestAnimationFrame(frame);
load();

idle(() => {
  loadNotes();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !local) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
});

// ?debug exposes state for automated play-testing (tools/, never linked).
if (new URLSearchParams(location.search).has('debug')) { window.__404 = S; window.__404step = step; }

// One note for the curious (not an error).
console.log(
  '%c STATION 404 · NIGHT LOG %c\nSomething under the floor knows Morse.\nIf you are lost, tell it:  ··· −−− ···',
  'background:#f5a524;color:#0c0908;font-weight:bold;padding:2px 6px',
  'color:#c9ad7b',
);
