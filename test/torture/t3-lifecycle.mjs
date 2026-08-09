/**
 * T3 -- lifecycle and fail-closed sequencing.
 *
 * The register -> boot -> start -> tick -> stop -> dispose contract, the boot-lock
 * on post-boot registration, and the two D2 invariants that DIT.js got wrong:
 *
 *   A2  dispose() -> container reboot (reset + boot) -> start() + tick(): the
 *       torn-down instances receive 0 further updates and a FRESH set of 3 ticks
 *       once. Without dispose() clearing `_resolved`, a re-start() would re-bind
 *       over the flushed instances and tick STALE, torn-down objects.
 *
 *   tick() after dispose() is a no-op -- never runs stale instances (fail closed).
 *
 * Every block installs the headless rAF shim and drives tick(dt, time) by hand.
 */

import { Container } from '@zakkster/lite-di-container';
import { Ticker } from '../../Ticker.js';
import { check, installRafShim } from './harness.mjs';

const src = (v) => () => v;

export async function run() {
    installRafShim();

    // -- register -> boot -> start -> tick -> stop -> dispose ------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        let calls = 0;
        class S { update() { calls++; } }
        t.system('a', S);
        c.boot();
        t.start();
        check(t.running === true, () => 'T3.cycle: start() did not set running');
        check(t.resolved === true, () => 'T3.cycle: start() did not set resolved');
        t.tick(16, 0);
        check(calls === 1, () => `T3.cycle: first tick fired ${calls}, expected 1`);
        t.stop();
        check(t.running === false, () => 'T3.cycle: stop() did not clear running');
        // stop() DROPS the resolution (fail closed) -- the next start() re-resolves.
        check(t.resolved === false, () => 'T3.cycle: stop() did not clear resolved');
        t.start();
        t.tick(16, 1);
        check(calls === 2, () => `T3.cycle: tick after re-start fired ${calls}, expected 2`);
        t.dispose();
        check(t.resolved === false, () => 'T3.cycle: dispose() did not clear resolved');
    }

    // -- A6: enable() toggles survive a stop()/start() on an unchanged container
    {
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
        check(x === 0, () => `T3.A6: disable toggle lost across stop()/start(), x=${x}`);
        check(y === 1, () => `T3.A6: other system did not tick, y=${y}`);
        t.dispose();
    }

    // -- A7: A2 via stop() -- a resolution never survives a container teardown --
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        const built = [];
        class S { constructor() { this.calls = 0; built.push(this); } update() { this.calls++; } }
        t.system('a', S);
        t.system('b', S);
        c.boot();
        t.start();
        t.tick(16, 0);
        const old0 = built[0], old1 = built[1];
        check(old0.calls === 1 && old1.calls === 1, () => 'T3.A7: first pass did not tick each once');

        t.stop();   // NOT dispose -- the escalated MUST-FIX path
        c.reset();  // tear the instances down
        c.boot();
        t.start();  // must re-resolve fresh
        t.tick(16, 1);

        check(built.length === 4, () => `T3.A7: reboot did not build a fresh 2, total=${built.length}`);
        check(old0.calls === 1 && old1.calls === 1,
            () => `T3.A7: a torn-down instance was ticked: ${old0.calls},${old1.calls}`);
        check(built[2].calls === 1 && built[3].calls === 1,
            () => `T3.A7: fresh instances not ticked once: ${built[2].calls},${built[3].calls}`);
        t.dispose();
    }

    // -- system() after boot is a fail-closed error ---------------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        class S { update() {} }
        t.system('a', S);
        c.boot();
        let threw = false;
        try { t.system('b', S); } catch { threw = true; }
        check(threw, () => 'T3.lock: system() after boot did not fail closed');
    }

    // -- invalid lane and duplicate id fail closed ----------------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        class S { update() {} }
        let bad = false;
        try { t.system('x', S, { lane: 'render' }); } catch { bad = true; }
        check(bad, () => 'T3.lane: an invalid lane was accepted');
        t.system('dup', S);
        let dupThrew = false;
        try { t.system('dup', S); } catch { dupThrew = true; }
        check(dupThrew, () => 'T3.dup: a duplicate system id was accepted');
    }

    // -- A2: dispose -> container reboot -> torn-down 0, fresh 3 ---------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });

        // A shared registry so we can tell OLD instances from FRESH ones.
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

        check(built.length === 3, () => `T2.reboot: expected 3 built, got ${built.length}`);
        const old0 = built[0], old1 = built[1], old2 = built[2];
        check(old0.calls === 1 && old1.calls === 1 && old2.calls === 1,
            () => `T2.reboot: first pass did not tick each once`);

        // Tear the ticker down (releases _systems, clears _resolved), then reboot
        // the container: reset() flushes cached instances (the D2 hazard -- these
        // are now torn down), boot() re-locks. getAll on the next start() rebuilds.
        t.dispose();
        c.reset();
        c.boot();
        t.start();
        t.tick(16, 1);

        check(built.length === 6, () => `T2.reboot: reboot did not build a fresh 3, total=${built.length}`);
        // The torn-down instances must NEVER be ticked again.
        check(old0.calls === 1 && old1.calls === 1 && old2.calls === 1,
            () => `T2.reboot: a torn-down instance was ticked: ${old0.calls},${old1.calls},${old2.calls}`);
        // The fresh instances tick exactly once.
        const n0 = built[3], n1 = built[4], n2 = built[5];
        check(n0.calls === 1 && n1.calls === 1 && n2.calls === 1,
            () => `T2.reboot: fresh instances not ticked once: ${n0.calls},${n1.calls},${n2.calls}`);
        t.dispose();
    }

    // -- tick() after dispose() is a no-op (never runs stale) ------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        let calls = 0;
        class S { update() { calls++; } }
        t.system('a', S);
        c.boot();
        t.start();
        t.tick(16, 0);
        check(calls === 1, () => `T3.dispose-noop: pre-dispose tick fired ${calls}`);
        t.dispose();
        t.tick(16, 1); // must not run
        check(calls === 1, () => `T3.dispose-noop: tick after dispose ran a stale system (${calls})`);
    }

    // -- double stop() / double dispose() are safe ----------------------------
    {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        class S { update() {} }
        t.system('a', S);
        c.boot();
        t.start();
        t.stop();
        let ok = true;
        try { t.stop(); t.dispose(); t.dispose(); } catch { ok = false; }
        check(ok, () => 'T3.idempotent: a repeated stop()/dispose() threw');
    }
}
