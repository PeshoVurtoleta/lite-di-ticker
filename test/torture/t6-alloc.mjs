/**
 * T6 -- the zero-alloc frame gate (A4). The hottest path in the whole suite.
 *
 * The synchronous `tick(dt, time)` path is the whole point of this package: it
 * walks the three resolved lanes (`_runLane` each) and, for each enabled system,
 * calls `update(dt, time)` by index. Nothing is built per frame -- the container
 * owns the instances, the enabled flags are a pre-allocated Uint8Array, and the
 * loop reads the live arrays with no captured length. On a booted, fully-resolved
 * 64-system fan-out that is ZERO retained bytes per frame -- hard-gated two ways:
 *
 *   Lane A  measureAllocs at maxBytesPerCall:0 -- RETAINED bytes, forced-collect.
 *   Lane B  measureOps(stabilize:'deep') over 1e6 frames -- major/pause/arrayBuffers
 *           budget via checkNoGc(maxMajor:0). PASS iff bytes/op === 0.
 *
 * DI_ALLOC_BREAK=1 injects one retained allocation PER FRAME into the measured
 * body; the gate must then reject both lanes. That is the per-frame control.
 */

import { measureAllocs, checkAllocs } from '@zakkster/lite-gc-profiler';
import { Container } from '@zakkster/lite-di-container';
import { Ticker } from '../../Ticker.js';
import { runOpsGate, ALLOC_BREAK, BREAK, check, die, STATS, installRafShim } from './harness.mjs';

const HOT = 1000000;      // 1e6 frames (>> the 1e5 floor in A4)
const FAN = 64;           // 64-system fan-out
const INJECT = ALLOC_BREAK || BREAK;

/** Retained sink for the break control -- survives GC so the gate must reject. */
const sink = [];

const src = (v) => () => v;

export async function run() {
    installRafShim();

    // Everything the hot body touches is built ONCE here, outside every window.
    const c = new Container();
    const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });
    let hits = 0;
    const lanes = ['pre', 'normal', 'post'];
    for (let j = 0; j < FAN; j++) {
        const S = class { update(dt, time) { hits += (dt + time) & 1; } };
        t.system('s' + j, S, { lane: lanes[j % 3] });
    }
    c.boot();
    t.start();

    // Warm the resolved lanes so the measured windows see steady state.
    for (let i = 0; i < 5000; i++) t.tick(16, i);

    const preFlags = t._enabled.normal; // structural identity witness

    // ---- Lane A: retained bytes per frame -- HARD-gated at 0 ----------------
    let TA = 0;
    const la = measureAllocs(
        () => { t.tick(16, TA++); if (INJECT) sink.push(new Float64Array(8)); },
        { iterations: 5000, batches: 12, warmup: 5000 });
    const ca = checkAllocs(la, { maxBytesPerCall: 0 });
    check(ca.verdict === 'pass' && la.bytesPerCall === 0,
        () => `T6.A4 laneA: tick must be 0 B/frame, measured ${la.bytesPerCall} (verdict=${ca.verdict})` +
            (INJECT ? ' (break control -- expected)' : ''));
    if (INJECT) die('T6.A4: DI_ALLOC_BREAK injected allocations but laneA gate passed');
    sink.length = 0;

    // ---- Lane B: 1e6 frames -- major/pause/arrayBuffers budget --------------
    let TB = 0;
    const hot = () => { t.tick(16, TB++); if (INJECT) sink.push(new Float64Array(8)); };
    const { report, summary } = runOpsGate(hot, { ops: HOT, warmup: 5000 });

    // Structural assertion no heap gate can make: the enabled-flag arrays are
    // never reallocated during the soak (no hidden per-frame typed-array churn).
    check(t._enabled.normal === preFlags, () => 'T6.struct: an enabled-flag array was reallocated during the frame soak');

    STATS.gcMajor = summary.gc.major;
    STATS.gcMinor = summary.gc.minor;
    STATS.gcMaxMs = summary.gc.maxMs;
    STATS.allocBytesPerOp = la.bytesPerCall;

    if (!report.ok) {
        const g = summary.gc;
        die('T6.A4 laneB rejected -- verdict=' + report.verdict +
            ' major=' + g.major + ' maxMs=' + g.maxMs.toFixed(3) +
            ' abGrowth=' + summary.arrayBuffers.growthBytes +
            (INJECT ? ' (break control -- expected)' : ''));
    }
    if (INJECT) die('T6.A4: DI_ALLOC_BREAK injected allocations but laneB gate passed');

    t.dispose();

    process.stderr.write(
        'T6 frame gate: tick=' + la.bytesPerCall.toFixed(3) + ' B/frame (' + HOT + ' ops, ' +
        FAN + ' systems)' +
        ' | laneB major=' + summary.gc.major + ' minor=' + summary.gc.minor +
        ' maxMs=' + summary.gc.maxMs.toFixed(3) + ' abGrowth=' + summary.arrayBuffers.growthBytes +
        ' | hits=' + hits + '\n');
}
