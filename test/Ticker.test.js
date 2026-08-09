// @zakkster/lite-di-ticker -- node:test suite.
// Behavioural coverage plus a node:test case per assertion A1..A5. The full
// allocation and retention gates live in test/torture.mjs.
//
// lite-raf's startFrames() calls requestAnimationFrame; node has no DOM, so a
// minimal shim is installed here. The shim returns a dummy id and NEVER schedules
// a callback -- lifecycle (start/stop/dispose) works, and every test drives
// tick(dt, time) by hand, headless and deterministic.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureAllocs, checkAllocs } from '@zakkster/lite-gc-profiler';
import { Container } from '@zakkster/lite-di-container';
import { Ticker, VERSION, OPTIONS } from '../Ticker.js';

if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
}

const src = (v) => () => v;

test('VERSION is a three-place-synced string', () => {
    assert.equal(typeof VERSION, 'string');
    assert.equal(VERSION, '1.0.0-alpha.1');
});

test('OPTIONS is frozen', () => {
    assert.ok(Object.isFrozen(OPTIONS));
    assert.deepEqual([...OPTIONS], ['timeScale', 'getDelta', 'getTime']);
});

test('constructor requires a container', () => {
    assert.throws(() => new Ticker(null), TypeError);
    assert.throws(() => new Ticker(undefined), TypeError);
});

test('constructor rejects unknown options with a did-you-mean hint', () => {
    const c = new Container();
    assert.throws(() => new Ticker(c, { timescale: 2 }),
        /Unknown option 'timescale'.*'timeScale'/);
});

test('constructor type guards: getDelta/getTime function, timeScale finite > 0', () => {
    const c = new Container();
    assert.throws(() => new Ticker(c, { getDelta: 7 }), TypeError);
    assert.throws(() => new Ticker(c, { getTime: 'x' }), TypeError);
    assert.throws(() => new Ticker(c, { timeScale: 0 }), TypeError);
    assert.throws(() => new Ticker(c, { timeScale: -1 }), TypeError);
    assert.throws(() => new Ticker(c, { timeScale: Infinity }), TypeError);
    assert.throws(() => new Ticker(c, { timeScale: NaN }), TypeError);
});

// -- A1: a normal-only topology (0 pre) resolves and ticks each system once --
test('A1: 3 normal systems, 0 pre -- start() + tick() updates each exactly once', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let a = 0, b = 0, d = 0;
    class A { update() { a++; } }
    class B { update() { b++; } }
    class D { update() { d++; } }
    t.system('a', A, { lane: 'normal' });
    t.system('b', B, { lane: 'normal' });
    t.system('d', D, { lane: 'normal' });
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(a, 1);
    assert.equal(b, 1);
    assert.equal(d, 1);
    t.dispose();
});

// -- A3: lane order is pre -> normal -> post ---------------------------------
test('A3: drain order is pre -> normal -> post regardless of registration order', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const log = [];
    class Pre { update() { log.push('pre'); } }
    class Norm { update() { log.push('normal'); } }
    class Post { update() { log.push('post'); } }
    t.system('post', Post, { lane: 'post' });
    t.system('normal', Norm, { lane: 'normal' });
    t.system('pre', Pre, { lane: 'pre' });
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.deepEqual(log, ['pre', 'normal', 'post']);
    t.dispose();
});

// -- A2: dispose -> container reboot -> torn-down 0 calls, fresh 3 -----------
test('A2: dispose + container reboot -- torn-down instances 0 calls, fresh 3 tick', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const built = [];
    class S {
        constructor() { this.calls = 0; built.push(this); }
        update() { this.calls++; }
    }
    t.system('a', S);
    t.system('b', S);
    t.system('d', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(built.length, 3);
    const [o0, o1, o2] = built;
    assert.deepEqual([o0.calls, o1.calls, o2.calls], [1, 1, 1]);

    t.dispose();
    c.reset();   // flush cached instances (the torn-down set), unlock
    c.boot();    // re-lock
    t.start();   // re-resolve fresh
    t.tick(16, 1);

    assert.equal(built.length, 6, 'a fresh 3 were built');
    assert.deepEqual([o0.calls, o1.calls, o2.calls], [1, 1, 1], 'torn-down instances never ticked again');
    const [, , , n0, n1, n2] = built;
    assert.deepEqual([n0.calls, n1.calls, n2.calls], [1, 1, 1], 'fresh instances ticked once');
    t.dispose();
});

test('tick() after dispose() is a no-op (never runs stale instances)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class S { update() { calls++; } }
    t.system('a', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(calls, 1);
    t.dispose();
    t.tick(16, 1);
    assert.equal(calls, 1);
});

test('tick() before start() (unresolved) is a no-op', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class S { update() { calls++; } }
    t.system('a', S);
    c.boot();
    assert.doesNotThrow(() => t.tick(16, 0));
    assert.equal(calls, 0);
});

test('DI-constructed systems receive injected deps', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    c.value('scale', 10);
    let seen = -1;
    class S { constructor(scale) { this.scale = scale; } update(dt) { seen = this.scale + dt; } }
    t.system('s', S, { deps: ['scale'] });
    c.boot();
    t.start();
    t.tick(2, 0);
    assert.equal(seen, 12);
    t.dispose();
});

test('a system is a singleton across many ticks', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let built = 0, calls = 0;
    class S { constructor() { built++; } update() { calls++; } }
    t.system('s', S);
    c.boot();
    t.start();
    for (let i = 0; i < 50; i++) t.tick(16, i);
    assert.equal(built, 1);
    assert.equal(calls, 50);
    t.dispose();
});

test('enable/disable gating (pre-resolve queue and post-resolve)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class S { update() { calls++; } }
    t.system('s', S);
    c.boot();
    t.enable('s', false); // queued
    t.start();
    t.tick(16, 0);
    assert.equal(calls, 0);
    t.enable('s', true);  // live
    t.tick(16, 1);
    assert.equal(calls, 1);
    t.dispose();
});

test('pause/resume gating', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let calls = 0;
    class S { update() { calls++; } }
    t.system('s', S);
    c.boot();
    t.start();
    t.pause();
    t.tick(16, 0);
    assert.equal(calls, 0);
    t.resume();
    t.tick(16, 1);
    assert.equal(calls, 1);
    t.dispose();
});

test('timeScale multiplies the delta before update', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(0), getTime: src(0), timeScale: 2 });
    let dt = -1;
    class S { update(d) { dt = d; } }
    t.system('s', S);
    c.boot();
    t.start();
    t.tick(8, 0);
    assert.equal(dt, 16);
    t.dispose();
});

test('system() after boot fails closed', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    t.system('a', S);
    c.boot();
    assert.throws(() => t.system('b', S), /after boot/);
});

test('invalid lane and duplicate id fail closed', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    assert.throws(() => t.system('x', S, { lane: 'render' }), /Invalid lane/);
    t.system('dup', S);
    assert.throws(() => t.system('dup', S), /already registered/);
});

test('running / resolved reflect lifecycle', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    t.system('a', S);
    c.boot();
    assert.equal(t.running, false);
    assert.equal(t.resolved, false);
    t.start();
    assert.equal(t.running, true);
    assert.equal(t.resolved, true);
    t.stop();
    assert.equal(t.running, false);
    assert.equal(t.resolved, false); // stop() drops the resolution (re-resolves on next start)
    t.dispose();
    assert.equal(t.resolved, false);
});

// -- A6: enable() toggles SURVIVE a stop()/start() on an unchanged container --
test('A6: enable(x,false) survives stop() + start(); x stays disabled, others tick', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let x = 0, y = 0;
    class X { update() { x++; } }
    class Y { update() { y++; } }
    t.system('x', X);
    t.system('y', Y);
    c.boot();
    t.start();
    t.enable('x', false);
    t.stop();
    t.start();
    t.tick(16, 0);
    assert.equal(x, 0, 'the disable toggle was silently lost across stop()/start()');
    assert.equal(y, 1, 'the other system still ticks');
    t.dispose();
});

// -- A7: A2 but via stop() -- a resolution never survives a container teardown -
test('A7: stop() + container reboot -- old instances 0 calls, fresh instances tick', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const built = [];
    class S { constructor() { this.calls = 0; built.push(this); } update() { this.calls++; } }
    t.system('a', S);
    t.system('b', S);
    c.boot();
    t.start();
    t.tick(16, 0);
    assert.equal(built.length, 2);
    const [o0, o1] = built;
    assert.deepEqual([o0.calls, o1.calls], [1, 1]);

    t.stop();       // NOT dispose -- the escalated MUST-FIX path
    c.reset();      // tear the instances down
    c.boot();
    t.start();      // must re-resolve fresh, not re-bind the torn-down set
    t.tick(16, 1);

    assert.equal(built.length, 4, 'a fresh pair was built');
    assert.deepEqual([o0.calls, o1.calls], [1, 1], 'torn-down instances were ticked after a stop()+reboot');
    const [, , n0, n1] = built;
    assert.deepEqual([n0.calls, n1.calls], [1, 1], 'fresh instances ticked once');
    t.dispose();
});

// -- A8: timeScale is a validated accessor (no fail-open post-construction) ---
test('A8: assigning a bad timeScale throws; a good one doubles dt', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(0), getTime: src(0) });
    assert.throws(() => { t.timeScale = 0; }, TypeError);
    assert.throws(() => { t.timeScale = NaN; }, TypeError);
    assert.throws(() => { t.timeScale = -1; }, TypeError);
    assert.throws(() => { t.timeScale = Infinity; }, TypeError);
    let dt = -1;
    class S { update(d) { dt = d; } }
    t.system('s', S);
    c.boot();
    t.start();
    t.timeScale = 2;
    assert.equal(t.timeScale, 2);
    t.tick(8, 0);
    assert.equal(dt, 16);
    t.dispose();
});

// -- A9: an inherited key as a lane fails closed with "Invalid lane" ----------
test('A9: system() with an inherited-key lane throws the Invalid lane error', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    class S { update() {} }
    assert.throws(() => t.system('x', S, { lane: '__proto__' }), /Invalid lane/);
    assert.throws(() => t.system('y', S, { lane: 'toString' }), /Invalid lane/);
    assert.throws(() => t.system('z', S, { lane: 'constructor' }), /Invalid lane/);
});

// -- A4 (lite): the sync tick path is 0 retained bytes/frame -----------------
test('A4: tick() is 0 retained bytes per frame (measureAllocs, maxBytesPerCall 0)', () => {
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    const lanes = ['pre', 'normal', 'post'];
    let hits = 0;
    for (let j = 0; j < 64; j++) {
        const S = class { update(dt, time) { hits += (dt + time) & 1; } };
        t.system('s' + j, S, { lane: lanes[j % 3] });
    }
    c.boot();
    t.start();
    for (let i = 0; i < 2000; i++) t.tick(16, i);
    let T = 0;
    const res = measureAllocs(() => { t.tick(16, T++); },
        { iterations: 5000, batches: 8, warmup: 5000 });
    const ca = checkAllocs(res, { maxBytesPerCall: 0 });
    assert.equal(ca.verdict, 'pass', `tick allocated ${res.bytesPerCall} B/frame`);
    assert.equal(res.bytesPerCall, 0);
    assert.ok(hits >= 0);
    t.dispose();
});
