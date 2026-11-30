// Tests for assets/404/routes.js — run with: node tools/test-routes.mjs
// The required suggestion table, the "no convincing match" list, hrefs on and
// off the portfolio host, and a sync check against PORTFOLIO-ROUTES.md.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PORTFOLIO_ORIGIN, HOME, SECRET, ROUTES, resolveHref, matchRoute, osaDistance,
} from '../assets/404/routes.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push({ name, err });
  }
}

/** Run `fn` as if the page were served from `hostname`. */
function onHost(hostname, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const previous = globalThis.location;
  globalThis.location = { hostname };
  try {
    return fn();
  } finally {
    if (had) globalThis.location = previous;
    else delete globalThis.location;
  }
}

/* ------------------------------------------------------------------ */
/* required suggestions                                                */
/* ------------------------------------------------------------------ */

const EXPECTED = [
  ['/wrok', '/#projects', 'Work'],
  ['/work', '/#projects', 'Work'],
  ['/projetcs', '/projects', 'Projects'],
  ['/proj', '/projects', 'Projects'],
  ['/certifications', '/achievements', 'Achievements'],
  ['/certifications/other-certifs', '/achievements'],
  ['/contact/contact-homepage.html', '/contact', 'Contact'],
  ['/about', '/about-me', 'About me'],
  ['/aboutme', '/about-me'],
  ['/contct', '/contact'],
  ['/resme', '/resume', 'Résumé'],
  ['/cv', '/resume'],
  ['/draintracer', '/#work-draintracer', 'DrainTracer'],
  ['/drain-tracer', '/#work-draintracer'],
  ['/garag', '/garage', 'Garage'],
  ['/dashbord', '/dashboard', 'Dashboard'],
  ['/experiance', '/experience', 'Experience'],
  ['/skils', '/skills', 'Skills'],
  ['/achievments', '/achievements'],
  ['/githb', '/github', 'GitHub'],
  ['/typeshif', '/typeshift', 'TypeShift'],
  ['/skills.html', '/skills'],
  ['/PROJECTS', '/projects'],
  ['/projects/old-thing', '/projects'],
  ['/modif', '/#work-modif', 'Modif.in'],
  ['/outrun', '/#work-outrun-your-soul', 'Outrun Your Soul'],
  ['/prs', '/#merged-prs', 'Merged PRs'],
  ['/victories', '/#competitions', 'Victories'],
  ['/chowk', '/#work-chowk', 'Chowk'],
  ['/cargo-mind', '/#work-cargomind', 'CargoMind'],
  // more spellings worth keeping
  ['/about-us', '/about-me'],
  ['/aboutme/', '/about-me'],
  ['/R%C3%A9sum%C3%A9', '/resume'],
  ['/assets/Resume.pdf', '/resume'],
  ['/garage/index.html', '/garage'],
  ['/modif-in', '/#work-modif'],
  ['/modifin', '/#work-modif'],
  ['/pull-requests', '/#merged-prs'],
  ['/merged-prs', '/#merged-prs'],
  ['/contributions', '/#merged-prs'],
  ['/opened-prs', '/#merged-prs'],
  ['/competitions', '/#competitions'],
  ['/hackathons', '/#competitions'],
  ['/certs', '/achievements'],
  ['/certificates', '/achievements'],
  ['/bio', '/about-me'],
  ['/axiom', '/#work-axiom', 'Axiom'],
  ['/cargomind', '/#work-cargomind'],
  ['/work-draintracer', '/#work-draintracer'],
  ['/outrun-your-soul', '/#work-outrun-your-soul'],
  ['/retrospective', '/#experience', 'Retrospective'],
  ['/get-in-touch', '/#contact', 'Get in touch'],
  ['/destinations', '/#destinations'],
  ['/hero', '/#hero', 'Opening'],
  ['/secret', '/secret', 'Secret'],
  ['/secrets', '/secret'],
  ['/dashboard-index.html', '/dashboard'],
  ['/github-notice.html', '/github'],
  ['/dashbaord-index.html', '/dashboard'],
  ['/education/education-homepage.html', '/education'],
  ['/educaton', '/education'],
  ['/acheivments', '/achievements'],
  ['/dashbrd', '/dashboard'],
  ['/typeshift/some/deep/path', '/typeshift'],
  ['/drain', '/#work-draintracer'],
  ['/achi', '/achievements'],
  ['/contact?from=footer#top', '/contact'],
  ['//skills//', '/skills'],
  ['\\skills', '/skills'],
];

for (const [input, path, label] of EXPECTED) {
  test(`${input} → ${path}`, () => {
    const m = matchRoute(input);
    assert.ok(m, 'expected a match, got null');
    assert.equal(m.path, path);
    if (label) assert.equal(m.label, label);
    assert.equal(m.isHome, false);
    assert.equal(m.href, PORTFOLIO_ORIGIN + path);
    assert.ok(['legacy', 'exact', 'alias', 'typo', 'prefix'].includes(m.reason), m.reason);
  });
}

test('reasons say why a suggestion was made', () => {
  const reason = (p) => matchRoute(p).reason;
  assert.equal(reason('/certifications'), 'legacy');
  assert.equal(reason('/contact/contact-homepage.html'), 'legacy');
  assert.equal(reason('/skills.html'), 'exact');
  assert.equal(reason('/PROJECTS'), 'exact');
  assert.equal(reason('/work'), 'alias');
  assert.equal(reason('/cv'), 'alias');
  assert.equal(reason('/wrok'), 'typo');
  assert.equal(reason('/projetcs'), 'typo');
  assert.equal(reason('/proj'), 'prefix');
});

/* ------------------------------------------------------------------ */
/* home                                                                */
/* ------------------------------------------------------------------ */

test('/index.html, /home, /index (and friends) are Home', () => {
  for (const p of ['/index.html', '/home', '/index', '/HOME/', '/index.htm', '/index.php', '/homepage', '/hoem']) {
    const m = matchRoute(p);
    assert.ok(m, p);
    assert.equal(m.isHome, true, p);
    assert.equal(m.id, 'home');
    assert.equal(m.path, '/');
    assert.equal(m.href, PORTFOLIO_ORIGIN + '/');
  }
  assert.equal(matchRoute('/index.html').reason, 'legacy');
});

/* ------------------------------------------------------------------ */
/* no convincing match                                                 */
/* ------------------------------------------------------------------ */

const NOWHERE = [
  '/deep/lost/page', '/asdhahskd', '/ghost', '/a/b/c', '/radio', '/basement', '/wo', '/blog', '/404',
  '/x', '/this-route-does-not-exist', '/qwerty', '/', '', '/404.html', '/%E0%A4%A', '/---', '/.',
  // real words that sit near a destination without meaning it
  '/history', '/result', '/rescue', '/output', '/gitlab', '/secure', '/gargle', '/skillet', '/typescript',
  '/other', '/cont', '/open', '/time', '/nail', '/pros', '/train', '/carpet', '/towards', '/features',
  '/hi-there', '/station', '/listener', '/under-the-floor', '/morse', '/sos',
];

for (const input of NOWHERE) {
  test(`${input || "''"} → null`, () => {
    assert.equal(matchRoute(input), null);
  });
}

test('garbage input never throws', () => {
  for (const p of [undefined, null, 42, {}, '%', '%%%', '/‮', '/'.repeat(5000), '/' + 'a'.repeat(5000)]) {
    assert.doesNotThrow(() => matchRoute(p));
  }
});

/* ------------------------------------------------------------------ */
/* links                                                               */
/* ------------------------------------------------------------------ */

test('constants match the contract', () => {
  assert.equal(PORTFOLIO_ORIGIN, 'https://junaidahamed.runs-on.dev');
  assert.deepEqual(
    { id: HOME.id, label: HOME.label, path: HOME.path, href: HOME.href },
    { id: 'home', label: 'Home', path: '/', href: 'https://junaidahamed.runs-on.dev/' },
  );
  assert.deepEqual(
    { id: SECRET.id, label: SECRET.label, path: SECRET.path, href: SECRET.href },
    { id: 'secret', label: 'Secret', path: '/secret', href: 'https://junaidahamed.runs-on.dev/secret' },
  );
  assert.ok(Object.isFrozen(HOME) && Object.isFrozen(ROUTES));
});

test('Node has no `location`, so links are absolute', () => {
  assert.equal(typeof globalThis.location, 'undefined');
  assert.equal(resolveHref('/projects'), 'https://junaidahamed.runs-on.dev/projects');
  assert.equal(resolveHref('/#projects'), 'https://junaidahamed.runs-on.dev/#projects');
  assert.equal(resolveHref('skills'), 'https://junaidahamed.runs-on.dev/skills');
  assert.equal(resolveHref(), 'https://junaidahamed.runs-on.dev/');
});

test('other hosts (the hackathon site, localhost) get absolute links', () => {
  for (const host of ['good-404-page.vercel.app', 'localhost', 'junaidahamed.vercel.app', 'evil.runs-on.dev']) {
    onHost(host, () => {
      assert.equal(resolveHref('/garage'), 'https://junaidahamed.runs-on.dev/garage', host);
      assert.equal(matchRoute('/wrok').href, 'https://junaidahamed.runs-on.dev/#projects', host);
    });
  }
});

test('on the portfolio itself, links are relative', () => {
  onHost('junaidahamed.runs-on.dev', () => {
    assert.equal(resolveHref('/garage'), '/garage');
    assert.equal(resolveHref('/'), '/');
    assert.equal(matchRoute('/wrok').href, '/#projects');
    assert.equal(matchRoute('/home').href, '/');
  });
});

test('resolveHref never produces protocol-relative or script links', () => {
  onHost('junaidahamed.runs-on.dev', () => {
    assert.equal(resolveHref('//evil.example/x'), '/evil.example/x');
    assert.equal(resolveHref('\\\\evil.example'), '/evil.example');
  });
  assert.equal(resolveHref('javascript:alert(1)'), 'https://junaidahamed.runs-on.dev/javascript:alert(1)');
  assert.equal(resolveHref('https://junaidahamed.runs-on.dev/x'), 'https://junaidahamed.runs-on.dev/x');
});

/* ------------------------------------------------------------------ */
/* inventory                                                           */
/* ------------------------------------------------------------------ */

test('ROUTES: unique ids and paths, human labels, absolute hrefs', () => {
  assert.equal(new Set(ROUTES.map((r) => r.id)).size, ROUTES.length);
  assert.equal(new Set(ROUTES.map((r) => r.path)).size, ROUTES.length);
  for (const r of ROUTES) {
    assert.match(r.path, /^\/(#[a-z-]+|[a-z-]*)$/, r.id);
    assert.equal(r.href, PORTFOLIO_ORIGIN + r.path);
    assert.ok(r.label && r.label.length <= 18, `label "${r.label}" too long for a door`);
    assert.equal(r.kind, r.path.startsWith('/#') ? 'section' : 'page');
  }
});

test('every route except the shadowed About section is reachable', () => {
  for (const r of ROUTES) {
    if (r.id === 'about') continue; // 'about' means the standalone About me page
    const slug = r.path === '/' ? 'home' : r.path.replace(/^\/#?/, '');
    const reached = [slug, r.id].some((word) => matchRoute('/' + word)?.id === r.id);
    assert.ok(reached, `${r.id} is unreachable by its slug or id`);
  }
});

test('standalone pages win over homepage sections', () => {
  assert.equal(matchRoute('/about').path, '/about-me');
  assert.equal(matchRoute('/projects').path, '/projects');
  assert.equal(matchRoute('/experience').path, '/experience');
  assert.equal(matchRoute('/contact').path, '/contact');
});

test('in sync with PORTFOLIO-ROUTES.md', () => {
  const md = readFileSync(fileURLToPath(new URL('../PORTFOLIO-ROUTES.md', import.meta.url)), 'utf8');
  const section = (title) => md.split(/^## /m).find((s) => s.startsWith(title));
  const paths = new Set(ROUTES.map((r) => r.path));

  // Public destinations: | Name | [/path](url) | … |
  const pages = [...section('Public destinations').matchAll(/^\| [^|]+ \| \[(\/[^\]]*)\]/gm)].map((m) => m[1]);
  assert.equal(pages.length, 14, 'public destinations parsed');
  for (const p of pages) assert.ok(paths.has(p), `missing page ${p}`);

  // Homepage deep links: | Label | [/#id](url) |
  const deep = [...section('Homepage deep links').matchAll(/^\| [^|]+ \| \[(\/#[^\]]+)\]/gm)].map((m) => m[1]);
  assert.equal(deep.length, 14, 'deep links parsed');
  for (const p of deep) assert.ok(paths.has(p), `missing deep link ${p}`);

  // Permanent redirects: | `/old` | `/new` | — every legacy path suggests its destination.
  const legacy = [...section('Permanent redirects').matchAll(/^\| `([^`]+)` \| `([^`]+)` \|/gm)];
  assert.equal(legacy.length, 15, 'legacy paths parsed');
  for (const [, from, to] of legacy) {
    const m = matchRoute(from);
    assert.ok(m, `legacy ${from} unmatched`);
    assert.equal(m.path, to, from);
    assert.equal(m.reason, 'legacy', from);
  }
});

/* ------------------------------------------------------------------ */
/* edit distance                                                       */
/* ------------------------------------------------------------------ */

test('osaDistance: adjacent swaps cost one', () => {
  assert.equal(osaDistance('wrok', 'work'), 1);
  assert.equal(osaDistance('projetcs', 'projects'), 1);
  assert.equal(osaDistance('contct', 'contact'), 1);
  assert.equal(osaDistance('kitten', 'sitting'), 3);
  assert.equal(osaDistance('ca', 'abc'), 3); // OSA, not unrestricted Damerau
  assert.equal(osaDistance('', 'abc'), 3);
  assert.equal(osaDistance('same', 'same'), 0);
});

test('osaDistance stops early past the budget', () => {
  assert.equal(osaDistance('ghost', 'garage', 1), 2);
  assert.equal(osaDistance('a', 'abcdef', 2), 3);
  assert.equal(osaDistance('work', 'wrok', 1), 1);
});

/* ------------------------------------------------------------------ */

for (const { name, err } of failures) {
  console.error(`✗ ${name}\n  ${err && err.message}`);
}
console.log(`${passed} passed, ${failures.length} failed — routes.js`);
process.exitCode = failures.length ? 1 : 0;
