/**
 * T0 -- ticker laws.
 *
 * Properties that must hold for ANY topology: DI-constructed systems, per-lane
 * multi singletons, update in registration order within a lane and pre -> normal
 * -> post across lanes (A3), enabled gating, pause gating, timeScale application,
 * the D1 fix (a normal-only topology with an EMPTY pre still resolves and ticks,
 * A1), and config fail-closed with a did-you-mean hint (D4).
 *
 * Every block installs the headless rAF shim and drives tick(dt, time) by hand;
 * each ticker is disposed so its lite-raf/lite-signal effects are released.
 */

import { Container } from '@zakkster/lite-di-container';
import { Ticker, VERSION, OPTIONS } from '../../Ticker.js';
import { makePrng, SEED, check, installRafShim } from './harness.mjs';

const src = (v) => () => v;

export async function run() {
    installRafShim();
    const prng = makePrng(SEED);

    // -- Law 0: VERSION + OPTIONS are the three-place-synced, frozen surface ----
    {
        check(VERSION === '1.0.0-alpha.1', () => 'T0.version: VERSION is ' + VERSION);
        check(Object.isFrozen(OPTIONS), () => 'T0.options: OPTIONS is not frozen');
    }

    // -- Law 1 / A3: lane order is pre -> normal -> post -----------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        const log = [];
        class Pre { update() { log.push('pre'); } }
        class Norm { update() { log.push('normal'); } }
        class Post { update() { log.push('post'); } }
        // Register out of drain order to prove the lane order is by lane, not registration.
        t.system('post', Post, { lane: 'post' });
        t.system('normal', Norm, { lane: 'normal' });
        t.system('pre', Pre, { lane: 'pre' });
        c.boot();
        t.start();
        t.tick(16, 0);
        check(log.length === 3, () => `T0.order: expected 3 updates, got ${log.length}`);
        check(log[0] === 'pre' && log[1] === 'normal' && log[2] === 'post',
            () => `T0.order: lane order wrong: ${log.join(',')}`);
        t.dispose();
    }

    // -- Law 2: within a lane, updates run in registration order --------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        const log = [];
        class A { update() { log.push('A'); } }
        class B { update() { log.push('B'); } }
        class D { update() { log.push('D'); } }
        t.system('a', A);
        t.system('b', B);
        t.system('d', D);
        c.boot();
        t.start();
        t.tick(16, 0);
        check(log[0] === 'A' && log[1] === 'B' && log[2] === 'D',
            () => `T0.reg-order: ${log.join(',')}`);
        t.dispose();
    }

    // -- Law 3 / A1: a normal-only topology (0 pre) resolves and ticks --------
    // The staged DIT.js gated the WHOLE resolve on pre being non-empty, so a
    // normal-only ticker silently never ticked. Each system must update exactly 1x.
    {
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
        check(a === 1 && b === 1 && d === 1,
            () => `T0.A1: normal-only topology did not tick each once: a=${a} b=${b} d=${d}`);
        t.dispose();
    }

    // -- Law 4: DI-constructed systems receive their injected deps ------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        c.value('scale', 10);
        let seen = -1;
        class S { constructor(scale) { this.scale = scale; } update(dt) { seen = this.scale + dt; } }
        t.system('s', S, { deps: ['scale'] });
        c.boot();
        t.start();
        t.tick(2, 0);
        check(seen === 12, () => `T0.deps: injected dep not applied, got ${seen}`);
        t.dispose();
    }

    // -- Law 5: a single instance across many ticks (multi singleton) ---------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        let built = 0, calls = 0;
        class S { constructor() { built++; } update() { calls++; } }
        t.system('s', S);
        c.boot();
        t.start();
        for (let i = 0; i < 100; i++) t.tick(16, i);
        check(built === 1, () => `T0.singleton: system built ${built} times, expected 1`);
        check(calls === 100, () => `T0.singleton: system updated ${calls} times, expected 100`);
        t.dispose();
    }

    // -- Law 6: enabled gating -- disabled systems never update ---------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        let calls = 0;
        class S { update() { calls++; } }
        t.system('s', S);
        c.boot();
        t.enable('s', false); // queued before resolve
        t.start();
        t.tick(16, 0); t.tick(16, 1);
        check(calls === 0, () => `T0.enabled: a disabled system updated ${calls} times`);
        t.enable('s', true); // applied after resolve
        t.tick(16, 2);
        check(calls === 1, () => `T0.enabled: re-enabled system updated ${calls} times, expected 1`);
        t.dispose();
    }

    // -- Law 7: pause gating -- no updates while paused ------------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        let calls = 0;
        class S { update() { calls++; } }
        t.system('s', S);
        c.boot();
        t.start();
        t.pause();
        t.tick(16, 0); t.tick(16, 1);
        check(calls === 0, () => `T0.pause: a paused ticker updated ${calls} times`);
        t.resume();
        t.tick(16, 2);
        check(calls === 1, () => `T0.pause: resumed ticker updated ${calls} times, expected 1`);
        t.dispose();
    }

    // -- Law 8: timeScale multiplies the delta before update ------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(0), getTime: src(0), timeScale: 2 });
        let dt = -1;
        class S { update(d) { dt = d; } }
        t.system('s', S);
        c.boot();
        t.start();
        t.tick(8, 0);
        check(dt === 16, () => `T0.scale: timeScale 2 x 8 should be 16, got ${dt}`);
        t.dispose();
    }

    // -- Law 9: config is fail-closed with a did-you-mean hint (D4) ------------
    {
        const c = new Container();
        let msg = '';
        try { new Ticker(c, { timescale: 2 }); } catch (e) { msg = e.message; }
        check(/Unknown option 'timescale'/.test(msg) && /'timeScale'/.test(msg),
            () => `T0.config: did-you-mean missing, got: ${msg}`);

        let ok = true;
        try { new Ticker(c, { timeScale: 1, getDelta: src(0), getTime: src(0) }); } catch { ok = false; }
        check(ok, () => 'T0.config: valid options were rejected');

        let te1 = false;
        try { new Ticker(c, { getDelta: 7 }); } catch (e) { te1 = e instanceof TypeError; }
        check(te1, () => 'T0.config: a non-function getDelta was not rejected');

        let te2 = false;
        try { new Ticker(c, { timeScale: 0 }); } catch (e) { te2 = e instanceof TypeError; }
        check(te2, () => 'T0.config: a non-positive timeScale was not rejected');

        let te3 = false;
        try { new Ticker(c, { timeScale: Infinity }); } catch (e) { te3 = e instanceof TypeError; }
        check(te3, () => 'T0.config: a non-finite timeScale was not rejected');

        let te4 = false;
        try { new Ticker(null); } catch (e) { te4 = e instanceof TypeError; }
        check(te4, () => 'T0.config: a null container was not rejected');
    }

    // -- A seeded random corpus: N systems all update every tick --------------
    for (let g = 0; g < 40; g++) {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        const lanes = ['pre', 'normal', 'post'];
        const nSys = 1 + (prng() % 8);
        let calls = 0;
        for (let j = 0; j < nSys; j++) {
            const S = class { update() { calls++; } };
            t.system('s' + j, S, { lane: lanes[prng() % 3] });
        }
        c.boot();
        t.start();
        const ticks = 5;
        for (let k = 0; k < ticks; k++) t.tick(16, k);
        check(calls === nSys * ticks,
            () => `T0.corpus: graph ${g} updated ${calls} != ${nSys * ticks} (seed=${SEED})`);
        t.dispose();
    }
}
