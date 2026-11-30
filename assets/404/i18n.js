// 404 — i18n ("Lost in three languages").
// English, Hindi (हिन्दी) and Spanish (Español). Plain ES module, no deps.
//
//   import { LANGS, detectLang, setLang, getLang, t, NOTE_PARTS, noteText } from './i18n.js';
//   setLang(detectLang(), { persist: false });   // boot: follow the visitor, don't pin it yet
//   t('pageNotFound', { path: '/wrok' });         // "Page not found: /wrok"
//   t('notesCount', { n: 1 });                    // uses the `_one` variant when n === 1
//
// Missing keys fall back to English, then to the key itself. `{name}` placeholders are
// replaced from `params`; unknown placeholders are left visible so mistakes are obvious.
// Hindi is DOM text only: the Signal404 pixel font covers Latin + Spanish, not Devanagari,
// so Hindi strings should be rendered with a system font (never drawn into the canvas).
//
// setLang() dispatches a `langchange` CustomEvent on `document` ({ detail: { lang } }).

export const LANGS = [
  { code: 'en', label: 'EN', name: 'English' },
  { code: 'hi', label: 'हिं', name: 'हिन्दी' },
  { code: 'es', label: 'ES', name: 'Español' },
];

const CODES = LANGS.map((l) => l.code);
const STORAGE_KEY = 'lang';

// Morse SOS spelled with glyphs the pixel font has (middle dot + en dash).
const SOS = '··· ––– ···';

export const STRINGS = {
  en: {
    loadingTuning: 'Tuning in…',
    loadingLabel: 'Loading the station',
    pageNotFound: 'Page not found: {path}',
    explain: 'Nothing lives at this address. It may be a typo, an old link, or a page that moved.',
    offlineExplain: 'No signal — you’re offline. This page still works; the way home will open once you’re back online.',
    didYouMean: 'Did you mean {label}?',
    findWay: 'Find your way back',
    easyOut: 'Take the easy way out',
    homeTag: '[Home]',
    chooseExit: 'Choose your exit',
    exitHome: 'Home',
    followKnocking: 'Follow the knocking',
    backToMap: 'Back to the map',
    goHome: 'Go home',
    soundOn: 'Sound on',
    soundOff: 'Sound off',
    slowSignal: 'Slow signal',
    hintWalk: 'Walk while the transmitter crackles. Stop when it goes quiet.',
    hintKeys: 'Hold → or D to walk · ← to step back · Esc for the map',
    hintTouch: 'Hold ▶ to walk. Let go when it goes quiet.',
    stateCrackle: 'CRACKLE — WALK',
    stateKnock: 'KNOCKING — WALK',
    stateQuiet: 'QUIET — STOP',
    looseBoard: 'Loose board — cross it on a long pulse ▬',
    creak: 'A board creaked. Something is crawling toward the sound.',
    near: 'It’s right below you. Wait for the crackle.',
    caught: 'It heard you. Back to the last lamp.',
    checkpoint: 'The lamp is warm here.',
    door: 'The door gives. Opening {label}…',
    signalCut: 'Signal cut. Returning home.',
    skipOffer: 'Skip the corridor — open {label}',
    sosHeard: `Something under the floor knocked back: ${SOS}`,
    secretUnlocked: 'A hatch in the floor creaks open: {path}',
    noteTitle: 'Leave a note under the floor',
    notePrompt: 'For the next person who gets lost here:',
    noteSend: 'Scratch it in',
    noteSaved: 'Your note is under the floor now.',
    noteLocal: 'Kept on this device — the guestbook is offline.',
    noteSlow: 'The floor needs a moment. Try again shortly.',
    noteFailed: 'The note didn’t take. Try again.',
    noteCancel: 'Never mind',
    notesEmpty: 'No notes yet. Be the first to leave one.',
    notesCount: '{n} notes under the floor',
    notesCount_one: '1 note under the floor',
    language: 'Language',
    signal: 'Signal',
    fromBelow: 'answered from below',
    menuHint: '↑ ↓ to choose · Enter to select',
    mapLabel: 'Evacuation map of Station 404. The corridors spell 404.',
    corridorLabel: 'Corridor. You walk above; something listens below.',
    lore: 'Station 404 keys every lost address as a Morse call sign, so lost people can find their way home. Something under the floor listens for footsteps.',
    credits: 'Made for the haX.baby 404 Hackathon.',
    offline: 'Offline',
    progress: '{pct}% to the door',
    caughtCount: 'Caught {n}×',
  },

  hi: {
    loadingTuning: 'सिग्नल पकड़ रहे हैं…',
    loadingLabel: 'स्टेशन लोड हो रहा है',
    pageNotFound: 'पेज नहीं मिला: {path}',
    explain: 'इस पते पर कोई नहीं रहता। हो सकता है स्पेलिंग में गलती हो, लिंक पुराना हो, या पेज कहीं और चला गया हो।',
    offlineExplain: 'सिग्नल नहीं है — आप ऑफ़लाइन हैं। यह पेज फिर भी चलेगा; ऑनलाइन होते ही घर का रास्ता खुल जाएगा।',
    didYouMean: 'क्या आप {label} ढूँढ रहे थे?',
    findWay: 'वापसी का रास्ता ढूँढें',
    easyOut: 'आसान रास्ते से निकलें',
    homeTag: '[होम]',
    chooseExit: 'अपना दरवाज़ा चुनें',
    exitHome: 'होम',
    followKnocking: 'दस्तक के पीछे चलें',
    backToMap: 'नक्शे पर वापस',
    goHome: 'होम पर जाएँ',
    soundOn: 'आवाज़ चालू',
    soundOff: 'आवाज़ बंद',
    slowSignal: 'धीमा सिग्नल',
    hintWalk: 'जब तक ट्रांसमीटर खड़खड़ाए, चलते रहें। सन्नाटा हो तो रुक जाएँ।',
    hintKeys: 'चलने के लिए → या D दबाए रखें · पीछे हटने के लिए ← · नक्शे के लिए Esc',
    hintTouch: 'चलने के लिए ▶ दबाए रखें। सन्नाटा हो तो छोड़ दें।',
    stateCrackle: 'खड़खड़ — चलें',
    stateKnock: 'दस्तक — चलें',
    stateQuiet: 'सन्नाटा — रुकें',
    looseBoard: 'ढीला तख़्ता — इसे लंबे सिग्नल ▬ पर ही पार करें',
    creak: 'तख़्ता चरमराया। कोई चीज़ आवाज़ की ओर रेंग रही है।',
    near: 'वह ठीक आपके नीचे है। खड़खड़ का इंतज़ार करें।',
    caught: 'उसने सुन लिया। पिछले लैंप पर वापस।',
    checkpoint: 'यहाँ लैंप अब भी गरम है।',
    door: 'दरवाज़ा खुल गया। {label} पर ले जा रहे हैं…',
    signalCut: 'सिग्नल कट गया। होम पर लौट रहे हैं।',
    skipOffer: 'गलियारा छोड़ें — सीधे {label} खोलें',
    sosHeard: `फ़र्श के नीचे से किसी ने जवाब में दस्तक दी: ${SOS}`,
    secretUnlocked: 'फ़र्श में एक चोर दरवाज़ा चरमराकर खुला: {path}',
    noteTitle: 'फ़र्श के नीचे एक पर्ची छोड़ जाएँ',
    notePrompt: 'यहाँ अगली बार जो भटके, उसके लिए:',
    noteSend: 'खुरचकर लिख दें',
    noteSaved: 'आपकी पर्ची अब फ़र्श के नीचे है।',
    noteLocal: 'इसी डिवाइस पर रखी गई — गेस्टबुक अभी ऑफ़लाइन है।',
    noteSlow: 'फ़र्श को थोड़ा वक़्त चाहिए। ज़रा रुककर फिर कोशिश करें।',
    noteFailed: 'पर्ची नहीं पहुँची। फिर कोशिश करें।',
    noteCancel: 'रहने दें',
    notesEmpty: 'अभी कोई पर्ची नहीं है। पहली पर्ची आप छोड़ें।',
    notesCount: 'फ़र्श के नीचे {n} पर्चियाँ',
    notesCount_one: 'फ़र्श के नीचे 1 पर्ची',
    language: 'भाषा',
    signal: 'सिग्नल',
    fromBelow: 'नीचे से जवाब आया',
    menuHint: 'चुनने के लिए ↑ ↓ · आगे बढ़ने के लिए Enter',
    mapLabel: 'स्टेशन 404 का निकासी नक्शा। गलियारे मिलकर 404 लिखते हैं।',
    corridorLabel: 'गलियारा। आप ऊपर चल रहे हैं; नीचे कोई सुन रहा है।',
    lore: 'स्टेशन 404 हर खोए हुए पते को मोर्स कॉल साइन में बदलकर प्रसारित करता है, ताकि भटके हुए लोग घर का रास्ता ढूँढ सकें। फ़र्श के नीचे कोई क़दमों की आहट सुनता रहता है।',
    credits: 'haX.baby 404 हैकाथॉन के लिए बनाया गया।',
    offline: 'ऑफ़लाइन',
    progress: 'दरवाज़े तक {pct}%',
    caughtCount: '{n}× पकड़े गए',
  },

  es: {
    loadingTuning: 'Sintonizando…',
    loadingLabel: 'Cargando la estación',
    pageNotFound: 'Página no encontrada: {path}',
    explain: 'En esta dirección no vive nada. Puede ser una errata, un enlace antiguo o una página que se mudó.',
    offlineExplain: 'Sin señal: no tienes conexión. Esta página sigue funcionando; el camino a casa se abrirá cuando vuelvas a conectarte.',
    didYouMean: '¿Quisiste decir {label}?',
    findWay: 'Encuentra el camino de vuelta',
    easyOut: 'Toma la salida fácil',
    homeTag: '[Inicio]',
    chooseExit: 'Elige tu salida',
    exitHome: 'Inicio',
    followKnocking: 'Sigue los golpes',
    backToMap: 'Volver al mapa',
    goHome: 'Ir al inicio',
    soundOn: 'Con sonido',
    soundOff: 'Sin sonido',
    slowSignal: 'Señal lenta',
    hintWalk: 'Camina mientras el transmisor crepita. Detente cuando se haga el silencio.',
    hintKeys: 'Mantén → o D para caminar · ← para retroceder · Esc para el mapa',
    hintTouch: 'Mantén ▶ para caminar. Suelta cuando se haga el silencio.',
    stateCrackle: 'CREPITA — CAMINA',
    stateKnock: 'GOLPES — CAMINA',
    stateQuiet: 'SILENCIO — ALTO',
    looseBoard: 'Tabla suelta — crúzala con un pulso largo ▬',
    creak: 'Una tabla crujió. Algo se arrastra hacia el sonido.',
    near: 'Está justo debajo de ti. Espera el crepitar.',
    caught: 'Te oyó. De vuelta a la última lámpara.',
    checkpoint: 'Aquí la lámpara aún está tibia.',
    door: 'La puerta cede. Abriendo {label}…',
    signalCut: 'Señal cortada. Volviendo al inicio.',
    skipOffer: 'Saltar el pasillo — abrir {label}',
    sosHeard: `Algo bajo el suelo respondió con golpes: ${SOS}`,
    secretUnlocked: 'Una trampilla del suelo se abre con un crujido: {path}',
    noteTitle: 'Deja una nota bajo el suelo',
    notePrompt: 'Para la próxima persona que se pierda aquí:',
    noteSend: 'Grábala',
    noteSaved: 'Tu nota ya está bajo el suelo.',
    noteLocal: 'Guardada en este dispositivo — el libro de visitas está desconectado.',
    noteSlow: 'El suelo necesita un momento. Inténtalo de nuevo en un rato.',
    noteFailed: 'La nota no llegó. Inténtalo otra vez.',
    noteCancel: 'Mejor no',
    notesEmpty: 'Aún no hay notas. Deja la primera.',
    notesCount: '{n} notas bajo el suelo',
    notesCount_one: '1 nota bajo el suelo',
    language: 'Idioma',
    signal: 'Señal',
    fromBelow: 'respuesta desde abajo',
    menuHint: '↑ ↓ para elegir · Enter para aceptar',
    mapLabel: 'Plano de evacuación de la Estación 404. Los pasillos forman 404.',
    corridorLabel: 'Pasillo. Tú caminas arriba; algo escucha abajo.',
    lore: 'La Estación 404 transmite cada dirección perdida como un indicativo Morse, para que la gente perdida encuentre el camino a casa. Algo bajo el suelo escucha los pasos.',
    credits: 'Hecho para el 404 Hackathon de haX.baby.',
    offline: 'Sin conexión',
    progress: '{pct}% hasta la puerta',
    caughtCount: 'Te atrapó {n}×',
  },
};

// ---------------------------------------------------------------------------
// Language state

function isSupported(code) {
  return typeof code === 'string' && CODES.includes(code);
}

/** Best guess for this visitor: ?lang= → saved choice → browser languages → 'en'. */
export function detectLang() {
  try {
    const q = new URLSearchParams(globalThis.location?.search || '').get('lang');
    if (isSupported(q)) return q;
  } catch { /* no location (tests) */ }

  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (isSupported(saved)) return saved;
  } catch { /* storage blocked (private mode, sandboxed iframe) */ }

  const nav = globalThis.navigator;
  const prefs = nav ? (nav.languages && nav.languages.length ? nav.languages : [nav.language]) : [];
  for (const tag of prefs) {
    const base = String(tag || '').toLowerCase().split('-')[0];
    if (isSupported(base)) return base;
  }
  return 'en';
}

let current = detectLang();

/** Current language code. */
export function getLang() {
  return current;
}

/**
 * Switch language. Persists to localStorage unless `persist: false`, updates <html lang>,
 * and dispatches `langchange` on document. Unknown codes fall back to 'en'.
 */
export function setLang(code, { persist = true } = {}) {
  current = isSupported(code) ? code : 'en';
  if (persist) {
    try { globalThis.localStorage?.setItem(STORAGE_KEY, current); } catch { /* storage blocked */ }
  }
  const doc = globalThis.document;
  if (doc) {
    doc.documentElement.lang = current;
    try { doc.dispatchEvent(new CustomEvent('langchange', { detail: { lang: current } })); } catch { /* old engines */ }
  }
  return current;
}

/** Fill `{name}` placeholders from params; unknown names stay as-is. */
function fill(str, params) {
  if (!params) return str;
  return str.replace(/\{(\w+)\}/g, (m, name) => (params[name] != null ? String(params[name]) : m));
}

/**
 * Translate `key` into the current language (or `lang`).
 * When params.n === 1 and a `<key>_one` string exists, that singular form is used.
 */
export function t(key, params, lang = current) {
  const table = STRINGS[lang] || STRINGS.en;
  const singular = params && Number(params.n) === 1 ? `${key}_one` : null;
  const str =
    (singular && (table[singular] ?? STRINGS.en[singular])) ??
    table[key] ??
    STRINGS.en[key] ??
    key;
  return fill(str, params);
}

// ---------------------------------------------------------------------------
// Guestbook notes: templated only (no free text). A note is a pair of indices
// { a, b } into NOTE_PARTS. Each `a` entry is a per-language template with a `{b}` slot,
// because word order differs: Hindi puts the object first and needs postpositions,
// so its `b` fragments are stored in the oblique case (सन्नाटा → सन्नाटे).

export const NOTE_PARTS = {
  a: [
    { en: 'Listen for {b}', hi: '{b} पर कान लगाए रखना', es: 'Escucha {b}' },
    { en: 'Don’t trust {b}', hi: '{b} पर भरोसा मत करना', es: 'No confíes en {b}' },
    { en: 'Walk with {b}', hi: '{b} के साथ चलना', es: 'Camina con {b}' },
    { en: 'Wait for {b}', hi: '{b} का इंतज़ार करना', es: 'Espera {b}' },
    { en: 'It hears {b}', hi: 'वह {b} को सुनता है', es: 'Oye {b}' },
    { en: 'Thank you for {b}', hi: '{b} के लिए शुक्रिया', es: 'Gracias por {b}' },
    { en: 'Beware of {b}', hi: '{b} से सावधान रहना', es: 'Cuidado con {b}' },
    { en: 'Home is past {b}', hi: 'घर {b} के उस पार है', es: 'Tu casa está más allá de {b}' },
    { en: 'Follow {b}', hi: '{b} के पीछे चलना', es: 'Sigue {b}' },
    { en: 'I lost my way at {b}', hi: '{b} पर मेरा रास्ता खो गया', es: 'Me perdí en {b}' },
  ],
  b: [
    { en: 'the static', hi: 'खड़खड़', es: 'la estática' },
    { en: 'the silence', hi: 'सन्नाटे', es: 'el silencio' },
    { en: 'the loose board', hi: 'ढीले तख़्ते', es: 'la tabla suelta' },
    { en: 'the red light', hi: 'लाल रोशनी', es: 'la luz roja' },
    { en: 'the door', hi: 'दरवाज़े', es: 'la puerta' },
    { en: 'the knocking', hi: 'दस्तक', es: 'los golpes' },
    { en: 'your own feet', hi: 'अपने ही क़दमों', es: 'tus propios pies' },
    { en: 'the lamp', hi: 'लैंप', es: 'la lámpara' },
    { en: 'the long pulse', hi: 'लंबे सिग्नल', es: 'el pulso largo' },
    { en: 'the radio', hi: 'रेडियो', es: 'la radio' },
  ],
};

// Spanish contractions: "de el" → "del", "a el" → "al".
const POLISH = {
  es: (s) => s.replace(/\bde el\b/g, 'del').replace(/\ba el\b/g, 'al'),
};

function part(list, i, lang) {
  const entry = Number.isInteger(i) ? list[i] : undefined;
  return entry ? entry[lang] ?? entry.en : null;
}

/**
 * Compose a guestbook note from indices. Returns '' when an index is out of range
 * (e.g. a note stored by a newer version), so callers can simply skip falsy results.
 */
export function noteText(a, b, lang = current) {
  const tpl = part(NOTE_PARTS.a, a, lang);
  const obj = part(NOTE_PARTS.b, b, lang);
  if (tpl == null || obj == null) return '';
  const text = tpl.includes('{b}') ? tpl.replace('{b}', obj) : `${tpl} ${obj}`;
  return POLISH[lang] ? POLISH[lang](text) : text;
}

/**
 * Label for a note picker: the `a` template with an ellipsis in the slot
 * ("Listen for …", "… पर कान रखना"), or the plain `b` fragment.
 */
export function notePartLabel(kind, i, lang = current) {
  const list = kind === 'a' ? NOTE_PARTS.a : NOTE_PARTS.b;
  const text = part(list, i, lang);
  if (text == null) return '';
  return kind === 'a' ? text.replace('{b}', '…') : text;
}
