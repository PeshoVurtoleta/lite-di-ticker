# Changelog

All notable changes to `@zakkster/lite-di-ticker` are documented here. The format
follows Keep a Changelog; the project uses semantic versioning. The version is
synced in three places at once: `package.json`, the `VERSION` const in `Ticker.js`,
and this file's top entry.

## [1.0.0-alpha.1] - 2026-08-10

First scoped release. A frame-loop counterpart to `@zakkster/lite-di-cron`, built
on the shipped `@zakkster/lite-di-container` v2.0.0 surface (`multi`, `getAll`,
`has`, `isBooted`, `boot`, `reset`) and driven by `@zakkster/lite-raf` v1.1.0's
`rafEffect(fn, { lane })` priority lanes.

### Added
- `Ticker` class: a static, DI-wired system ticker for lite-raf. Systems are
  classes with an `update(dt, time)` method, registered before boot as per-lane
  container multi-bindings (`ticker:lane:<lane>`), resolved ONCE at `start()` into
  three flat arrays, and driven by index across the `pre` -> `normal` -> `post`
  lanes.
- `system(name, SystemClass, { lane?, deps? })` -- pre-boot registration; delegates
  the binding to `container.multi`. Duplicate id, an invalid lane, or a post-boot
  call throws (fail closed).
- `tick(dt, time)` -- the headless, synchronous frame driver: runs
  `pre -> normal -> post` over the resolved systems through one shared per-lane
  loop. 0 bytes/frame (hard-gated). A no-op before resolve or after `dispose()`.
- `start()` / `stop()` / `dispose()` -- resolve-and-bind, unbind-keep-systems, and
  tear-down-and-release. `start()` binds three `rafEffect` lanes that route through
  the SAME `_runLane` as `tick()`, so live rAF frames and manual ticks share one
  hot body.
- `enable(name, isEnabled)`, `pause()`, `resume()`, `running`, `resolved`,
  `VERSION`, `OPTIONS`.

### Fixed (from the staged source, `DIT.js`)
- D1 (fail-OPEN lane resolution). `start()` gated the WHOLE resolve block on `pre`
  being non-empty, so a normal-only topology silently never ticked. Resolution is
  now a single `_resolved` boolean; all three lanes resolve independently and
  unconditionally (`has(lane) ? getAll(lane) : []`).
- D2 (stale instances). `stop()` cleared the rafEffects but never released
  `_systems`, so a re-`start()` after a container teardown re-bound over
  TORN-DOWN instances. A new `dispose()` releases `_systems` / `_enabled` /
  `_disposeFns` and clears `_resolved`; the next `start()` on a re-booted container
  re-resolves fresh and re-binds fresh closures. `tick()` reads the live arrays, so
  a post-dispose tick is a no-op -- it never runs stale instances.
- D3 (ASCII). The U+2550 box-drawing banners are gone; the source is ASCII-only.
- D4 (fail-closed options). The constructor now validates: a null/undefined
  container, a non-function `getDelta`/`getTime`, and a non-finite or `<= 0`
  `timeScale` each throw a `TypeError`; an unknown option key throws with a
  case-insensitive 3-char-prefix did-you-mean hint. `OPTIONS` is frozen.

### Fail-closed contract
- Unknown constructor option keys throw with a did-you-mean hint; bad option types
  throw a `TypeError`.
- Post-boot `system()` throws; a post-dispose or pre-resolve `tick()` is a no-op
  (never ticks stale or unresolved instances).
- `stop()` and `dispose()` release the three `rafEffect` subscriptions (no
  lite-raf / lite-signal effect leak). No `console.*` anywhere.

### Proven
- `node --expose-gc test/torture.mjs`: T0 ticker laws (lane order, DI deps, enabled
  / pause gating, timeScale, the D1 empty-pre fix, did-you-mean), T3 lifecycle
  (register -> boot -> start -> tick -> stop -> dispose; post-boot register throws;
  A2 dispose + container reboot -- torn-down 0 calls, fresh 3; post-dispose tick
  no-op), T5 fuzz (32 seeds, differential enable/pause/tick replay), T6 the
  0 B/frame gate over 1e6 frames on a 64-system fan-out (maxMajor 0), T7 soak (500
  start/dispose cycles, lite-leak size 0, peak <= 2x baseline, + a 1e6-frame
  maxMajor<=0 soak), T9 controls (ASCII + per-frame alloc break + whole-suite break
  each exit 1).
- Frame allocation: sync `tick` 0.000 B/frame (hard gate).
- ASCII-only source; zero runtime dependencies (the container and lite-raf are peer
  dependencies, not bundled).

[1.0.0-alpha.1]: https://www.npmjs.com/package/@zakkster/lite-di-ticker
