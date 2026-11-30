# 404 — your typo is haunted

[![Watch the trailer: 404, your typo is haunted](docs/media/thumbnail.png)](https://youtu.be/98I1AauTahA)

> Most 404 pages say *"oops"*.
> This one turns your typo into a Morse code radio signal… and something under the floor is listening.

**▶ Watch the trailer:** <https://youtu.be/98I1AauTahA> (48 seconds, sound on)

**▶ Play it:** <https://good-404-page.vercel.app/wrok>, or hit the **Randomly break link** button on [the home page](https://good-404-page.vercel.app/).
Or break any link you like: [`/radio`](https://good-404-page.vercel.app/radio) · [`/basement`](https://good-404-page.vercel.app/basement) · [`/wo`](https://good-404-page.vercel.app/wo) · [`/deep/lost/page`](https://good-404-page.vercel.app/deep/lost/page) · [`/certifications`](https://good-404-page.vercel.app/certifications)

Made for the [haX.baby 404 Hackathon](https://hax.baby/hack404/problem) · Haunted world · no frameworks · ~90 KB · zero trackers

---

## The 30-second tour

<table>
<tr>
<td width="50%"><img src="docs/media/01-typo.png" alt="Typing a broken URL"><br><b>1. You make a typo.</b><br>The server answers with a <i>real</i> HTTP 404. Not a redirect, not a fake 200.</td>
<td width="50%"><img src="docs/media/02-station.png" alt="The station map spelling 404"><br><b>2. A radio station wakes up.</b><br>Its evacuation map is the error message: the corridors literally spell <b>404</b>.</td>
</tr>
<tr>
<td><img src="docs/media/03-morse.png" alt="The typo as Morse code"><br><b>3. Your typo goes on air.</b><br><code>/wrok</code> becomes <code>W R O K</code>, keyed as <code>·−− ·−· −−− −·−</code>. The lamps flicker in time.</td>
<td><img src="docs/media/04-junction.png" alt="The junction with two doors"><br><b>4. It guesses what you meant.</b><br>Two doors: Home, or the page you were probably after. <i>Work? Work.</i></td>
</tr>
<tr>
<td><img src="docs/media/05-listening.png" alt="The listener under the floor"><br><b>5. Then the corridor.</b><br>You walk on the boards. Something crouches underneath with its ear to the wood.</td>
<td><img src="docs/media/corridor.gif" alt="Walking in rhythm with the signal"><br><b>6. Walk while it crackles. Freeze when it's quiet.</b><br>Every Morse pulse hides your footsteps. Silence doesn't.</td>
</tr>
<tr>
<td><img src="docs/media/07-caught.png" alt="Getting caught"><br><b>7. "Just hold →" is not a strategy.</b><br>Step in the silence and a board creaks. It crawls toward the sound, then it starts <i>hunting</i>.</td>
<td><img src="docs/media/08-bolts.png" alt="Throwing a bolt"><br><b>8. Fight dirty.</b><br>Pick up rusty bolts and throw them (<kbd>E</kbd>). It'll go and check on the noise. It's not very smart.</td>
</tr>
<tr>
<td><img src="docs/media/09-door.png" alt="The Morse lock on the door"><br><b>9. The door's password is… your typo.</b><br>Key its first letter on the telegraph (<kbd>Space</kbd>: short = ·, long = −), or just type it.</td>
<td><img src="docs/media/10-rage-quit.png" alt="The breaker trips"><br><b>10. Or rage-quit in style.</b><br>"Take the easy way out" trips the breaker: red current races through the wiring, the lamps die, and you're home.</td>
</tr>
</table>

## How to play

| | Keyboard | Touch / mouse |
| --- | --- | --- |
| Walk | hold <kbd>→</kbd> or <kbd>D</kbd> | hold ▶, or press and hold the scene |
| Step back | <kbd>←</kbd> or <kbd>A</kbd> | ◀ |
| Throw a bolt | <kbd>E</kbd> | the bolt button |
| Telegraph key | <kbd>Space</kbd> (short = ·, long = −) | the key button |
| Mute / unmute | <kbd>M</kbd> | the speaker, top right |
| Back to the map | <kbd>Esc</kbd> | "Back to the map" |

**Golden rule:** watch the meter. 🟩 **WALK** while it crackles, 🟥 **STOP** when it goes quiet. Loose boards only stay quiet under a *long* pulse. Rugs are always quiet. Three lamps along the way are checkpoints.

## Things you might not notice

- **Your address *is* the level.** The letters set the rhythm, and the whole path seeds where the loose boards, rugs and bolts go. Share a broken link and your friend gets the exact same floor.
- **Short paths get help from below.** `/wo` is only two letters, so the missing ones are *knocked from under the floor*.
- **The station remembers you.** Come back to the same broken link and the wall has a chalk ✕ *YOU* everywhere it caught you last time. The map stamps your visit count too.
- **There's a secret.** Open the browser console, or read the notes pinned on the corridor's bulletin board. Answer it and a third door appears.
- **Notes for the next lost soul.** Leave a (templated, always-kind) note under the floor. Other visitors see it chalked on the corridor wall. No spamming: one note every 5 minutes, three a day, and never the same words twice in a row.
- **It works offline**, and it speaks **English, हिन्दी and Español**.

## Helpful first (the boring-but-important bit)

A 404 page's real job is getting you unlost, so the game never gets in the way:

- **Real HTTP 404** for every missing path, shallow (`/ghost`) or nested (`/deep/lost/page`).
- The explanation and the **Home** link are plain HTML. They show up before any game code loads and still work with JavaScript off.
- **"Did you mean…?"** checks the broken path against the portfolio's real pages, with typo tolerance (`/wrok → Work`, `/projetcs → Projects`), old URLs (`/certifications → Achievements`) and nicknames (`/cv → Résumé`).
- **Go home** sits in the top bar on every screen, and works in a fresh tab with no history.
- Stuck? After two catches or 40 seconds, a **skip** link appears. **Slow signal** stretches the Morse for anyone who wants more time.
- Popups point out the mute button, how to walk, and how to key the door.

## Hackathon checklist

| Rule | How it's met |
| --- | --- |
| True HTTP 404, shallow + nested | Static `404.html` on Vercel, no rewrites, root-relative assets ([check script](tools/check-404.mjs)) |
| Clear escape route | **Go home** and **Take the easy way out** are plain links, visible from the first paint |
| One world | Haunted: a radio beacon, static, one signal that remembers the way back |
| Something worth finding | The Morse corridor, the door lock, and the SOS secret |
| Starts silent, visible mute | Sound only starts after you click *Find your way back*; <kbd>M</kbd> or the speaker mutes |
| Reduced motion | No zooms, shakes, flicker or static; the quick exit goes straight home |
| 360 px + keyboard + screen readers | One-screen layout with no scrolling, real buttons and links, labelled canvas, a polite live region |
| No console errors, fast load | ~90 KB total, no third-party requests; checked live with `tools/check-404.mjs` |
| Side quests | All six: guestbook, way back, sound with mute, offline, secret, three languages |

## Under the hood

- **No framework, no build step.** Plain ES modules served as static files.
- **Every pixel is drawn in code** at low resolution and scaled up crisp: the 404-shaped map, the corridor, both characters. Only colours from one palette.
- **A hand-made pixel font** ([`font/`](assets/404/font)) used by both the canvas and the page text.
- **Every sound is synthesized** with WebAudio: the CW beacon, crackle, creaks, knocks, the heartbeat, the breaker. The menu plays the trailer's chiptune theme (rendered by [`tools/trailer/theme.py`](tools/trailer/theme.py)) once you turn sound on, and fades out when you enter the corridor.
- **The trailer is rendered from the real game.** [`tools/trailer/`](tools/trailer) drives the actual modules frame by frame, scores them with a synthesized soundtrack, and muxes the MP4 with ffmpeg.

<details>
<summary>Run it locally</summary>

```sh
node tools/serve.mjs                    # http://localhost:4040/wrok (missing paths → 404.html, status 404)
node tools/check-404.mjs                # statuses + every asset
node tools/check-404.mjs https://good-404-page.vercel.app
node tools/test-routes.mjs && node tools/test-signal.mjs
```

Add `?debug` to any missing path to play-test the corridor with a bot:
`const { play } = await import('/tools/preview/bot.js'); await play({ lag: 0.2 })`.
Each module has a visual harness in [`tools/preview/`](tools/preview).
</details>

<details>
<summary>Project layout</summary>

```
404.html                   the error page (works before / without JS)
assets/404/app.js          scenes, Morse clock, HUD, input, popups, secret, guestbook UI
assets/404/signal.js       address → Morse call sign → pulse timeline
assets/404/routes.js       portfolio routes + typo-tolerant "did you mean"
assets/404/map*.js         the 404-shaped station map: layout, sprites, zoom, breaker
assets/404/corridor*.js    the corridor: stealth gameplay + pre-baked environment art
assets/404/characters.js   the visitor and the thing under the floor
assets/404/audio.js        synthesized sound
assets/404/font.js, font/  the pixel font (canvas + WOFF)
assets/404/palette.js      the only colours used anywhere
assets/404/pixel.js        pixel-art toolkit: dithering, pixelize, seeded RNG
assets/404/i18n.js         English / हिन्दी / Español
sw.js                      offline support
api/notes.js               guestbook (optional Upstash Redis via the Vercel Marketplace)
tools/                     dev server, checks, tests, font builder, trailer renderer
```
</details>

<details>
<summary>Exits and the shared guestbook</summary>

Every exit goes to the portfolio at <https://junaidahamed.runs-on.dev>: **Home** is `/`, and the suggested door comes from [`PORTFOLIO-ROUTES.md`](PORTFOLIO-ROUTES.md).

Guestbook notes stay on each visitor's device until storage is connected. To share them, add **Upstash Redis** from the Vercel Marketplace (it sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`) and redeploy.
</details>

## Credits & AI disclosure

- **Concept, direction and navigation design:** Junaid. The concept was developed with OpenAI Codex; the four concept images in [`docs/under-the-floor/`](docs/under-the-floor) were made with OpenAI image generation (reference only, not shipped).
- **Code, pixel art, font, sound and trailer:** built with Anthropic's Claude (Claude Code), directed by Junaid.
- **Third-party assets, libraries or fonts:** none.

MIT licensed.
