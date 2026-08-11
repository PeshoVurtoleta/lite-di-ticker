/**
 * Reference app -- a headless frame loop (gate-3 downstream consumer).
 *
 * Proves @zakkster/lite-di-ticker "in anger": DI-constructed SYSTEMS (classes with an
 * update(dt, time)) registered under a boot-locked topology across three priority lanes
 * (pre -> normal -> post), resolved once at start and driven by index. The whole run is
 * DETERMINISTIC and HEADLESS: a minimal requestAnimationFrame shim lets start()/stop()/
 * dispose() bind their lanes, and frames are driven by hand with tick(dt, time) -- no
 * real rAF, no wall clock -- so lane order and dt scaling are asserted exactly.
 *
 * It exercises every public export and method end-to-end, not in fragments:
 *   - new Ticker(container, { timeScale, getDelta, getTime })   + OPTIONS + VERSION
 *   - system(name, Class, { lane, deps })                       (DI-constructed, chainable)
 *   - start() / stop() / dispose() / running / resolved         (the lifecycle)
 *   - tick(dt, time)                                            (headless, 0 B/frame)
 *   - timeScale getter + live validated setter                 (re-scales dt at runtime)
 *   - getDelta / getTime injection                             (the real rAF-lane seam)
 *   - pause() / resume()                                        (gate the whole loop)
 *   - enable(name, isEnabled)                                   (per-system gating)
 *   - lane order pre -> normal -> post and dt scaled by timeScale
 *   - the fail-closed contract: unknown option, non-function getDelta, bad timeScale,
 *     null container, system() after boot, a duplicate name, an invalid lane -- all throw;
 *     a tick() before resolve or after dispose is a silent no-op (never a torn-down run).
 *
 * NOTE ON stop(): stop() deliberately DROPS the resolution (resolved -> false) and a
 * tick() afterward is a no-op; a re-start() RE-RESOLVES fresh. This is a fail-closed
 * guard -- a retained system list could otherwise tick torn-down instances if the
 * container were reset between stop() and start(). Per-system enabled flags are re-queued
 * by name, so a toggle survives a stop()/start() cycle (asserted below).
 *
 * It is self-verifying: every claim is asserted with node:assert, so a broken contract
 * exits non-zero. Run it: `npm run example` (or `node examples/frame-loop.mjs`).
 * ASCII-only; the only imports are the @zakkster packages and node:assert.
 *
 * NOTE: @zakkster/lite-di-container AND @zakkster/lite-raf are PEER dependencies -- install
 * them alongside (`npm i @zakkster/lite-di-container @zakkster/lite-raf`) to run this from
 * a tarball. lite-raf is a real rAF loop; headless, we shim requestAnimationFrame so the
 * lane subscriptions bind while frames are driven by hand.
 */

import assert from 'node:assert/strict';
import { Container } from '@zakkster/lite-di-container';
import { Ticker, OPTIONS, VERSION } from '@zakkster/lite-di-ticker';

// Headless rAF shim: CAPTURE the scheduled callback (return a dummy id) but never fire
// it -- frames are driven by hand. Most of this app drives the synchronous tick(dt,time)
// path, so the captured callback simply sits unused; section 6 invokes it once to drive a
// real rAF-lane frame and prove the injected getDelta/getTime reach it.
let pendingRaf = null;
if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (cb) => { pendingRaf = cb; return 1; };
    globalThis.cancelAnimationFrame = () => { pendingRaf = null; };
}

/** Tiny ASCII logger -- a demo prints, but never from library source. */
const out = (line) => process.stdout.write(line + '\n');

/** Shared throw asserter -- returns the caught error for message/type checks. */
const throwsOn = (fn, label) => {
    let e = null;
    try { fn(); } catch (err) { e = err; }
    assert.ok(e instanceof Error, label + ' MUST fail closed (throw)');
    return e;
};

// A per-frame trace the systems record into, as 'lane:name@dt'. In a real app these are
// your input sampler, physics integrator, renderer, and post-frame smoother.
let frame = [];
class Input { update(dt) { frame.push('pre:input@' + dt); } }
class Physics { constructor(world) { this.world = world; } update(dt) { frame.push('normal:physics@' + dt); this.world.steps++; } }
class Render { constructor(scene) { this.scene = scene; } update(dt) { frame.push('normal:render@' + dt); this.scene.draws++; } }
class Smooth { update(dt) { frame.push('post:smooth@' + dt); } }

// ---------------------------------------------------------------------------
// Wire the container + ticker. Registration is PRE-BOOT only (static topology).
// timeScale 2.0 -> every update sees dt doubled.
// ---------------------------------------------------------------------------
const c = new Container();
const world = { steps: 0 };
const scene = { draws: 0 };
c.value('world', world);
c.value('scene', scene);

const ticker = new Ticker(c, { timeScale: 2.0 });
ticker.system('input', Input, { lane: 'pre' })
    .system('physics', Physics, { lane: 'normal', deps: ['world'] })
    .system('render', Render, { lane: 'normal', deps: ['scene'] })
    .system('smooth', Smooth, { lane: 'post' });
c.boot();

out('frame-loop reference app -- @zakkster/lite-di-ticker v' + VERSION);
assert.ok(Object.isFrozen(OPTIONS), 'OPTIONS must be frozen');
assert.deepEqual([...OPTIONS], ['timeScale', 'getDelta', 'getTime']);
assert.ok(typeof VERSION === 'string' && VERSION.length > 0);

// Before start(): unresolved, so a tick() is a silent no-op (no torn-down/unresolved run).
assert.equal(ticker.resolved, false);
frame = []; ticker.tick(16, 0);
assert.deepEqual(frame, [], 'a tick() before start() is a no-op');

// ---------------------------------------------------------------------------
// 1. Resolve + drive one frame. Lane order is pre -> normal -> post; within a lane,
//    registration order; dt is scaled by timeScale (16 * 2.0 = 32).
// ---------------------------------------------------------------------------
ticker.start();
assert.equal(ticker.resolved, true);
assert.equal(ticker.running, true);
frame = [];
ticker.tick(16, 1000);
out('\n-- one frame (timeScale 2.0) ----------------------------------------');
out('tick(16) -> ' + frame.join('  '));
assert.deepEqual(frame, ['pre:input@32', 'normal:physics@32', 'normal:render@32', 'post:smooth@32'],
    'lanes run pre -> normal -> post, registration order within a lane, dt scaled by timeScale');
assert.equal(world.steps, 1);
assert.equal(scene.draws, 1);

// timeScale is a public, validated, live-mutable accessor: read it, re-scale mid-run,
// and a bad assignment (<=0 / non-finite) throws (fail closed). Restore it afterward.
assert.equal(ticker.timeScale, 2.0, 'the getter reflects the constructor option');
ticker.timeScale = 4.0;
frame = []; ticker.tick(16, 1001);
assert.deepEqual(frame, ['pre:input@64', 'normal:physics@64', 'normal:render@64', 'post:smooth@64'],
    'assigning timeScale live re-scales the dt every system sees');
throwsOn(() => { ticker.timeScale = 0; }, 'timeScale set to 0');
throwsOn(() => { ticker.timeScale = -1; }, 'timeScale set negative');
ticker.timeScale = 2.0; // restore for the frames below

// ---------------------------------------------------------------------------
// 2. pause() gates the whole loop; resume() restores it.
// ---------------------------------------------------------------------------
ticker.pause();
frame = []; ticker.tick(16, 1016);
assert.deepEqual(frame, [], 'a paused tick runs no system');
ticker.resume();

// ---------------------------------------------------------------------------
// 3. enable(name, false) gates a single system; the rest of the lane still runs.
// ---------------------------------------------------------------------------
ticker.enable('render', false);
frame = []; ticker.tick(16, 1032);
assert.deepEqual(frame, ['pre:input@32', 'normal:physics@32', 'post:smooth@32'],
    'the disabled system is skipped; its lane-mate still runs');

// ---------------------------------------------------------------------------
// 4. stop() DROPS the resolution (fail-closed); tick() is then a no-op; a re-start()
//    RE-RESOLVES, and the earlier enable(false) toggle survives (re-queued by name).
// ---------------------------------------------------------------------------
ticker.stop();
assert.equal(ticker.running, false);
assert.equal(ticker.resolved, false, 'stop() drops the resolution');
frame = []; ticker.tick(16, 1048);
assert.deepEqual(frame, [], 'a tick() after stop() is a no-op');
ticker.start();
assert.equal(ticker.resolved, true, 're-start() re-resolves fresh');
frame = []; ticker.tick(16, 1064);
assert.deepEqual(frame, ['pre:input@32', 'normal:physics@32', 'post:smooth@32'],
    'the enable(false) toggle survived the stop()/start() cycle');
ticker.enable('render', true);

// ---------------------------------------------------------------------------
// 5. dispose() tears down fully: resolved -> false, and a tick() is a no-op.
// ---------------------------------------------------------------------------
ticker.dispose();
assert.equal(ticker.resolved, false, 'dispose() drops the resolution');
frame = []; ticker.tick(16, 1080);
assert.deepEqual(frame, [], 'a tick() after dispose() is a no-op');

// ---------------------------------------------------------------------------
// 6. getDelta / getTime injection -- the REAL rAF-lane seam, the ONE path tick(dt,time)
//    does not cover. A headless consumer feeds deterministic dt/time by injecting these;
//    start() schedules a real frame callback (captured by our shim), and driving that
//    callback runs the lanes with dt = getDelta() * timeScale and time = getTime().
// ---------------------------------------------------------------------------
{
    const cInj = new Container();
    let seen = null;
    class Probe { update(dt, time) { seen = { dt, time }; } }
    const injected = new Ticker(cInj, { timeScale: 1, getDelta: () => 10, getTime: () => 777 });
    injected.system('probe', Probe, { lane: 'normal' });
    cInj.boot();
    pendingRaf = null;
    injected.start();
    assert.equal(typeof pendingRaf, 'function', 'start() scheduled a real rAF frame callback');
    const driveFrame = pendingRaf; pendingRaf = null;
    driveFrame(9999); // drive one real frame through lite-raf's captured loop
    assert.deepEqual(seen, { dt: 10, time: 777 },
        'injected getDelta/getTime feed the real rAF frame (dt = getDelta()*timeScale, time = getTime())');
    injected.dispose();
}

// ---------------------------------------------------------------------------
// 7. FAIL-CLOSED, proven. Construction guards, the boot-lock, and topology guards --
//    each message-matched so the assertion pins the specific guard.
// ---------------------------------------------------------------------------
const optErr = throwsOn(() => new Ticker(c, { timescale: 1 }), 'an unknown option key');
assert.match(optErr.message, /Unknown option/, 'unknown option is named');
throwsOn(() => new Ticker(c, { getDelta: 5 }), 'a non-function getDelta');
throwsOn(() => new Ticker(c, { timeScale: 0 }), 'a non-positive timeScale');
throwsOn(() => new Ticker(null), 'a null container');
// system() after boot is a static-topology violation (c is already booted).
const afterBoot = throwsOn(() => new Ticker(c).system('late', Input, { lane: 'pre' }), 'system() after boot');
assert.match(afterBoot.message, /Static topology violation/, 'after-boot names the topology guard');
// duplicate name and an invalid lane throw at registration (fresh, pre-boot ticker).
const fresh = new Ticker(new Container());
fresh.system('dup', Input, { lane: 'pre' });
const dupErr = throwsOn(() => fresh.system('dup', Render, { lane: 'normal' }), 'a duplicate system name');
assert.match(dupErr.message, /already registered/, 'duplicate name names the collision');
const laneErr = throwsOn(() => fresh.system('bad', Smooth, { lane: 'sideways' }), 'an invalid lane');
assert.match(laneErr.message, /Invalid lane/, 'invalid lane names the offending lane');

out('\n-- fail-closed ------------------------------------------------------');
out('unknown option, non-function getDelta, bad timeScale, null container, ' +
    'system()-after-boot, duplicate name, invalid lane all threw');

await c.shutdown();
out('\nreference app: OK (every contract asserted)');
