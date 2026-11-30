// Play-test bot for the corridor. Load a missing URL with ?debug, then in the console:
//   const { play } = await import('/tools/preview/bot.js');
//   await play({ lag: 0.2 })          // careful: walks only while the signal masks steps
//   await play({ reckless: true })    // holds → the whole time
// Both bots type the call sign's first letter at the locked door (hud.lock), so a
// reckless run can only fail because of the listener.
// It drives the game with synthetic 60 Hz steps, so it works in background tabs too.

export async function play({ lag = 0.2, reckless = false, exit = 'alt', maxSeconds = 150 } = {}) {
  const S = window.__404, step = window.__404step;
  if (!S || !step) throw new Error('open the page with ?debug');
  let now = performance.now() + 1e5;
  const run = (sec) => { for (let i = 0; i < sec * 60; i++) { now += 1000 / 60; step(now); } };
  for (let i = 0; i < 200 && !(S.ready && S.gameReady); i++) await new Promise((r) => setTimeout(r, 50));

  if (S.scene !== 'corridor') {
    document.getElementById('find-way').click();
    run(1.5);
    const b = document.querySelector(`[data-exit=${exit}]`) || document.querySelector('[data-exit=home]');
    if (b) b.click();
    run(0.5);
  }

  const fire = (type) => dispatchEvent(new KeyboardEvent(type, { key: 'ArrowRight', bubbles: true }));
  const hist = [];
  const L = Math.round(lag * 60);
  let walking = false, t = 0;
  for (let i = 0; i < 60 * maxSeconds; i++) {
    const s = S.timeline.sample(S.sigT);
    hist.push(s.masked);
    const hud = S.corridor.getHud();
    if (hud.lock && !hud.lock.open && S.corridor.letterTyped) S.corridor.letterTyped(hud.lock.letter);
    const safe = hist.length > L && hist[hist.length - 1 - L] && s.masked && (!hud.nearLoose || s.maskKind === 'dash');
    const want = reckless || safe;
    if (want !== walking) { walking = want; fire(want ? 'keydown' : 'keyup'); }
    now += 1000 / 60; step(now); t += 1 / 60;
    const h = S.corridor && S.corridor.getHud();
    if (!h) return { result: 'left corridor', t: +t.toFixed(1) };
    // locked door: wait for it to open; no lock: arriving is enough; older builds: progress
    const through = h.lock ? h.lock.open : 'atDoor' in h ? h.atDoor : h.progress > 0.97;
    if (through) { fire('keyup'); return { result: 'door', t: +t.toFixed(1), caught: h.caughtCount }; }
  }
  fire('keyup');
  return { result: 'timeout', t: maxSeconds, caught: S.corridor.getHud().caughtCount };
}
