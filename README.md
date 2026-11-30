# 404

A haunted radio-beacon error page for the [haX.baby 404 Hackathon](https://hax.baby/hack404/problem) (Haunted world).

**Live:** <https://good-404-page.vercel.app/wrok> · try any broken address, shallow or nested: [`/radio`](https://good-404-page.vercel.app/radio), [`/basement`](https://good-404-page.vercel.app/basement), [`/wo`](https://good-404-page.vercel.app/wo), [`/deep/lost/page`](https://good-404-page.vercel.app/deep/lost/page), [`/certifications`](https://good-404-page.vercel.app/certifications).

> Station 404 is a navigation beacon. It keys every lost address as a Morse call sign so lost people can find their way home. Something under the floor listens for footsteps.

## The story

You typed `/wrok`. The station's evacuation map lights up, and its corridors spell **404**. The beacon is already transmitting your mistake as Morse: `W R O K` = `.-- .-. --- -.-`.

1. **Find your way back.** The camera zooms into a junction. One door leads Home, the other leads to what you probably meant (`Work → /#projects`). Pick one.
2. **Cross the floor.** In the corridor, a figure crouches under the boards with its ear pressed to the wood. **Walk while the transmitter crackles. Stop when it goes quiet.** Every Morse pulse masks your footsteps. Step in the silence and a board creaks, and it crawls toward the sound. A loose board only stays quiet under a *long* pulse.
   - **Rugs** are always quiet footing, places to wait out a long silence.
   - **Rusty bolts** lie on the boards. Pick one up and throw it (`E`) to make a noise somewhere else and lure the listener away.
   - **It gets aware.** Every creak makes it more alert. At full alert it *hunts*: it moves faster than you and hears you from further away. A catch wakes you at the last lamp you reached (there are three), and it stays wary of you afterwards. Stand still and it loses you.
   - **The door is locked** by your own call sign: key its first letter on the telegraph (`Space`), or just type it. Get it wrong and the handle rattles.
3. **Or take the easy way out.** The breaker trips, red current races through the map's wiring, the lamps die, and you're home.

Your address *is* the level. The letters set the rhythm. Short paths get padded with letters **knocked from beneath the floor**, and the full path seeds the loose boards. Sharing a broken link shares the exact encounter. Sparse call signs (all dots, like `/hes`) get a slightly tighter tempo so every address stays fair.

**The station remembers.** Come back to the same broken address and the wall has a chalk ✕ and *YOU* wherever the listener caught you before. The map counts your visits.

## Helpful first

- The page returns a **real HTTP 404** for every missing path. Vercel serves `404.html` for both shallow and nested routes.
- The explanation and the **Home** link are plain HTML. They render before any script and also work with JavaScript off. A tiny inline script names the missing path before anything else loads.
- "Did you mean…?" matches the broken path against the portfolio's real routes, with typo tolerance (`/wrok → Work`, `/projetcs → Projects`), legacy URLs (`/certifications → Achievements`) and aliases (`/cv → Résumé`).
- **Go home** stays visible in the top bar the whole time, in every scene, and works in a fresh tab with no history.
- After two catches, or 40 seconds, the corridor offers to skip straight to your destination.
- Walking without listening never pays: holding → the whole way never reaches the door (play-tested with a bot on six addresses), while a careful player crosses in about 30–45 s. After a second catch the page suggests **Slow signal**.

## Side quests

| Quest | How |
| --- | --- |
| Guestbook of the lost | Leave a templated note (no free text, so it stays kind). Later visitors see it chalked on the corridor wall. |
| It knows the way back | Typo-tolerant route matching against the portfolio inventory ([`PORTFOLIO-ROUTES.md`](PORTFOLIO-ROUTES.md)). |
| Sound, with a mute | Fully synthesized WebAudio: CW beacon tone and crackle, creaks, knocks, mains hum. Starts silent, and the mute toggle is always visible. |
| Works offline | A network-first service worker. With no network, any address still gets the station, with a 404 status. |
| A secret for the curious | Open the console, or read the notes on the bulletin board. Answer it and a third door opens. |
| Lost in three languages | English, हिन्दी, Español (toggle in the top bar). |

## Accessibility & performance

- Keyboard: `↑ ↓ Enter` for menus, `→/D` to walk, `←/A` to step back, `Esc` for the map, `Space` for the telegraph key. Touch: hold ▶.
- Screen readers get real headings, links and buttons, plus a polite live region for game events. The canvas is labelled.
- `prefers-reduced-motion`: no zooms, shakes or flicker, and the quick exit goes Home immediately.
- **Slow signal** stretches the Morse timing. You can play with sound off by watching the meter, or with sound on by ear.
- No frameworks, no build step, no third-party requests, no trackers. All art is drawn in code at low resolution and upscaled pixel-perfect.

## Exits

Every exit goes to the portfolio at <https://junaidahamed.runs-on.dev>. **Home** is `/`. The suggested door is whatever the broken path most likely meant, from the inventory in [`PORTFOLIO-ROUTES.md`](PORTFOLIO-ROUTES.md). The links become relative automatically if the page is ever served from the portfolio itself.

## Shared guestbook (optional)

Notes are templated (two dropdowns, no free text), so the guestbook can't be used to post anything unkind. Without storage, `api/notes.js` answers `{ enabled: false }` and each visitor's notes stay on their device. To share them, add **Upstash Redis** from the Vercel Marketplace to the project. It injects `KV_REST_API_URL` and `KV_REST_API_TOKEN`; redeploy and the wall starts showing other people's notes.

## Run it locally

```sh
node tools/serve.mjs          # http://localhost:4040/wrok  (missing paths → 404.html with status 404)
node tools/check-404.mjs      # verifies 200/404 statuses and every asset
node tools/check-404.mjs https://good-404-page.vercel.app
node tools/test-routes.mjs && node tools/test-signal.mjs
```

Open any missing path with `?debug` and the corridor can be play-tested headlessly: `const { play } = await import('/tools/preview/bot.js'); await play({ lag: 0.2 })`. Each module also has a visual harness in `tools/preview/`. In DevTools, the only console line is the night-log note; Chrome may also print its standard notice that the document returned 404, which is the point.

## How the 404 routing works

The project is a static Vercel deployment. Any path that doesn't match a file is answered with `/404.html` and status **404**, for top-level and nested paths alike. There are no rewrites and no SPA fallback. Every asset URL is root-relative (`/assets/404/…`), so `/a/b/c` loads them correctly. `vercel.json` only adds headers.

## Project layout

```
404.html                 the error page (works before / without JS)
assets/404/app.js        scene flow, Morse clock, HUD, input, secret, guestbook UI
assets/404/signal.js     address → Morse call sign → pulse timeline (masking rules)
assets/404/routes.js     portfolio routes + typo-tolerant "did you mean"
assets/404/map.js        the 404-shaped station floor plan: zoom, junction, breaker
assets/404/map-layout.js floor plan, doors, props and wiring as data
assets/404/map-sprites.js hand-placed furniture sprites
assets/404/corridor.js   side-view corridor: stealth gameplay
assets/404/corridor-art.js corridor environment art (pre-baked layers)
assets/404/characters.js the visitor and the listener (pixel sprites)
assets/404/audio.js      synthesized sound
assets/404/font.js       hand-made pixel font (canvas); font/ holds glyphs.js + the WOFF for the DOM
assets/404/palette.js    the only colours used anywhere
assets/404/pixel.js      pixel-art toolkit: dithering, pixelize, seeded RNG
assets/404/i18n.js       English / हिन्दी / Español
sw.js                    offline support
api/notes.js             guestbook (Upstash Redis via Vercel Marketplace, optional)
tools/                   dev server, checks, tests, font builder
```

## Credits & AI disclosure

- Concept, direction and navigation design: Junaid. The concept was developed with OpenAI Codex, and the four concept images in `docs/` were made with OpenAI image generation.
- Code, pixel art (drawn procedurally in code), font and sound were built with Anthropic's Claude (Claude Code), directed by Junaid.
- No third-party assets, libraries or fonts.

MIT licensed.
