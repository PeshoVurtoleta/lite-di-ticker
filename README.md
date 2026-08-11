# @zakkster/lite-di-ticker

> Static, DI-wired system ticker for @zakkster/lite-raf. Systems are classes with an update(dt, time) method, registered before boot as per-lane container multi-bindings, resolved ONCE at start into three flat arrays, and driven by index across pre/normal/post lanes. The synchronous tick(dt, time) frame path allocates 0 bytes/frame -- hard-gated.

[![npm version](https://img.shields.io/npm/v/@zakkster/lite-di-ticker.svg?style=for-the-badge&color=latest)](https://www.npmjs.com/package/@zakkster/lite-di-ticker)
[![sponsor](https://img.shields.io/badge/sponsor-PeshoVurtoleta-ea4aaa.svg?logo=github)](https://github.com/sponsors/PeshoVurtoleta)
![Zero-GC](https://img.shields.io/badge/Zero--GC-frame-00C853?style=for-the-badge&logo=leaf&logoColor=white)
[![npm bundle size](https://img.shields.io/bundlephobia/minzip/@zakkster/lite-di-ticker?style=for-the-badge)](https://bundlephobia.com/result?p=@zakkster/lite-di-ticker)
[![npm downloads](https://img.shields.io/npm/dm/@zakkster/lite-di-ticker?style=for-the-badge&color=blue)](https://www.npmjs.com/package/@zakkster/lite-di-ticker)
[![npm total downloads](https://img.shields.io/npm/dt/@zakkster/lite-di-ticker?style=for-the-badge&color=blue)](https://www.npmjs.com/package/@zakkster/lite-di-ticker)
![Tree-Shakeable](https://img.shields.io/badge/tree--shakeable-yes-brightgreen)
![TypeScript](https://img.shields.io/badge/TypeScript-Types-informational)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)

## The frame ticker the DI ecosystem was missing

`@zakkster/lite-di-container` already builds, wires, and tears down your object
graph. `@zakkster/lite-raf` already exposes the display's `requestAnimationFrame`
clock as reactive signals with `pre`/`normal`/`post` priority lanes. What sat in
the gap between them was a way to run your DI-constructed objects as a per-frame
system list -- built once at boot, torn down with everything else, and driven by a
single index loop that allocates nothing.

`lite-di-ticker` is that missing piece. Systems are classes with an
`update(dt, time)` method, registered as per-lane container multi-bindings; the
container constructs and caches them at boot; `start()` resolves each lane once
into a flat array and binds three `rafEffect` lanes. A single `tick(dt, time)`
walks the three lanes in order and calls each enabled system's `update` by index.
No per-frame closure, no allocation on the frame path.

This is the FRAME lane of the cadence trio -- `cron` (wall-clock) / `ticker`
(frame, this) / `lite-time` (reactive clock). It is NOT a wall-clock scheduler
(that is `@zakkster/lite-di-cron`) and NOT a virtual reactive clock (that is
`@zakkster/lite-time`).

```bash
npm install @zakkster/lite-di-ticker
```

Peer dependencies (not bundled, install them alongside):

```bash
npm install @zakkster/lite-di-container @zakkster/lite-raf
```

```javascript
import { Container } from '@zakkster/lite-di-container';
import { Ticker } from '@zakkster/lite-di-ticker';

class Physics { constructor(world) { this.world = world; } update(dt) { this.world.step(dt); } }
class Render  { constructor(scene) { this.scene = scene; } update() { this.scene.draw(); } }

const c = new Container();
c.value('world', myWorld);
c.value('scene', myScene);

const ticker = new Ticker(c);
ticker.system('physics', Physics, { lane: 'pre', deps: ['world'] })
      .system('render', Render, { lane: 'normal', deps: ['scene'] });
c.boot();
ticker.start();          // binds the rAF lanes; each frame runs pre -> normal -> post
```

---

## Table of contents

- [Why this exists](#why-this-exists)
- [What you get](#what-you-get)
- [The dispatch model](#the-dispatch-model)
- [API reference](#api-reference)
  - [Constructor](#constructor)
  - [Methods](#methods)
  - [Lanes](#lanes)
  - [Constants](#constants)
- [Composability with the container and lite-raf](#composability-with-the-container-and-lite-raf)
- [Zero-GC design notes](#zero-gc-design-notes)
- [Design decisions worth knowing](#design-decisions-worth-knowing)
- [Testing](#testing)
- [What this is not](#what-this-is-not)
- [Ecosystem](#ecosystem)
- [License](#license)

## Why this exists

A per-frame update loop and a DI container solve different halves of the same
problem and never meet. A hand-rolled `requestAnimationFrame` loop iterates a
list, but that list is a loose set of closures the container never sees, never
validates at boot, and never tears down. The container wires and tears down your
services, but has no frame primitive; lite-raf has the frame clock and the lanes,
but no notion of a DI-constructed system.

The `multi` bindings the container ships -- append a class to a group, resolve the
whole group with `getAll` -- are exactly what a system list needs. This package is
that use case: system classes registered per lane, resolved once at boot into flat
arrays, and dispatched by a frame tick that allocates nothing.

## What you get

- Systems that are first-class container citizens: constructed with their own
  injected dependencies, cached at boot, torn down on shutdown.
- A synchronous `tick(dt, time)` that allocates zero bytes per frame -- a
  `_paused` guard, a `Uint8Array` enabled-flag test, and an indexed `update` call,
  shared verbatim by the headless tick and all three rAF lanes.
- Three priority lanes -- `pre` -> `normal` -> `post` -- matching lite-raf's own
  drain order, for input/physics before draw before read-back.
- `timeScale` for slow-mo / fast-forward, validated on every assignment (a bad
  value throws, never silently freezes your dt).
- Headless testability: drive `tick(dt, time)` by hand with no DOM and no real
  rAF; the 0 B/frame gate and every correctness test run this way.
- Fail-closed behavior end to end: unknown options throw with a did-you-mean hint,
  a post-boot `system()` throws, and a pre-resolve or post-teardown `tick()` is a
  no-op that never runs stale instances.

## The dispatch model

<details>
<summary>How a single tick turns into three index loops (click to expand)</summary>

Registration is cold and happens before boot. `system(name, Class, { lane, deps })`
delegates to `container.multi('ticker:lane:' + lane, Class, deps)` and records the
lane + index. Nothing is constructed yet.

`start()` resolves each lane exactly once, gated on a single `_resolved` boolean.
All three lanes resolve independently and unconditionally -- `has(lane) ?
getAll(lane) : []` -- so a normal-only topology with an empty `pre` still resolves
and ticks. Each lane gets a `Uint8Array` of enabled flags (all 1 by default, minus
any queued toggles). Then three `rafEffect` lanes are bound.

`tick(dt, time)` is three flat loops, one per lane, through the shared `_runLane`:

```javascript
_runLane(lane, dt, time) {
    if (this._paused) return;
    const systems = this._systems[lane];   // live array -- no captured length
    const flags = this._enabled[lane];
    const len = systems.length;
    for (let i = 0; i < len; i++) {
        if (flags[i] === 1) systems[i].update(dt, time);
    }
}
```

The container owns the instances (nothing to build per frame), the enabled flags
are a pre-allocated typed array, and the loop reads the LIVE arrays -- no captured
length, no captured array reference. That is what makes it both 0 B/frame and
immune to a re-resolve swapping the arrays underneath a bound closure. The three
`rafEffect` lanes route through this exact same `_runLane`, so a live rAF frame and
a manual `tick()` share one hot body, and the lanes still interleave correctly with
any other app rafEffects.

</details>

## API reference

### Constructor

```typescript
new Ticker(container: Container, options?: {
  timeScale?: number;          // default 1.0
  getDelta?: () => number;     // default the lite-raf frameDelta signal
  getTime?: () => number;      // default the lite-raf frameTime signal
})
```

Valid keys: `timeScale` (default 1.0), `getDelta` (default `frameDelta`), and
`getTime` (default `frameTime`). An unknown key throws with a case-insensitive
3-char-prefix did-you-mean hint (`Unknown option 'timescale'. Did you mean
'timeScale'?`). A null/undefined container, a non-function `getDelta`/`getTime`, or
a non-finite or `<= 0` `timeScale` is a `TypeError`. `timeScale` stays validated
after construction: `ticker.timeScale = 0 | NaN | -1` throws (it never silently
freezes your dt).

### Methods

```typescript
system(name: string, SystemClass: SystemClass, opts?: { lane?: Lane, deps?: string[] }): this
enable(name: string, isEnabled: boolean): this
pause(): this
resume(): this
start(): this
stop(): this
dispose(): this
tick(dt: number, time: number): void
```

- `system` -- pre-boot registration only; delegates to `container.multi`.
  `opts.lane` is `'pre'|'normal'|'post'` (default `'normal'`); `opts.deps` are
  injected into the class. A duplicate id, an invalid lane, or a post-boot call
  throws (fail closed). Chainable.
- `enable` -- toggle a system by id. Queued before resolve, applied live after; the
  toggle survives a `stop()`/`start()` on an unchanged container.
- `pause` / `resume` -- gate the whole loop without dropping the resolution (the
  zero-cost suspend).
- `start` -- resolve (once) and bind the three rAF lanes. Idempotent while running.
- `stop` -- stop the loop and dispose the lane subscriptions, then DROP the
  resolution so the next `start()` re-resolves fresh from the container's current
  state (a resolution never survives a `stop()` as an unverified assumption).
  Enable toggles are remembered across it.
- `dispose` -- full tear-down: `stop()` plus discarding the remembered enable
  intents. The next `start()` re-resolves with every system at its default.
- `tick` -- drive one synchronous frame: `pre -> normal -> post`. 0 bytes/frame. A
  no-op before resolve or after dispose (never runs stale instances). `dt` is
  scaled by `timeScale`. Pass it explicitly to drive the loop headlessly (tests,
  fixed-step accumulators).

The lifecycle ladder is: `pause`/`resume` (loop off, instances and config kept) <
`stop` (loop off, resolution dropped and re-resolved next start, toggles
remembered) < `dispose` (also drops the toggle intents). Registrations
(`system()` calls) survive `stop()` and `dispose()` both.

### Lanes

`pre` -> `normal` -> `post`, matching lite-raf's own lane drain order. Use `pre`
for input sampling and physics integration, `normal` for the main update/draw, and
`post` for read-back and smoothing. Interpolation is a usage pattern, not a
separate lane in code: register a `damp()`-based system on `post`.

### Constants

| Export    | Type                | Meaning                                             |
| --------- | ------------------- | --------------------------------------------------- |
| `VERSION` | `string`            | Three-place-synced version (`1.0.0-alpha.1`).       |
| `OPTIONS` | `readonly string[]` | Frozen list of the only valid constructor options.  |

## Composability with the container and lite-raf

A full pipeline: values and singletons wired in the container, systems
DI-constructed by the ticker across lanes, reverse-order teardown at the end.

```javascript
import { Container } from '@zakkster/lite-di-container';
import { Ticker } from '@zakkster/lite-di-ticker';
import { damp } from '@zakkster/lite-raf';

class Input   { constructor(pad) { this.pad = pad; } update() { this.pad.sample(); } }
class Physics { constructor(world) { this.world = world; } update(dt) { this.world.step(dt); } }
class Render  { constructor(scene, cam) { this.scene = scene; this.cam = cam; } update() { this.scene.draw(this.cam); } }
class Follow  {
  constructor(cam, target) { this.cam = cam; this.target = target; }
  update(dt) { this.cam.x = damp(this.cam.x, this.target.x, 10, dt * 0.001); }
}

const c = new Container();
c.value('pad', gamepad);
c.value('world', world);
c.value('scene', scene);
c.value('cam', camera);
c.value('target', player);

const ticker = new Ticker(c, { timeScale: 1 });
ticker.system('input', Input, { lane: 'pre', deps: ['pad'] })
      .system('physics', Physics, { lane: 'pre', deps: ['world'] })
      .system('render', Render, { lane: 'normal', deps: ['scene', 'cam'] })
      .system('follow', Follow, { lane: 'post', deps: ['cam', 'target'] });
c.boot();
ticker.start();                       // hot path: 0 B/frame across the fan-out

await c.shutdown();                    // tears down every system in reverse order
```

## Zero-GC design notes

<details>
<summary>Frame allocation, measured and gated (click to expand)</summary>

The synchronous frame path is the whole point of the package -- and the hottest
path in the entire `@zakkster/lite-di-*` suite -- so it is gated at exactly zero,
not "small", zero, two independent ways in `test/torture.mjs`: `measureAllocs` at
`maxBytesPerCall: 0` (retained bytes, forced collection) and
`measureOps(stabilize: 'deep')` over 1,000,000 frames on a 64-system fan-out with
`checkNoGc(maxMajor: 0)` (no major GC, no ArrayBuffer growth).

| Path                              | Allocation      | How it is gated                            |
| --------------------------------- | --------------- | ------------------------------------------ |
| `tick` (sync frame, N systems)    | 0.000 B/frame   | HARD gate at 0 over 1e6 frames, maxMajor 0 |

What makes 0 B/frame possible: the container owns the system instances (nothing to
build per frame), the enabled flags are a pre-allocated `Uint8Array`, the delta is
one number multiply, and `_runLane` reads the live `_systems` / `_enabled` arrays
directly -- no captured length, no captured array, no per-frame closure. Because
the loop never captures the arrays, a `stop()` + re-`start()` (which re-resolves
and swaps them) can never leave a bound closure iterating a stale array.

Numbers reproduce with `node --expose-gc test/torture.mjs` (gated by
`@zakkster/lite-gc-profiler`; retention proven by `@zakkster/lite-leak`).

</details>

## Design decisions worth knowing

- **One shared per-lane loop.** `tick(dt, time)` and all three `rafEffect` lanes
  route through a single `_runLane(lane, dt, time)`. The headless tick and the live
  rAF frame run byte-for-byte the same body, so the 0 B/frame gate proves the real
  path, not a test-only shim.
- **A resolution never survives a `stop()`.** The staged source kept `_systems`
  across `stop()`, so a container teardown between `stop()` and the next `start()`
  left it re-binding over torn-down instances. `stop()` now drops the resolution
  (re-resolving fresh on the next `start()`) while remembering enable toggles, so a
  restart on an unchanged container is seamless but a restart after a teardown is
  fail-closed and correct.
- **The frame loop reads live arrays, never captured ones.** A per-lane closure
  that captured its array + length at bind time would tick a stale array after a
  re-resolve. `_runLane` reads `this._systems[lane]` each frame, so re-resolution
  is always safe -- and it costs nothing (a property read, not an allocation).
- **`timeScale` is a validated accessor.** It is a public field you set at runtime,
  so a bad assignment (`0`, `NaN`, negative, non-finite) throws rather than
  silently freezing or corrupting every system's dt. Null is not zero.
- **Fail closed on configuration and topology.** Unknown option keys throw with a
  did-you-mean hint; a post-boot `system()` throws; an invalid lane (including an
  inherited object key like `__proto__`) throws the "Invalid lane" error, not a raw
  `TypeError`. There is no silent-ignore default and no `console.*` anywhere.
- **Deterministic by injection.** Pass `getDelta` / `getTime` and drive `tick()` by
  hand for a fully deterministic, headless loop in tests -- no DOM, no real rAF, no
  frame-timing flakiness.

## Testing

- `npm test` -- 36 `node:test` cases (behavioural coverage plus a case per
  assertion A1..A9, including the boundary matrix).
- `npm run torture` -- `node --expose-gc test/torture.mjs`: T0 ticker laws (lane
  order, DI deps, enabled/pause gating, timeScale, the empty-pre D1 fix,
  did-you-mean), T3 lifecycle (register -> boot -> start -> tick -> stop -> dispose;
  post-boot register throws; A2/A7 dispose-and-stop reboot -- torn-down 0 calls,
  fresh tick; A6 toggle survives stop/start), T5 fuzz (32 seeds, differential
  enable/pause/tick replay), T6 the 0 B/frame gate over 1e6 frames on a 64-system
  fan-out (maxMajor 0), T7 soak (500 start/dispose cycles, lite-leak size 0, peak
  <= 2x baseline, + a 1e6-frame `maxMajor<=0` soak), T9 controls (each gate proven
  able to fail: `DI_ASCII_BREAK`, `DI_ALLOC_BREAK`, `DI_TORTURE_BREAK`).
- `npm run example` -- [`examples/frame-loop.mjs`](examples/frame-loop.mjs): a shipped,
  self-verifying reference consumer. A headless frame loop with DI-constructed systems
  across the pre / normal / post lanes, driven DETERMINISTICALLY by hand-called
  `tick(dt, time)` (a capturing rAF shim lets the lifecycle bind). It asserts the exact
  lane order and `timeScale` scaling, the live `timeScale` setter, `getDelta`/`getTime`
  injection driven through one real captured rAF frame, `pause`/`enable` gating, the
  `start`/`stop`/`dispose` lifecycle (stop drops the resolution; a re-start re-resolves and
  the enable toggle survives), the no-op `tick` before resolve / after dispose, and the
  fail-closed construction + topology guards -- all with `node:assert`, so a broken
  contract exits non-zero. It is the downstream proof that the 1.0.0 API works in anger.
- `npm run verify` -- all three, in order. `prepublishOnly` runs `verify`.

## What this is not

- Not a wall-clock scheduler. For `setInterval` / fixed-interval / cron-expression
  cadence, use `@zakkster/lite-di-cron`; this is a display-frame loop.
- Not a virtual, reactive clock. For a clock you advance by hand and subscribe to,
  use `@zakkster/lite-time`.
- Not a fixed-timestep simulator. This is a variable-Hz display loop; run your own
  accumulator inside a `pre`-lane system if you need a fixed sim tick.
- Not the rAF loop itself. The frame clock, signals, and lanes live in
  `@zakkster/lite-raf` (a peer dependency).
- Not the container. Wiring, lifetimes, scopes, and teardown live in
  `@zakkster/lite-di-container` (a peer dependency).

## Ecosystem

- `@zakkster/lite-di-container` -- the DI container this ticker is built on (peer
  dependency).
- `@zakkster/lite-raf` -- the requestAnimationFrame clock and priority lanes this
  ticker drives (peer dependency).
- `@zakkster/lite-di-cron` -- the wall-clock sibling of the cadence trio.
- `@zakkster/lite-di-event-bus` -- the sibling DI fan-out primitive.
- `@zakkster/lite-gc-profiler` -- the allocation/GC gate used to prove 0 B/frame.
- `@zakkster/lite-leak` -- the retention witness used in the soak tier.

## License

MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
