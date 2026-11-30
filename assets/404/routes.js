// 404 — where a lost address probably meant to go.
//
// Every exit leads to the portfolio at junaidahamed.runs-on.dev. This module
// holds its inventory (pages, homepage sections and legacy URLs, mirrored from
// PORTFOLIO-ROUTES.md) and the matcher behind "Did you mean Work?".
//
// matchRoute() tries, from most to least convincing:
//   legacy  the whole path is an old URL the portfolio still redirects
//   exact   a path segment is a destination's own name    (/skills.html)
//   alias   a path segment is a known spelling of one     (/cv, /about)
//   typo    a small Damerau–Levenshtein (OSA) distance    (/wrok, /contct)
//   prefix  a segment of 4+ letters starts one destination (/proj)
// Standalone pages beat homepage deep links. Anything less convincing → null,
// and the visitor is offered Home alone.
//
// Pure module: no DOM; `location` is read only when present.

import { safeDecode, foldText } from './signal.js';

export const PORTFOLIO_ORIGIN = 'https://junaidahamed.runs-on.dev';
const PORTFOLIO_HOST = 'junaidahamed.runs-on.dev';

/**
 * A portfolio path as a link. Full URL everywhere except on the portfolio
 * itself, where the relative path keeps visitors on whatever host they used.
 */
export function resolveHref(path) {
  const p = String(path ?? '/');
  if (/^https?:\/\//i.test(p)) return p;
  const rel = '/' + p.replace(/^[\\/]+/, ''); // never protocol-relative (//elsewhere)
  const onPortfolio = typeof location !== 'undefined' && location != null && location.hostname === PORTFOLIO_HOST;
  return onPortfolio ? rel : PORTFOLIO_ORIGIN + rel;
}

/* ------------------------------------------------------------------ */
/* inventory                                                           */
/* ------------------------------------------------------------------ */

// `keys` match exactly, with typos, or by prefix. `strict` are short or
// everyday words that only count when typed exactly (so /mail → Contact,
// but /nail does not). A destination's own slug is always a key.
// Order matters: when two destinations claim a spelling, the first wins,
// which is how standalone pages beat the homepage sections listed after them.

const PAGES = [
  { id: 'home', label: 'Home', path: '/', slug: 'home', keys: ['homepage', 'index', 'portfolio'], strict: ['main', 'start', 'top'] },
  { id: 'projects', label: 'Projects', path: '/projects', keys: ['project', 'all-projects'] },
  { id: 'about-me', label: 'About me', path: '/about-me', keys: ['about', 'about-us', 'biography', 'who-am-i'], strict: ['bio', 'me'] },
  { id: 'experience', label: 'Experience', path: '/experience', keys: ['experiences', 'work-experience'], strict: ['career', 'careers', 'jobs'] },
  { id: 'education', label: 'Education', path: '/education', keys: ['university', 'academics'], strict: ['college', 'degree', 'school'] },
  { id: 'skills', label: 'Skills', path: '/skills', keys: ['skill', 'tech-stack'], strict: ['stack', 'tech', 'tools'] },
  {
    id: 'achievements', label: 'Achievements', path: '/achievements',
    keys: ['achievement', 'certifications', 'certification', 'certificates', 'certificate'],
    strict: ['awards', 'certs'],
  },
  { id: 'contact', label: 'Contact', path: '/contact', keys: ['contacts', 'contact-me', 'hire-me'], strict: ['email', 'hire', 'mail'] },
  { id: 'resume', label: 'Résumé', path: '/resume', keys: ['curriculum-vitae'], strict: ['cv'] },
  { id: 'garage', label: 'Garage', path: '/garage' },
  { id: 'dashboard', label: 'Dashboard', path: '/dashboard' },
  { id: 'github', label: 'GitHub', path: '/github', keys: ['repositories'], strict: ['git', 'repo', 'repos', 'code', 'source'] },
  { id: 'typeshift', label: 'TypeShift', path: '/typeshift' },
  { id: 'secret', label: 'Secret', path: '/secret', strict: ['playlist'] },
];

// Homepage sections and project entries; the fragment id is the slug.
const SECTIONS = [
  { id: 'opening', label: 'Opening', path: '/#hero', keys: ['opening'], strict: ['hero', 'intro'] },
  // 'about' belongs to the standalone About me page; this section is listed for completeness.
  { id: 'about', label: 'About', path: '/#about' },
  { id: 'destinations', label: 'Destinations', path: '/#destinations', keys: ['explore'] },
  { id: 'work', label: 'Work', path: '/#projects', keys: ['work', 'my-work', 'featured-work', 'featured-projects'], strict: ['featured', 'showcase'] },
  { id: 'retrospective', label: 'Retrospective', path: '/#experience', keys: ['retrospective'], strict: ['retro', 'timeline'] },
  {
    id: 'victories', label: 'Victories', path: '/#competitions',
    keys: ['victories', 'victory', 'competition', 'hackathons', 'hackathon'],
    strict: ['wins', 'contests'],
  },
  { id: 'get-in-touch', label: 'Get in touch', path: '/#contact', keys: ['get-in-touch'], strict: ['touch', 'hello', 'say-hi', 'hi'] },
  {
    id: 'merged-prs', label: 'Merged PRs', path: '/#merged-prs',
    keys: ['merged', 'pull-requests', 'pull-request', 'contributions', 'open-source', 'opened-prs'],
    strict: ['prs', 'pr', 'pulls', 'oss'],
  },
  { id: 'draintracer', label: 'DrainTracer', path: '/#work-draintracer', keys: ['draintracer'] },
  { id: 'modif', label: 'Modif.in', path: '/#work-modif', keys: ['modif', 'modif-in'] },
  { id: 'outrun', label: 'Outrun Your Soul', path: '/#work-outrun-your-soul', keys: ['outrun', 'outrun-your-soul'] },
  { id: 'chowk', label: 'Chowk', path: '/#work-chowk', keys: ['chowk'] },
  { id: 'axiom', label: 'Axiom', path: '/#work-axiom', keys: ['axiom'] },
  { id: 'cargomind', label: 'CargoMind', path: '/#work-cargomind', keys: ['cargomind'], strict: ['cargo'] },
];

// Old URLs the portfolio answers with HTTP 308 → the destination's id.
const LEGACY = {
  '/index.html': 'home',
  '/dashboard-index.html': 'dashboard',
  '/github-notice.html': 'github',
  '/about-me/about-me-homepage.html': 'about-me',
  '/projects/projects-homepage.html': 'projects',
  '/experience/experience-homepage.html': 'experience',
  '/education/education-homepage.html': 'education',
  '/skills/skills-homepage.html': 'skills',
  '/achievements/achievements-homepage.html': 'achievements',
  '/contact/contact-homepage.html': 'contact',
  '/secret/secret-homepage.html': 'secret',
  '/certifications': 'achievements',
  '/certifications/other-certifs': 'achievements',
  '/certifications/certifications-homepage.html': 'achievements',
  '/certifications/other-certifs/other-certifications.html': 'achievements',
};

/** Every destination: { id, label, path, href, kind: 'page'|'section' }. */
export const ROUTES = Object.freeze(
  [...PAGES.map((r) => [r, 'page']), ...SECTIONS.map((r) => [r, 'section'])].map(([r, kind]) =>
    Object.freeze({ id: r.id, label: r.label, path: r.path, href: resolveHref(r.path), kind }),
  ),
);

const BY_ID = new Map(ROUTES.map((r) => [r.id, r]));

export const HOME = BY_ID.get('home');
export const SECRET = BY_ID.get('secret');

/* ------------------------------------------------------------------ */
/* spelling index                                                      */
/* ------------------------------------------------------------------ */

// Endings stripped from a segment before matching (/skills.html, /resume.pdf).
const EXTENSION = /\.(?:html?|php|aspx?|jsp|pdf|md)$/;

/** A segment reduced to the letters and digits that matter: 'About-Me.html' → 'aboutme'. */
function compact(segment) {
  return foldText(segment).replace(EXTENSION, '').replace(/[^a-z0-9]/g, '');
}

// compact spelling → { id, kind, reason, fuzzy, prefix }
const SPELLINGS = new Map();

function addSpelling(word, route, reason, { fuzzy = true, prefix = fuzzy } = {}) {
  const key = compact(word);
  if (key && !SPELLINGS.has(key)) SPELLINGS.set(key, { id: route.id, kind: route.kind, reason, fuzzy, prefix });
}

for (const def of [...PAGES, ...SECTIONS]) {
  const route = BY_ID.get(def.id);
  const slug = def.slug ?? def.path.replace(/^\/#?/, '');
  addSpelling(slug, route, 'exact', { fuzzy: !(def.strict ?? []).includes(slug) });
  for (const word of def.keys ?? []) addSpelling(word, route, 'alias');
  for (const word of def.strict ?? []) addSpelling(word, route, 'alias', { fuzzy: false });
}

// Each segment of a legacy URL is a spelling too, so /contact-homepage or a
// typo of /dashboard-index still lands. Not for prefixes: /other ≠ Achievements.
for (const [legacyPath, id] of Object.entries(LEGACY)) {
  for (const segment of legacyPath.split('/')) addSpelling(segment, BY_ID.get(id), 'legacy', { prefix: false });
}

const FUZZY = [...SPELLINGS].filter(([, s]) => s.fuzzy);
const LEGACY_PATHS = new Map(Object.entries(LEGACY));

/* ------------------------------------------------------------------ */
/* matching                                                            */
/* ------------------------------------------------------------------ */

/** Typos tolerated for a word of this length: ≤3 exact, 4–5 one, 6–8 two, 9+ three. */
function typoBudget(length) {
  return length <= 3 ? 0 : length <= 5 ? 1 : length <= 8 ? 2 : 3;
}

/**
 * A typo must also leave three quarters of the longer word intact. Real slips
 * (/achievments, /dashbrd) pass; real words that merely sit two edits away
 * (/history → victory, /result → resume) do not.
 */
function closeEnough(distance, a, b) {
  return distance * 4 <= Math.max(a.length, b.length);
}

/**
 * Optimal-string-alignment distance (Damerau–Levenshtein where an adjacent
 * swap costs 1: 'wrok' → 'work' is 1). Stops early and returns max + 1 once
 * the distance must exceed `max`.
 */
export function osaDistance(a, b, max = Infinity) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let older = new Array(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  let row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    row[0] = i;
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, older[j - 2] + 1);
      row[j] = d;
      if (d < best) best = d;
    }
    if (best > max) return max + 1; // row minima never decrease
    [older, prev, row] = [prev, row, older];
  }
  return prev[b.length];
}

/** Pick one destination from candidates, preferring pages; null if still ambiguous. */
function decide(candidates) {
  const ids = new Set(candidates.map((c) => c.id));
  if (ids.size === 1) return candidates[0].id;
  const pages = new Set(candidates.filter((c) => c.kind === 'page').map((c) => c.id));
  return pages.size === 1 ? [...pages][0] : null;
}

/** Best guess for one compacted segment: { id, reason, score } (lower score = more convincing). */
function matchWord(word) {
  const known = SPELLINGS.get(word);
  if (known) return { id: known.id, reason: known.reason, score: 0 };

  // Typos. The shorter of the two words sets the budget, so /pros never becomes PRs.
  if (typoBudget(word.length) > 0) {
    let bestDistance = Infinity;
    let candidates = [];
    for (const [key, spelling] of FUZZY) {
      const budget = typoBudget(Math.min(word.length, key.length));
      if (budget === 0) continue;
      const d = osaDistance(word, key, Math.min(budget, bestDistance));
      if (d > budget || d > bestDistance || !closeEnough(d, word, key)) continue;
      if (d < bestDistance) { bestDistance = d; candidates = []; }
      candidates.push(spelling);
    }
    const id = candidates.length ? decide(candidates) : null;
    if (id) return { id, reason: 'typo', score: bestDistance };
  }

  // A unique beginning: /proj → Projects, /cont is ambiguous (Contact or contributions).
  if (word.length >= 4) {
    const candidates = FUZZY.filter(([key, s]) => s.prefix && key.startsWith(word)).map(([, s]) => s);
    if (candidates.length && new Set(candidates.map((c) => c.id)).size === 1) {
      return { id: candidates[0].id, reason: 'prefix', score: 4 };
    }
  }
  return null;
}

/**
 * Suggest a portfolio destination for a missing pathname.
 *
 *   matchRoute('/wrok')        → { id: 'work', label: 'Work', path: '/#projects', reason: 'typo', … }
 *   matchRoute('/index.html')  → { id: 'home', …, isHome: true }
 *   matchRoute('/ghost')       → null
 *
 * @returns {null | { id, label, path, href, kind, reason: 'legacy'|'exact'|'alias'|'typo'|'prefix', isHome }}
 */
export function matchRoute(pathname) {
  const path = safeDecode(String(pathname ?? '').split(/[?#]/)[0]);
  const segments = path.split(/[\\/]+/).map((s) => foldText(s).trim()).filter(Boolean);
  if (!segments.length) return null;

  let best = LEGACY_PATHS.has('/' + segments.join('/'))
    ? { id: LEGACY_PATHS.get('/' + segments.join('/')), reason: 'legacy', score: -1 }
    : null;

  // Otherwise every segment gets a vote; the most convincing wins, earliest on ties.
  if (!best) {
    for (const segment of segments) {
      const word = compact(segment);
      const hit = word ? matchWord(word) : null;
      if (hit && (!best || hit.score < best.score)) best = hit;
    }
  }
  if (!best) return null;

  const route = BY_ID.get(best.id);
  return {
    id: route.id,
    label: route.label,
    path: route.path,
    href: resolveHref(route.path),
    kind: route.kind,
    reason: best.reason,
    isHome: route.id === 'home',
  };
}
