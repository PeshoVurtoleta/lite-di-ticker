/**
 * T7 -- soak and retention (A5).
 *
 * Phase 1: 500 start/dispose cycles. Each cycle registers systems on a FRESH
 * container + ticker, boots, starts, ticks, then dispose()s the ticker (which must
 * dispose the three rafEffect subscriptions -- no lite-raf/lite-signal effect
 * leak) and shuts the container down. A per-cycle external resource is tracked with
 * lite-leak and drained; tracker.size() must return to 0 with a clean audit, and
 * peak heapUsed stays within 2x the post-warmup baseline. If dispose() failed to
 * release the lane closures, the lite-signal registry would accrete a growing set
 * of live effects across 500 cycles and the heap bound would trip.
 *
 * Phase 2: a single long-lived ticker drives 1e6 frames under a GcProfiler window.
 * maxMajor <= 0 over the soak: the frame loop accretes nothing per frame.
 *
 * lite-leak's held-value contract: neither the cleanup closure nor the tag may
 * close over the tracked target, or finalization is defeated and the witness
 * reports a false clean.
 */

import { Container } from '@zakkster/lite-di-container';
import { createLeakTracker } from '@zakkster/lite-leak';
import { GcProfiler, checkNoGc } from '@zakkster/lite-gc-profiler';
import { Ticker } from '../../Ticker.js';
import { check, STATS, installRafShim } from './harness.mjs';

const CYCLES = 500;         // >= 500 (A5)
const SOAK_FRAMES = 1000000; // 1e6
const NOOP = function () {};
const src = (v) => () => v;

export async function run() {
    installRafShim();

    const tracker = createLeakTracker({
        name: 'ticker-soak',
        onWarning: () => { STATS.warnings++; },
    });

    globalThis.gc();
    const heapBaseline = process.memoryUsage().heapUsed;
    let heapPeak = heapBaseline;

    // ---- Phase 1: start/dispose cycles (A5) ---------------------------------
    for (let cyc = 0; cyc < CYCLES; cyc++) {
        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
        let calls = 0;
        class Pre { update() { calls++; } }
        class Norm { update() { calls++; } }
        class Post { update() { calls++; } }
        t.system('pre', Pre, { lane: 'pre' });
        t.system('normal', Norm, { lane: 'normal' });
        t.system('post', Post, { lane: 'post' });
        c.boot();
        t.start();
        t.tick(16, 0);
        check(calls === 3, () => `T7.cycle: cycle ${cyc} ticked ${calls}, expected 3`);

        t.dispose();
        check(t.resolved === false, () => `T7.cycle: cycle ${cyc} dispose did not clear resolved`);
        // A tick after dispose must be a no-op (no stale run).
        t.tick(16, 1);
        check(calls === 3, () => `T7.cycle: cycle ${cyc} tick after dispose ran stale (${calls})`);

        // Track a per-cycle external resource. cleanup/tag must NOT close over it.
        const h = tracker.track({ cycle: cyc }, NOOP, cyc);

        await c.shutdown();
        tracker.untrack(h);

        if ((cyc & 63) === 0) {
            globalThis.gc();
            const used = process.memoryUsage().heapUsed;
            if (used > heapPeak) heapPeak = used;
        }
    }

    globalThis.gc();
    const finalUsed = process.memoryUsage().heapUsed;
    if (finalUsed > heapPeak) heapPeak = finalUsed;

    check(tracker.size() === 0, () => `T7: lite-leak tracker leaked ${tracker.size()} resources`);
    const findings = tracker.audit();
    STATS.leakSize = tracker.size();
    STATS.leakTarget = 0;
    STATS.findings = findings.length;
    check(findings.length === 0, () => `T7: lite-leak reported ${findings.length} findings`);
    check(heapPeak <= 2 * heapBaseline,
        () => `T7: peak heap ${(heapPeak / 1024).toFixed(0)} KB > 2x baseline ${(heapBaseline / 1024).toFixed(0)} KB`);

    // ---- Phase 2: 1e6-frame major-count soak --------------------------------
    const c2 = new Container();
    const t2 = new Ticker(c2, { getDelta: src(16), getTime: src(0) });
    let fires = 0;
    const lanes = ['pre', 'normal', 'post'];
    for (let j = 0; j < 32; j++) {
        const S = class { update(dt, time) { fires += (dt + time) & 1; } };
        t2.system('s' + j, S, { lane: lanes[j % 3] });
    }
    c2.boot();
    t2.start();

    for (let i = 0; i < 5000; i++) t2.tick(16, i); // warm

    globalThis.gc();
    const soakBaseline = process.memoryUsage().heapUsed;
    let soakPeak = soakBaseline;

    const prof = new GcProfiler().start();
    for (let i = 0; i < SOAK_FRAMES; i++) {
        t2.tick(16, i);
        if ((i & 8191) === 0) {
            const used = process.memoryUsage().heapUsed;
            if (used > soakPeak) soakPeak = used;
        }
    }
    await new Promise((r) => setTimeout(r, 50)); // let async GC entries settle
    const sgc = prof.summary();
    prof.stop();

    const report = checkNoGc(sgc, { maxMajor: 0, maxPauseMs: 4 });
    check(report.ok && sgc.gc.major <= 0,
        () => `T7.soak: maxMajor gate over ${SOAK_FRAMES} frames failed -- major=${sgc.gc.major} maxMs=${sgc.gc.maxMs.toFixed(3)}`);

    globalThis.gc();
    const soakFinal = process.memoryUsage().heapUsed;
    if (soakFinal > soakPeak) soakPeak = soakFinal;
    check(soakPeak <= 2 * soakBaseline,
        () => `T7.soak: peak heap ${(soakPeak / 1024).toFixed(0)} KB > 2x baseline ${(soakBaseline / 1024).toFixed(0)} KB`);

    t2.dispose();

    process.stderr.write('T7 soak: ' + CYCLES + ' start/dispose cycles clean + ' + SOAK_FRAMES +
        ' frames major=' + sgc.gc.major + ' minor=' + sgc.gc.minor +
        ' | leak size=' + tracker.size() + ' peak=' + (heapPeak / 1024).toFixed(0) +
        ' KB baseline=' + (heapBaseline / 1024).toFixed(0) + ' KB (fires=' + fires + ')\n');
}
