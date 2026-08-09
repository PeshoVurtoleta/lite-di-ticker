/**
 * @zakkster/lite-di-ticker
 * ----------------------------------------------------------------------------
 * Static, DI-wired system ticker for @zakkster/lite-raf.
 *
 * A frame-loop counterpart to @zakkster/lite-di-cron: where cron dispatches on
 * the wall clock, this dispatches on the display's requestAnimationFrame cadence.
 * Systems are classes with an `update(dt, time)` method, registered before boot
 * as per-lane container multi-bindings (`ticker:lane:<lane>`), resolved ONCE at
 * start into three flat arrays -- pre, normal, post -- and driven by index.
 *
 * == The hot body ==
 * `_runLane(lane, dt, time)` is the single per-lane loop: a `_paused` guard, a
 * Uint8Array enabled-flag test, and an indexed `update` call. It reads the live
 * `_systems` / `_enabled` arrays (no captured lengths, no captured arrays), so it
 * allocates nothing per frame. It is shared verbatim by the public, headless
 * `tick(dt, time)` and by all three `rafEffect` closures bound in `start()`.
 *
 * == Headless testability ==
 * lite-raf is a real rAF browser loop; node:test has no DOM. `tick(dt, time)`
 * runs pre -> normal -> post synchronously over the resolved systems, so the
 * 0 B/frame gate and every correctness test drive it directly, with no DOM and no
 * real rAF. Only the start()/stop()/dispose() lifecycle needs a minimal global
 * requestAnimationFrame/cancelAnimationFrame shim.
 *
 * == The stale-instance contract (fail closed) ==
 * `start()` resolves the systems exactly once, gated on a single `_resolved`
 * boolean, and binds three rafEffects that capture ONLY the lane + delta/time
 * accessors -- never the arrays. `dispose()` stops the loop, disposes those
 * closures, releases `_systems` / `_enabled` / `_disposeFns`, and clears
 * `_resolved`. A `start()` after `dispose()` on a re-booted container re-resolves
 * fresh and re-binds fresh closures over the freshly resolved arrays. A `tick()`
 * after `dispose()` is a no-op: it never runs stale, torn-down instances.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 *
 * @module @zakkster/lite-di-ticker
 */

import {rafEffect, frameDelta, frameTime, startFrames, stopFrames} from '@zakkster/lite-raf';

/**
 * Three-place VERSION sync: package.json + this const + CHANGELOG.md are bumped
 * in one commit or not at all.
 * @type {string}
 */
export const VERSION = '1.0.0-alpha.1';

/**
 * The only accepted constructor option keys. Frozen so an unknown key is an
 * error with a did-you-mean hint, never a silent ignore (fail closed).
 * @type {readonly string[]}
 */
export const OPTIONS = Object.freeze([
    'timeScale',
    'getDelta',
    'getTime',
]);

/** Case-insensitive 3-char prefix used by the did-you-mean matcher. */
const PREFIX = 3;

/**
 * Cold-path did-you-mean. Builds a suggestion for an unknown option key by a
 * case-insensitive 3-char prefix match against OPTIONS. Only ever called when a
 * key is already known-bad, so it allocates nothing on the happy path.
 * @param {string} key
 * @returns {string} the matched option, or '' if none.
 */
function _suggest(key) {
    const p = String(key).slice(0, PREFIX).toLowerCase();
    for (let i = 0; i < OPTIONS.length; i++) {
        if (OPTIONS[i].slice(0, PREFIX).toLowerCase() === p) return OPTIONS[i];
    }
    return '';
}

export class Ticker {
    /**
     * @param {import('@zakkster/lite-di-container').Container} container
     * @param {Object} [options]
     * @param {number} [options.timeScale=1.0] Multiplier applied to the frame delta.
     * @param {Function} [options.getDelta=frameDelta] Delta (ms) accessor.
     * @param {Function} [options.getTime=frameTime] Time (ms) accessor.
     */
    constructor(container, options) {
        if (container === null || container === undefined) {
            throw new TypeError('[lite-di-ticker] container is required.');
        }
        this._container = container;

        // Option defaults. The happy path (no unknown key) does zero work beyond
        // the for-in walk; an unknown key fails closed with a did-you-mean hint.
        let timeScale = 1.0;
        let getDelta = frameDelta;
        let getTime = frameTime;

        if (options !== null && options !== undefined) {
            for (const key in options) {
                if (OPTIONS.indexOf(key) === -1) {
                    const hint = _suggest(key);
                    throw new Error("[lite-di-ticker] Unknown option '" + key + "'." +
                        (hint === '' ? '' : " Did you mean '" + hint + "'?"));
                }
            }
            if (options.timeScale !== undefined) {
                if (typeof options.timeScale !== 'number' ||
                    !Number.isFinite(options.timeScale) || !(options.timeScale > 0)) {
                    throw new TypeError('[lite-di-ticker] timeScale must be a finite number > 0.');
                }
                timeScale = options.timeScale;
            }
            if (options.getDelta !== undefined) {
                if (typeof options.getDelta !== 'function') {
                    throw new TypeError('[lite-di-ticker] getDelta must be a function.');
                }
                getDelta = options.getDelta;
            }
            if (options.getTime !== undefined) {
                if (typeof options.getTime !== 'function') {
                    throw new TypeError('[lite-di-ticker] getTime must be a function.');
                }
                getTime = options.getTime;
            }
        }

        this._timeScale = timeScale;
        this._getDelta = getDelta;
        this._getTime = getTime;

        this._running = false;
        this._paused = false;
        this._resolved = false;

        this._manifest = {pre: [], normal: [], post: []};
        this._nameToMeta = new Map();

        this._systems = {pre: [], normal: [], post: []};
        this._enabled = {pre: null, normal: null, post: null};

        this._pendingToggles = new Map();
        this._disposeFns = [];
    }

    /**
     * Multiplier applied to the frame delta before it reaches update(). Validated
     * on assignment with the SAME rule as the constructor (a finite number > 0):
     * a bad assignment throws, so timeScale can never silently freeze or corrupt
     * every system's dt (null is not zero). The hot path reads the backing
     * `_timeScale` field directly.
     * @returns {number}
     */
    get timeScale() {
        return this._timeScale;
    }

    set timeScale(v) {
        if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0)) {
            throw new TypeError('[lite-di-ticker] timeScale must be a finite number > 0.');
        }
        this._timeScale = v;
    }

    // -- Registration (cold path) --------------------------------------------

    /**
     * Register a system class under a lane. Pre-boot only; delegates the binding
     * to a per-lane container multi-binding (`ticker:lane:<lane>`).
     * @param {string} name Unique system id.
     * @param {new (...deps: any[]) => { update(dt: number, time: number): void }} SystemClass
     * @param {{ lane?: 'pre'|'normal'|'post', deps?: string[] }} [opts]
     * @returns {this}
     */
    system(name, SystemClass, {lane = 'normal', deps = []} = {}) {
        // Enforce static topology via the public boot lock: no private-state coupling.
        if (this._container.isBooted) {
            throw new Error("[lite-di-ticker] Static topology violation: cannot register '" +
                name + "' after boot.");
        }
        if (!Object.hasOwn(this._manifest, lane)) {
            throw new Error("[lite-di-ticker] Invalid lane '" + lane +
                "'. Use 'pre', 'normal', or 'post'.");
        }
        if (this._nameToMeta.has(name)) {
            throw new Error("[lite-di-ticker] System '" + name + "' is already registered.");
        }

        const index = this._manifest[lane].length;
        this._manifest[lane].push(name);
        this._nameToMeta.set(name, {lane, index});

        this._container.multi('ticker:lane:' + lane, SystemClass, deps);
        return this;
    }

    // -- Toggling ------------------------------------------------------------

    /**
     * Enable or disable a registered system by id. Works before resolve (queued)
     * or after (applied directly to the lane's flag array).
     * @param {string} name
     * @param {boolean} isEnabled
     * @returns {this}
     */
    enable(name, isEnabled) {
        const meta = this._nameToMeta.get(name);
        if (!meta) throw new Error("[lite-di-ticker] Unknown system '" + name + "'.");

        if (this._enabled[meta.lane]) {
            this._enabled[meta.lane][meta.index] = isEnabled ? 1 : 0;
        } else {
            this._pendingToggles.set(name, isEnabled);
        }
        return this;
    }

    pause() {
        this._paused = true;
        return this;
    }

    resume() {
        this._paused = false;
        return this;
    }

    // -- Lifecycle -----------------------------------------------------------

    /**
     * Resolve the systems (once) and bind the rAF lanes. Idempotent while running.
     * The resolve is gated on a single `_resolved` boolean and runs all three
     * lanes independently and unconditionally, so a normal-only topology (empty
     * pre) still resolves and ticks -- the D1 fix.
     * @returns {this}
     */
    start() {
        if (this._running) return this;

        if (!this._resolved) {
            const c = this._container;
            this._systems.pre = c.has('ticker:lane:pre') ? c.getAll('ticker:lane:pre') : [];
            this._systems.normal = c.has('ticker:lane:normal') ? c.getAll('ticker:lane:normal') : [];
            this._systems.post = c.has('ticker:lane:post') ? c.getAll('ticker:lane:post') : [];

            this._enabled.pre = new Uint8Array(this._systems.pre.length).fill(1);
            this._enabled.normal = new Uint8Array(this._systems.normal.length).fill(1);
            this._enabled.post = new Uint8Array(this._systems.post.length).fill(1);

            // Apply toggles queued before resolve.
            for (const [name, isEnabled] of this._pendingToggles) {
                const meta = this._nameToMeta.get(name);
                if (meta) this._enabled[meta.lane][meta.index] = isEnabled ? 1 : 0;
            }
            this._pendingToggles.clear();

            this._resolved = true;
        }

        // Fresh closures over the freshly resolved lanes (the D2 re-bind contract).
        this._disposeFns.push(this._bindLane('pre'));
        this._disposeFns.push(this._bindLane('normal'));
        this._disposeFns.push(this._bindLane('post'));

        startFrames();
        this._running = true;
        return this;
    }

    /**
     * Stop the rAF loop and dispose the lane subscriptions, then DROP the
     * resolution. A resolution must never survive a stop() as an unverified
     * assumption: if the container is torn down (shutdown/reset) between stop()
     * and the next start(), a retained `_systems` would re-bind and tick
     * TORN-DOWN instances (the D2 hazard). Before dropping, each system's current
     * enabled flag is re-queued into `_pendingToggles` by name, so a re-start on
     * an UNCHANGED container re-applies it -- no silent toggle loss. Registrations
     * (`_manifest` / `_nameToMeta`) are kept; the next start() re-resolves fresh
     * from the container's CURRENT state.
     * @returns {this}
     */
    stop() {
        if (!this._running) return this;

        stopFrames();

        for (let i = 0; i < this._disposeFns.length; i++) {
            const d = this._disposeFns[i];
            if (typeof d === 'function') d();
        }
        this._disposeFns = [];

        // Remember each system's current enabled state before dropping the flags.
        for (const [name, meta] of this._nameToMeta) {
            const flags = this._enabled[meta.lane];
            if (flags) this._pendingToggles.set(name, flags[meta.index] === 1);
        }
        this._systems.pre = [];
        this._systems.normal = [];
        this._systems.post = [];
        this._enabled.pre = null;
        this._enabled.normal = null;
        this._enabled.post = null;
        this._resolved = false;

        this._running = false;
        return this;
    }

    /**
     * Full tear-down: stop the loop and drop the resolution (as stop() does), AND
     * discard the remembered enable() intents (`_pendingToggles`). The next
     * start() re-resolves fresh with every system at its default (enabled). A
     * tick() after dispose() is a no-op. Registrations are kept (A2 relies on it).
     * @returns {this}
     */
    dispose() {
        this.stop();

        this._systems.pre = [];
        this._systems.normal = [];
        this._systems.post = [];
        this._enabled.pre = null;
        this._enabled.normal = null;
        this._enabled.post = null;
        this._disposeFns = [];
        this._pendingToggles.clear();
        this._resolved = false;
        return this;
    }

    /**
     * Whether the rAF loop is running.
     * @returns {boolean}
     */
    get running() {
        return this._running;
    }

    /**
     * Whether the systems have been resolved (start() called since construction /
     * last dispose()).
     * @returns {boolean}
     */
    get resolved() {
        return this._resolved;
    }

    // -- Execution -----------------------------------------------------------

    /**
     * The single per-lane hot body. Reads the LIVE `_systems` / `_enabled` arrays
     * (no captured length, no captured array), honors `_paused` and the per-system
     * enabled flag, and calls `update(dt, time)` by index. Zero allocation.
     * @param {'pre'|'normal'|'post'} lane
     * @param {number} dt
     * @param {number} time
     */
    _runLane(lane, dt, time) {
        if (this._paused) return;
        const systems = this._systems[lane];
        const flags = this._enabled[lane];
        const len = systems.length;
        for (let i = 0; i < len; i++) {
            if (flags[i] === 1) systems[i].update(dt, time);
        }
    }

    /**
     * Drive one synchronous frame over the resolved systems: pre -> normal ->
     * post, in order, through the shared `_runLane`. A no-op before resolve or
     * after dispose (fail closed -- never ticks stale instances). Headless: no
     * DOM, no rAF. The `dt` is scaled by `timeScale`, matching the rafEffect path.
     * @param {number} dt Raw frame delta (ms).
     * @param {number} time Frame time (ms).
     */
    tick(dt, time) {
        if (!this._resolved) return;
        const d = dt * this._timeScale;
        this._runLane('pre', d, time);
        this._runLane('normal', d, time);
        this._runLane('post', d, time);
    }

    /**
     * Bind one lane's rafEffect. The closure captures only the lane string and the
     * delta/time accessors -- never the systems array or its length -- and routes
     * through the shared `_runLane`, so it interleaves correctly with other app
     * rafEffects while staying immune to a re-resolve swapping the arrays.
     * @param {'pre'|'normal'|'post'} lane
     * @returns {() => void} dispose
     */
    _bindLane(lane) {
        const getDelta = this._getDelta;
        const getTime = this._getTime;
        return rafEffect(() => {
            const dt = getDelta() * this._timeScale;
            const time = getTime();
            this._runLane(lane, dt, time);
        }, {lane});
    }
}
