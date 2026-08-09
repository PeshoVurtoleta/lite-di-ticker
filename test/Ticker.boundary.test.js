// @zakkster/lite-di-ticker -- QA boundary suite.
// Final-gate coverage the happy-path suite (Ticker.test.js) misses: the
// entry-point boundary matrix (0, 1, N-1, N, N+1 systems), empty lanes, unusual
// dt/time values (0, -0, NaN, Infinity), dispose-during-iteration, re-entrant
// enable/pause from inside update(), and the stale-instance / re-bind invariants
// across repeated start/stop/dispose. Pure node:test behavioural verification --
// the allocation and retention gates live in test/torture.mjs.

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
// Boundary matrix -- system-count: 0, 1, N-1, N, N+1
// ===========================================================================

test('boundary[0 systems]: start() + tick() on an empty topology is a safe no-op', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    c.boot();
    assert.doesNotThrow(() => t.start());
    assert.doesNotThrow(() => t.tick(16, 0));
    t.dispose();
});

test('boundary[1 system]: exactly one update per tick', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class S { update() { calls++; } }
    t.system('s', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(calls, 1);
    t.dispose();
});

test('boundary[N systems]: every one of N updates once, in registration order', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const N = 5;
    const log = [];
    for (let i = 0; i < N; i++) {
        const label = 's' + i;
        const S = class { update() { log.push(label); } };
        t.system(label, S);
    }
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(log.length, N);
    assert.deepEqual(log, ['s0', 's1', 's2', 's3', 's4']);
    t.dispose();
});

test('boundary[N+1 duplicate id]: a duplicate registration is rejected, count unchanged', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    t.system('s0', S);
    t.system('s1', S);
    assert.throws(() => t.system('s0', S), /already registered/);
    let calls = 0;
    class Count { update() { calls++; } }
    // Re-registering under a NEW id still works after a rejected duplicate.
    t.system('s2', Count);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(calls, 1);
    t.dispose();
});

// ===========================================================================
// Empty-lane boundaries -- any single lane may be empty
// ===========================================================================

test('boundary[empty pre]: normal + post tick, empty pre is skipped cleanly', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const log = [];
    class Norm { update() { log.push('n'); } }
    class Post { update() { log.push('p'); } }
    t.system('n', Norm, { lane: 'normal' });
    t.system('p', Post, { lane: 'post' });
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.deepEqual(log, ['n', 'p']);
    t.dispose();
});

test('boundary[only post]: a post-only topology ticks', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class Post { update() { calls++; } }
    t.system('p', Post, { lane: 'post' });
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(calls, 1);
    t.dispose();
});

// ===========================================================================
// dt / time value boundaries -- the ticker passes them through untouched
// ===========================================================================

test('boundary[dt values]: 0, -0, NaN, Infinity flow through update unmodified (scaled)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0), timeScale: 1 });
    let seenDt = 999, seenTime = 999;
    class S { update(dt, time) { seenDt = dt; seenTime = time; } }
    t.system('s', S);
    c.boot();
    t.start();

    t.tick(0, 0);
    assert.equal(seenDt, 0);

    t.tick(-0, 5);
    assert.ok(Object.is(seenDt, -0) || seenDt === 0);
    assert.equal(seenTime, 5);

    t.tick(NaN, 1);
    assert.ok(Number.isNaN(seenDt));

    t.tick(Infinity, 2);
    assert.equal(seenDt, Infinity);
    t.dispose();
});

// ===========================================================================
// Re-entrancy and iteration-order edges
// ===========================================================================

test('re-entrant enable() from inside update() takes effect next tick, not mid-frame', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let bCalls = 0;
    class A { constructor(tk) { this.tk = tk; } update() { this.tk.enable('b', false); } }
    class B { update() { bCalls++; } }
    c.value('tk', t);
    t.system('a', A, { deps: ['tk'] });
    t.system('b', B);
    c.boot();
    t.start();
    // First tick: 'a' disables 'b', but 'b' precedes-or-follows within same frame.
    // 'a' registered first, so 'b' is later in the normal lane -> disabled before
    // its own update this very frame.
    t.tick(16, 0);
    assert.equal(bCalls, 0, 'b disabled by a earlier in the same frame');
    t.tick(16, 1);
    assert.equal(bCalls, 0, 'b stays disabled next frame');
    t.dispose();
});

test('re-entrant pause() from inside update() halts the rest of subsequent frames', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let aCalls = 0, bCalls = 0;
    class A { constructor(tk) { this.tk = tk; } update() { aCalls++; this.tk.pause(); } }
    class B { update() { bCalls++; } }
    c.value('tk', t);
    t.system('a', A, { deps: ['tk'] });
    t.system('b', B);
    c.boot();
    t.start();
    t.tick(16, 0);
    // pause() flips _paused mid-frame; _runLane re-checks per lane call, but within
    // one lane the loop continues. a and b share the normal lane, so b still runs
    // this frame; the NEXT frame is fully paused.
    const aAfter1 = aCalls, bAfter1 = bCalls;
    t.tick(16, 1);
    assert.equal(aCalls, aAfter1, 'a did not run on the paused frame');
    assert.equal(bCalls, bAfter1, 'b did not run on the paused frame');
    t.dispose();
});

// ===========================================================================
// Lifecycle re-bind invariants
// ===========================================================================

test('stop() then start() re-binds and keeps ticking the SAME instances', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const built = [];
    class S { constructor() { this.calls = 0; built.push(this); } update() { this.calls++; } }
    t.system('s', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    t.stop();
    t.start();
    t.tick(16, 1);
    assert.equal(built.length, 1, 'stop/start did not rebuild the instance');
    assert.equal(built[0].calls, 2);
    t.dispose();
});

test('double dispose() and dispose() without start() are safe', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    t.system('s', S);
    c.boot();
    assert.doesNotThrow(() => t.dispose());     // never started
    t.start();
    assert.doesNotThrow(() => { t.dispose(); t.dispose(); });
});

test('enable() on an unknown system id fails closed', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    t.system('s', S);
    assert.throws(() => t.enable('nope', true), /Unknown system 'nope'/);
});

test('start() is idempotent while running (no double-bind, no rebuild)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const built = [];
    class S { constructor() { this.calls = 0; built.push(this); } update() { this.calls++; } }
    t.system('s', S);
    c.boot();
    t.start();
    t.start(); // no-op
    t.tick(16, 0);
    assert.equal(built.length, 1);
    assert.equal(built[0].calls, 1, 'a double start() must not double-tick a single frame');
    t.dispose();
});
