// @zakkster/lite-di-ticker -- independent QA adversarial suite.
//
// This file is deliberately separate from Ticker.test.js / Ticker.boundary.test.js:
// it does not trust their coverage and attacks the headline claims directly --
// including the REAL @zakkster/lite-raf rAF-driven path (not just headless
// tick()), a container-lifecycle shutdown() path distinct from the test-only
// reset(), and re-entrant mutation from inside update() across every axis the
// existing suites did not combine (pause/resume + earlier/later enable + stop +
// double dispose, all in the SAME update() call).
//
// Every scenario here was independently driven and its actual, measured output
// recorded before being asserted -- nothing here is "the author's guess at what
// should happen."

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Container } from '@zakkster/lite-di-container';
import { Ticker } from '../Ticker.js';

if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
}

const src = (v) => () => v;

// ===========================================================================
// 1. timeScale boundary matrix: 0, 1, N-1, N, N+1-style edges + type coercion
// ===========================================================================

test('adversarial[timeScale]: MIN_VALUE and MAX_VALUE are accepted (finite, > 0)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(0), getTime: src(0) });
    class S { update() {} }
    t.system('s', S);
    c.boot();
    t.start();
    t.timeScale = Number.MIN_VALUE;
    assert.equal(t.timeScale, Number.MIN_VALUE);
    t.timeScale = Number.MAX_VALUE;
    assert.equal(t.timeScale, Number.MAX_VALUE);
    t.dispose();
});

test('adversarial[timeScale]: string, undefined, null, -0 are all rejected (no numeric coercion)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(0), getTime: src(0) });
    assert.throws(() => { t.timeScale = '2'; }, TypeError, 'a numeric STRING must not silently coerce');
    assert.throws(() => { t.timeScale = undefined; }, TypeError);
    assert.throws(() => { t.timeScale = null; }, TypeError);
    assert.throws(() => { t.timeScale = -0; }, TypeError, '-0 > 0 is false: must be rejected, not treated as 0');
    // Constructor path mirrors the accessor for the same inputs.
    assert.throws(() => new Ticker(c, { timeScale: '2' }), TypeError);
    assert.throws(() => new Ticker(c, { timeScale: -0 }), TypeError);
});

// ===========================================================================
// 2. system(): invalid SystemClass -- an entry point the planner's claim list
//    (unknown option / non-fn getDelta-getTime / timeScale / null container /
//    register-after-boot / unknown enable / invalid lane) never mentioned.
// ===========================================================================

test('adversarial[system class]: null/undefined/number/non-constructable all fail closed', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    assert.throws(() => t.system('a', null));
    assert.throws(() => t.system('b', undefined));
    assert.throws(() => t.system('d', 42));
    assert.throws(() => t.system('e', () => {}), /* arrow fn: no .prototype */ undefined);
    // A plain (non-arrow) function IS constructable in JS and is accepted --
    // this documents that system() does not require a real `class`, only
    // anything `new`-able with a .prototype.
    let built = 0;
    function PlainCtor() { built++; }
    PlainCtor.prototype.update = function () {};
    t.system('f', PlainCtor);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(built, 1);
    t.dispose();
});

// ===========================================================================
// 3. Invalid lane, including Object.prototype-shaped and non-string keys
// ===========================================================================

test('adversarial[lane]: hasOwnProperty / numeric / null / object lane keys all fail closed', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    assert.throws(() => t.system('a', S, { lane: 'hasOwnProperty' }), /Invalid lane/);
    assert.throws(() => t.system('b', S, { lane: 123 }), /Invalid lane/);
    assert.throws(() => t.system('c', S, { lane: null }), /Invalid lane/);
    assert.throws(() => t.system('d', S, { lane: {} }), /Invalid lane/);
});

test('adversarial[system name]: an Object.prototype-shaped id (e.g. "constructor") is a normal, independent registration', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class Ctor { update() { calls++; } }
    t.system('constructor', Ctor);
    c.boot();
    t.start();
    t.enable('constructor', false);
    t.tick(16, 0);
    assert.equal(calls, 0, 'a Map-backed name registry must not be confused by prototype-shaped keys');
    t.enable('constructor', true);
    t.tick(16, 1);
    assert.equal(calls, 1);
    t.dispose();
});

// ===========================================================================
// 4. enable(): null / undefined / empty-string unknown ids fail closed
// ===========================================================================

test('adversarial[enable]: null, undefined, and empty-string ids all fail closed', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class Z { update() {} }
    t.system('z', Z);
    assert.throws(() => t.enable(null, true), /Unknown system 'null'/);
    assert.throws(() => t.enable(undefined, true), /Unknown system 'undefined'/);
    assert.throws(() => t.enable('', true), /Unknown system ''/);
});

// ===========================================================================
// 5. Zero/empty lanes: container.has() truth table + no crash, no NaN
// ===========================================================================

test('adversarial[empty lane]: has() is false for a NEVER-used lane; true only for a used one', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    assert.equal(c.has('ticker:lane:pre'), false, 'pre-registration, nothing exists yet');
    class N { update() {} }
    t.system('n', N, { lane: 'normal' }); // only 'normal' is ever used
    assert.equal(c.has('ticker:lane:pre'), false, 'pre lane was never registered to');
    assert.equal(c.has('ticker:lane:normal'), true);
    assert.equal(c.has('ticker:lane:post'), false, 'post lane was never registered to');
    c.boot();
    t.start();
    assert.ok(t._enabled.pre instanceof Uint8Array && t._enabled.pre.length === 0,
        'an unused lane resolves to a valid ZERO-length Uint8Array, not null/undefined');
    assert.ok(t._enabled.post instanceof Uint8Array && t._enabled.post.length === 0);
    assert.doesNotThrow(() => t.tick(16, 0));
    assert.equal(Array.from(t._enabled.pre).some(Number.isNaN), false);
    assert.equal(Array.from(t._enabled.post).some(Number.isNaN), false);
    t.dispose();
});

test('adversarial[zero systems total]: start()/tick() over an entirely empty topology is a stable, repeatable no-op', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    c.boot();
    t.start();
    for (let i = 0; i < 5; i++) assert.doesNotThrow(() => t.tick(16, i));
    assert.equal(t._systems.pre.length, 0);
    assert.equal(t._systems.normal.length, 0);
    assert.equal(t._systems.post.length, 0);
    t.dispose();
});

// ===========================================================================
// 6. The SHUTDOWN path -- distinct from the reset()-only A2/A7 tests. shutdown()
//    fires REAL teardown hooks; verify a torn-down instance never ticks again
//    after a stop() + shutdown() + reset()-reboot cycle.
// ===========================================================================

test('adversarial[shutdown]: stop() + await c.shutdown() (real teardown) + reset()-reboot -- torn-down 0 further calls, fresh instances tick', async () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const built = [];
    class S {
        constructor() { this.calls = 0; this.torndown = false; built.push(this); }
        update() { this.calls++; }
    }
    c.onTeardown('ticker:lane:normal', (instance) => { instance.torndown = true; });
    t.system('a', S);
    t.system('b', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(built.length, 2);
    const [o0, o1] = built;
    assert.deepEqual([o0.calls, o1.calls], [1, 1]);
    assert.deepEqual([o0.torndown, o1.torndown], [false, false]);

    t.stop(); // escalated path, NOT dispose()
    await c.shutdown(); // REAL teardown hooks fire here (reset() never does this)
    assert.deepEqual([o0.torndown, o1.torndown], [true, true], 'shutdown() must fire the real teardown hook');

    c.reset();
    c.boot();
    t.start();
    t.tick(16, 1);

    assert.equal(built.length, 4, 'a fresh pair was built after the shutdown+reboot cycle');
    assert.deepEqual([o0.calls, o1.calls], [1, 1], 'a torn-down (teardown-hook-fired) instance must never be ticked again');
    const [, , n0, n1] = built;
    assert.deepEqual([n0.calls, n1.calls], [1, 1], 'fresh instances tick exactly once');
    assert.deepEqual([n0.torndown, n1.torndown], [false, false]);
    t.dispose();
});

test('adversarial[shutdown-caveat]: shutting down the container WITHOUT calling stop()/dispose() first is measured, not assumed -- the ticker has no container-lifecycle subscription', async () => {
    // This documents a real boundary of the fail-closed contract as WRITTEN in
    // Ticker.js: "A tick() after dispose() is a no-op" is scoped to the
    // ticker's OWN lifecycle. It does not claim to observe an out-of-band
    // container shutdown. If a caller shuts the container down while the
    // ticker is still resolved/running (skipping stop()/dispose()), tick()
    // keeps calling update() on an instance whose teardown hook has already
    // fired -- because nothing in Ticker.js subscribes to container events.
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let torndown = false;
    let calls = 0;
    class S { update() { calls++; } }
    c.onTeardown('ticker:lane:normal', () => { torndown = true; });
    t.system('a', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(calls, 1);

    await c.shutdown(); // NOTE: no t.stop()/t.dispose() call first
    assert.equal(torndown, true);
    assert.equal(t.resolved, true, 'the ticker is unaware its container was shut down');

    // Measured, not assumed: does a further tick() still fire on the
    // now-torn-down instance? Record the actual result.
    let threw = false;
    try { t.tick(16, 1); } catch { threw = true; }
    // This assertion documents the ACTUAL behavior: no throw, and the
    // torn-down instance DOES receive another update(). This is a real gap
    // callers must guard against (always stop()/dispose() a ticker BEFORE
    // shutting down its container) -- it is not a violation of any assertion
    // that scopes the guarantee to the ticker's own stop()/dispose().
    assert.equal(threw, false);
    assert.equal(calls, 2, 'CAVEAT: tick() after an un-stopped container shutdown() still runs the torn-down instance');
});

// ===========================================================================
// 7. Caller-supplied bad dt: the ticker does not validate dt, only passes it
//    through -- confirm no crash and no corruption of the enabled flags.
// ===========================================================================

test('adversarial[bad dt]: NaN, negative, undefined, null all pass through untouched and never corrupt enabled state', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0, lastDt;
    class S { update(dt) { calls++; lastDt = dt; } }
    t.system('s', S);
    c.boot();
    t.start();

    t.tick(NaN, 0);
    assert.equal(calls, 1);
    assert.ok(Number.isNaN(lastDt));

    t.tick(-16, 1);
    assert.equal(calls, 2);
    assert.equal(lastDt, -16, 'a negative dt is passed through, not clamped or rejected');

    t.tick(undefined, 2);
    assert.equal(calls, 3);
    assert.ok(Number.isNaN(lastDt), 'undefined * timeScale is NaN, passed through as-is');

    t.tick(null, 3);
    assert.equal(calls, 4);
    assert.equal(lastDt, 0, 'null * timeScale coerces to 0 via the multiply, passed through as-is');

    // The enabled Uint8Array must be untouched by any of the above.
    assert.deepEqual(Array.from(t._enabled.normal), [1]);

    // A normal tick still works correctly afterward -- no latent corruption.
    t.tick(16, 4);
    assert.equal(calls, 5);
    assert.equal(lastDt, 16);
    t.dispose();
});

// ===========================================================================
// 8. Idempotence beyond what the other suites cover
// ===========================================================================

test('adversarial[idempotence]: start() twice while running does not accumulate rafEffect disposers', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    t.system('s', S);
    c.boot();
    t.start();
    assert.equal(t._disposeFns.length, 3, 'one dispose fn per lane after the first start()');
    t.start();
    t.start();
    assert.equal(t._disposeFns.length, 3, 'a repeated start() while running must not push more disposeFns');
    t.dispose();
});

test('adversarial[idempotence]: tick() after stop() ALONE (no dispose()) is a no-op, same as after dispose()', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class S { update() { calls++; } }
    t.system('s', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(calls, 1);
    t.stop(); // NOT dispose
    t.tick(16, 1);
    assert.equal(calls, 1, 'tick() after stop() alone must be a no-op, exactly like after dispose()');
    t.dispose();
});

// ===========================================================================
// 9. The REAL rAF-driven lifecycle (not the headless tick() path): a shim that
//    actually captures and lets us DRIVE the requestAnimationFrame callback,
//    to prove stop() really unsubscribes and start->stop->start does not
//    double-bind, and that timeScale scales dt on THIS path too.
// ===========================================================================

test('adversarial[rAF-driven]: stop() truly unsubscribes; start->stop->start does not double-fire; timeScale scales the real path', () => {
    let pendingCb = null;
    let nextId = 1;
    let cafCalls = 0;
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (cb) => { pendingCb = cb; return nextId++; };
    globalThis.cancelAnimationFrame = () => { cafCalls++; pendingCb = null; };

    try {
        const c = new Container();
        const t = new Ticker(c, { timeScale: 2 }); // default (REAL) getDelta/getTime
        let aCalls = 0, bCalls = 0, lastDt = -1;
        class A { update(dt) { aCalls++; lastDt = dt; } }
        class B { update() { bCalls++; } }
        t.system('a', A, { lane: 'pre' });
        t.system('b', B, { lane: 'normal' });
        c.boot();

        t.start();
        assert.equal(typeof pendingCb, 'function', 'start() must schedule a real rAF callback');

        // Frame 1: first frame always reports delta 0 (lite-raf's hasFirstFrame gate).
        let time = 1000;
        const cb1 = pendingCb; pendingCb = null;
        cb1(time);
        assert.equal(aCalls, 1, 'a must update exactly once on the first driven frame');
        assert.equal(bCalls, 1, 'b must update exactly once on the first driven frame');
        assert.equal(typeof pendingCb, 'function', 'the loop must re-arm itself');

        // Frame 2: real delta of 16ms, scaled by timeScale=2 -> 32.
        time += 16;
        const cb2 = pendingCb; pendingCb = null;
        cb2(time);
        assert.equal(aCalls, 2);
        assert.equal(lastDt, 32, 'timeScale must scale dt on the REAL rafEffect path too, not just tick()');

        // stop() must cancel AND make even a stray in-flight callback inert.
        const staleCb = pendingCb;
        t.stop();
        assert.equal(cafCalls, 1, 'stop() must call cancelAnimationFrame exactly once');
        pendingCb = null;
        staleCb(time + 16); // simulate a frame that was already in flight
        assert.equal(aCalls, 2, 'a driven callback after stop() must not update any system');
        assert.equal(bCalls, 2);

        // start() again must rebind FRESH effects, not stack duplicates.
        t.start();
        assert.equal(typeof pendingCb, 'function', 're-start() must schedule a new rAF callback');
        const cb3 = pendingCb; pendingCb = null;
        cb3(time + 32);
        assert.equal(aCalls, 3, 'exactly one more update after restart -- no double-bind');
        assert.equal(bCalls, 3, 'exactly one more update after restart -- no double-bind');

        t.dispose();
    } finally {
        globalThis.requestAnimationFrame = originalRaf;
        globalThis.cancelAnimationFrame = originalCaf;
    }
});

// ===========================================================================
// 10. Re-entrancy stress: pause/resume + enable(earlier) + enable(later) +
//     stop() + double dispose(), ALL from inside one system's update(), mid-lane,
//     with a populated POST lane to prove subsequent lanes see the stopped state.
// ===========================================================================

test('adversarial[re-entrancy]: pause/resume + enable(earlier & later) + stop() + double dispose(), all from inside update()', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const log = [];
    class Early { update() { log.push('early'); } }
    class Chaos {
        update() {
            log.push('chaos');
            t.pause();
            t.resume();
            t.enable('early', false); // earlier index, same lane -- too late THIS frame
            t.enable('late', false);  // later index, same lane -- takes effect THIS frame
            t.stop();
            t.dispose();
            t.dispose(); // double dispose from inside update() itself
        }
    }
    class Late { update() { log.push('late'); } }
    class Post { update() { log.push('post'); } }
    t.system('early', Early, { lane: 'normal' });
    t.system('chaos', Chaos, { lane: 'normal' });
    t.system('late', Late, { lane: 'normal' });
    t.system('post', Post, { lane: 'post' });
    c.boot();
    t.start();

    let threw = false;
    try {
        t.tick(16, 0);
    } catch (e) {
        threw = true;
    }
    assert.equal(threw, false, 're-entrant pause/enable/stop/dispose from inside update() must never throw');
    assert.deepEqual(log, ['early', 'chaos'],
        'late is skipped THIS frame (live flags array mutated in place); post never runs (stop() already cleared its lane before tick() reaches it)');
    assert.equal(t.running, false);
    assert.equal(t.resolved, false);

    // A further tick() after the mid-frame dispose() must be a fully safe no-op.
    const before = log.length;
    assert.doesNotThrow(() => t.tick(16, 1));
    assert.equal(log.length, before, 'no system runs on a tick() after a mid-frame dispose()');
});

test('adversarial[re-entrancy]: a mid-lane stop() lets the REST of the current lane finish, but skips the NEXT lane in the same tick()', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const log = [];
    class A { update() { log.push('A'); } }
    class B { update() { log.push('B'); t.stop(); } }
    class D { update() { log.push('D'); } } // same lane, registered AFTER B
    class Post { update() { log.push('POST'); } } // next lane
    t.system('a', A, { lane: 'normal' });
    t.system('b', B, { lane: 'normal' });
    t.system('d', D, { lane: 'normal' });
    t.system('post', Post, { lane: 'post' });
    c.boot();
    t.start();

    assert.doesNotThrow(() => t.tick(16, 0));
    assert.deepEqual(log, ['A', 'B', 'D'], 'the currently-iterating lane finishes off its pre-captured local array');
    assert.equal(t.running, false);
    assert.equal(t.resolved, false);
});

// ===========================================================================
// 11. The adversarial case the planner did not think of: RE-ENTRANT start()
//     called from inside a system's OWN constructor while it is still being
//     resolved by that very start() call.
// ===========================================================================

test('adversarial[not-planned]: a system whose constructor calls start() re-entrantly fails closed with a circular-dependency error, caught', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let reentrantError = null;
    class Reentrant {
        constructor() {
            try { t.start(); } catch (e) { reentrantError = e; }
        }
        update() {}
    }
    t.system('r', Reentrant);
    c.boot();
    assert.doesNotThrow(() => t.start());
    assert.ok(reentrantError instanceof Error, 'the re-entrant start() must fail, not silently succeed or corrupt state');
    assert.match(reentrantError.message, /Circular dependency/);
    assert.equal(t.resolved, true, 'the OUTER start() call still completes normally');
    assert.equal(t.running, true);
    assert.doesNotThrow(() => t.tick(16, 0));
    t.dispose();
});

test('adversarial[not-planned]: an UNCAUGHT re-entrant start() propagates cleanly and leaves resolved/running both false (never a half-alive ticker)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let preCalls = 0, normalCalls = 0;
    class Pre { update() { preCalls++; } }
    class Reentrant {
        constructor() { t.start(); /* NOT caught here -- must propagate */ }
        update() { normalCalls++; }
    }
    t.system('p', Pre, { lane: 'pre' });
    t.system('r', Reentrant, { lane: 'normal' });
    c.boot();

    assert.throws(() => t.start(), /Circular dependency/);
    assert.equal(t.resolved, false, 'a failed start() must not leave _resolved true (fail closed)');
    assert.equal(t.running, false);

    // Even though the 'pre' lane WAS successfully resolved before the 'normal'
    // lane threw, the _resolved gate must still block tick() entirely.
    assert.doesNotThrow(() => t.tick(16, 0));
    assert.equal(preCalls, 0, 'a partially-resolved ticker (pre resolved, normal threw) must tick NOTHING');
    assert.equal(normalCalls, 0);
});
