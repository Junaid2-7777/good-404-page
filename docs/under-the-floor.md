# Under the Floor

A 16-bit horror 404 page set inside a radio station. The visitor's mistyped address determines when it's safe to walk. The working address they choose determines which door they're trying to reach.

## The station map

The evacuation map itself spells **404**. Its corridors, recording booths and stairwells form the three digits. An amber triangle marks the visitor. A red light occasionally moves in the room on the other side of the wall.

![Radio station floor plan shaped like 404, showing the missing path /wrok and the two opening choices](under-the-floor/station-map.webp)

For a visit to `/wrok`, the map reads **Page not found: /wrok**. If `/work` exists and is a close match, it adds **Did you mean /work?** The opening offers two choices.

- **Find your way back** zooms into the nearest junction. The visitor chooses **Home** (`/`) or the suggested destination (`/work`). That choice sets the door at the end of the walk. If there's no convincing match, the walk toward Home starts immediately.
- **Take the easy way out [Home]** goes directly to `/`. The Home label stays visible even in a fresh tab with no browser history.

![Close-up of the junction showing routes to Home and /work](under-the-floor/choose-your-exit.webp)

## Crossing the floor

The view cuts to the corridor in profile. The selected exit is painted on the far door. Below the floorboards, someone is crouched in the crawlspace with an ear pressed to the wood.

**Walk while the transmitter crackles. Stop when it goes quiet.** A step in the silence makes a board creak. The listener crawls toward the spot that made the sound. The visitor can use that deliberately, creaking one board and slipping away during the next burst. When the visitor stands still, the listener keeps moving toward the last creak.

![Player in a yellow jacket crossing above the listener, with the Morse meter above and the /work exit ahead](under-the-floor/corridor.webp)

Reaching the lit door opens the chosen page. A visible Home link also works throughout the walk.

## How the address becomes the signal

Read the letters and digits of the missing URL's pathname in order, skipping separators. Use the first six if there are more than six. Keep four or five as entered. If there are fewer than four, append letters until there are four. Use the full pathname to seed both the padding and the loose-board positions, so sharing a broken link reproduces the encounter.

| Missing path | Signal | What the visitor experiences |
| --- | --- | --- |
| `/wrok` | W R O K | The opening W is one short burst and two long ones. Picking the Work exit keeps the original typo's rhythm. |
| `/radio` | R A D I O | All five letters play. |
| `/basement` | B A S E M E | The first six letters play. The whole path still influences the floorboards. |
| `/wo` | W O + two seeded letters | The radio sends W and O. As its activity light dies, two letters answer from beneath the floorboards. |

For `/wrok`, the four Morse groups are `.--`, `.-.`, `---`, and `-.-`. The amber meter shows every short and long pulse, including the answering knocks. All pulses mask footsteps. The gaps are dangerous. The visitor can play by watching the meter with sound off.

## The quick exit

The station breaker trips. A red afterimage spreads through the map's wiring, the lamps die, and the visitor goes home. A single dry crack accompanies the cut if the visitor has enabled sound. With reduced motion, the link opens Home immediately.

![Station map losing power with red traces and the message “Signal cut. Returning home.”](under-the-floor/quick-exit.webp)

## Web behavior and credits

Serve the custom page at the original missing URL with HTTP status 404 for both shallow and nested paths. Keep the explanation and Home link available before the artwork or game loads. Use keyboard-operable controls, start silent, and keep the sound toggle visible.

This concept follows the Haunted world in the [404 Hackathon brief](https://hax.baby/hack404/problem). Junaid developed the concept and navigation with OpenAI's Codex. The four concept images were generated with OpenAI image generation.
