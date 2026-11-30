# Submission notes — 404 Hackathon

Copy-ready answers for the haX.baby submission workspace.

## Links

- **Live site:** https://good-404-page.vercel.app/
- **Verified HTTP 404 (same host):** https://good-404-page.vercel.app/wrok (shallow) and https://good-404-page.vercel.app/deep/lost/page (nested)
- **Repository:** https://github.com/Junaid2-7777/good-404-page
- **Trailer / walkthrough video:** https://youtu.be/98I1AauTahA

## Project story

**World:** Haunted.

**404** turns a broken link into a radio beacon's last broadcast. Station 404 is a navigation beacon that keys every lost address as a Morse call sign, so lost people can find their way home. The evacuation map's corridors spell **404**. Your typo is already on the air: `/wrok` becomes `W R O K`, `.-- .-. --- -.-`.

Pick **Find your way back** and the camera drops into a junction. One door leads Home, the other to what you probably meant (`/wrok → Work`). Then the corridor: a figure crouches under the floorboards with its ear to the wood. **Walk while the transmitter crackles. Stop when it goes quiet.** Every Morse pulse masks your footsteps. A step in the silence creaks a board, and it crawls toward the sound. Loose boards only stay quiet under a long pulse. Pick **Take the easy way out** instead and the breaker trips: red current races through the map's wiring, the lamps die, and you're home.

The missing address *is* the level. Its letters set the rhythm. Short paths are padded with letters knocked from beneath the floor. The full path seeds the loose boards, so sharing a broken link shares the exact encounter. Come back and the wall remembers where you were caught.

It's helpful first. You get a true HTTP 404 for every missing path, and the explanation and Home link are plain HTML that work before the game loads. Typo-tolerant "Did you mean…?" matching covers the portfolio's real routes. **Go home** stays visible in every scene. After two catches or 40 seconds, the corridor offers to skip.

All six side quests are in: the guestbook of the lost (templated notes chalked on the wall), the way back, synthesized sound with a mute, offline support via a service worker, a secret (try SOS), and English / हिन्दी / Español.

**How we built it:** no framework and no build step. All pixel art is drawn in code at low resolution and upscaled pixel-perfect. Synthesized WebAudio, a hand-made pixel font, about 90 KB transferred, zero third-party requests.

## AI disclosure

- **Anthropic Claude (Claude Code):** wrote the code, the procedural pixel art, the pixel font, the synthesized sound and the translations, under Junaid's direction. This included parallel sub-agents for separate modules.
- **OpenAI Codex:** used to develop the original concept and navigation design (`docs/under-the-floor.md`).
- **OpenAI image generation:** the four concept images in `docs/under-the-floor/` (reference only; not shipped in the page).

## Asset credits

None. No third-party libraries, fonts, images or audio are used.
