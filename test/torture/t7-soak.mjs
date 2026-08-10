/**
 * T7 -- soak and retention (A5). The AUTHORITY is FINALIZATION, not a counter trick.
 *
 * Phase 1: 500 start/dispose cycles. Each cycle registers systems on a FRESH container +
 * ticker, boots, starts, ticks, then dispose()s the ticker (which must dispose the three
 * rafEffect subscriptions -- no lite-raf/lite-signal effect leak) and shuts the container
 * down. The TICKER is then tracked with lite-leak WITHOUT untracking it (cleanup NOOP +
 * numeric tag capture NOTHING, so the ticker is held only WEAKLY). After the loop we
 * settle HARD (>= 10 gc()+tick passes) and assert the finalization residual
 * tracker.size() <= RES = max(16, CYCLES/1000): a ticker that was really released is
 * collected (size--), one that leaked is not. If dispose() failed to release the lane
 * closures, the lite-signal registry would keep the ticker's effects live and the ticker
 * would NOT finalize -- the residual would climb -- and the secondary heap backstop would
 * also grow.
 *
 * (An earlier track+immediate-untrack asserted size()===0 -- a VACUOUS TAUTOLOGY:
 * unregister decrements the live counter synchronously, netting to 0 every cycle even if
 * the ticker were retained forever, and it tracked a throwaway {cycle} object rather than
 * the ticker. Fixed here per the promotion-ladder gate 2 -- a retention gate must FAIL on
 * a retained object.)
 *
 * Phase 2: a single long-lived ticker drives 1e6 frames under a GcProfiler window.
 * maxMajor <= 0 over the soak: the frame loop accretes nothing per frame.
 *
 * DI_TORTURE_BREAK=1 retains each ticker in a module sink -> size() stays ~CYCLES and
 * BLOWS RES, tripping the residual gate DIRECTLY. (Whole-suite control; in a full run an
 * earlier tier may trip first -- prove the soak in isolation:
 * DI_TORTURE_BREAK=1 node --expose-gc -e "import('./test/torture/t7-soak.mjs').then(m=>m.run())".)
 */

import { Container } from '@zakkster/lite-di-container';
import { createLeakTracker } from '@zakkster/lite-leak';
import { GcProfiler, checkNoGc } from '@zakkster/lite-gc-profiler';
import { Ticker } from '../../Ticker.js';
import { check, BREAK, STATS, installRafShim } from './harness.mjs';

const CYCLES = 500;         // >= 500 (A5)
const SOAK_FRAMES = 1000000; // 1e6
/** AUTHORITY residual ceiling. Clean leaves single digits; a real leak leaves ~CYCLES. */
const RES = Math.max(16, (CYCLES / 1000) | 0); // 16
const NOOP = function () {};
const src = (v) => () => v;

/** BREAK: retains each ticker so it can NEVER be finalized -> size() stays ~CYCLES. */
const sink = [];

/** Hard settle: run FinalizationRegistry callbacks to ground before reading size(). */
async function settleHard() {
    for (let i = 0; i < 10; i++) {
        globalThis.gc();
        await new Promise((r) => setTimeout(r, 15));
    }
}

export async function run() {
    installRafShim();

    const tracker = createLeakTracker({
        name: 'ticker-soak',
        onWarning: () => { STATS.warnings++; },
    });

    globalThis.gc();
    const heapBaseline = process.memoryUsage().heapUsed;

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

        await c.shutdown();

        // AUTHORITY: track the TICKER without untracking; finalization decides its fate.
        // Neither NOOP nor the numeric tag closes over the ticker (held-value contract).
        // A dispose() that leaked its rafEffect subscriptions would keep the ticker live.
        tracker.track(t, NOOP, cyc);
        if (BREAK) sink.push(t); // pin -> can NEVER be finalized -> size() stays high.
    }

    await settleHard();
    const residual = tracker.size();
    const findings = tracker.audit();
    STATS.leakSize = residual;
    STATS.leakTarget = RES;
    STATS.findings = findings.length;

    check(findings.length === 0, () => `T7: lite-leak reported ${findings.length} findings`);
    // AUTHORITY: finalization residual. A real leak (undisposed effects) leaves ~CYCLES.
    check(residual <= RES,
        () => `T7: AUTHORITY finalization residual size()=${residual} > ${RES} -- a ticker outlived its dispose/shutdown`);

    // SECONDARY (NOT the authority): coarse one-time-growth backstop.
    globalThis.gc();
    const phase1Delta = process.memoryUsage().heapUsed - heapBaseline;
    check(phase1Delta < 2 * 1024 * 1024,
        () => `T7.heap: (secondary) phase-1 heap delta ${(phase1Delta / 1024).toFixed(1)} KB >= 2048 KB`);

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
        ' | AUTHORITY residual size()=' + residual + '/' + RES +
        ' | (secondary) phase-1 heap delta=' + (phase1Delta / 1024).toFixed(1) + ' KB (fires=' + fires + ')\n');
}
