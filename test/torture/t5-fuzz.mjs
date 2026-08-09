/**
 * T5 -- differential fuzz over random lane/enable/pause/tick sequences.
 *
 * 32 seeds. Each seed materialises a random set of systems, each on a random lane
 * with a random initial enabled state (some toggled BEFORE resolve so the pending
 * queue is exercised), into a Container + Ticker, boots + starts it, then drives a
 * random op stream: tick / enable / disable / pause / resume. The invariant
 * checked at the end:
 *
 *   each system's actual update count === a reference replay that mirrors the
 *   ticker's own gating rules (paused short-circuits the whole frame; a disabled
 *   system is skipped).
 *
 * A divergence would mean the lane loop mis-fired (ticked a disabled/paused system,
 * or dropped an enabled one). On any divergence the seed is printed for replay.
 */

import { Container } from '@zakkster/lite-di-container';
import { Ticker } from '../../Ticker.js';
import { SEED, makePrng, die, installRafShim } from './harness.mjs';

const SEEDS = 32;
const OPS = 300;
const LANES = ['pre', 'normal', 'post'];
const src = (v) => () => v;

export async function run() {
    installRafShim();
    let s = (SEED >>> 0) || 1;

    for (let seed = 0; seed < SEEDS; seed++) {
        s = (s * 1664525 + 1013904223) >>> 0 || 1;
        const rnd = makePrng(s);

        const c = new Container();
        const t = new Ticker(c, { getDelta: src(16), getTime: src(0) });

        const nSys = 1 + (rnd() % 8);
        const specs = [];
        for (let j = 0; j < nSys; j++) {
            const counter = { n: 0 };
            const S = class { update() { counter.n++; } };
            t.system('s' + j, S, { lane: LANES[rnd() % 3] });
            specs.push({ id: 's' + j, counter, enabled: true, expected: 0 });
        }

        // Some pre-resolve toggles -- exercise the pending-toggle queue.
        for (let j = 0; j < nSys; j++) {
            if ((rnd() & 3) === 0) {
                t.enable('s' + j, false);
                specs[j].enabled = false;
            }
        }

        c.boot();
        t.start();

        let paused = false;

        for (let o = 0; o < OPS; o++) {
            const op = rnd() % 5;
            if (op === 0 || op === 1) {
                // tick
                if (!paused) {
                    for (let j = 0; j < nSys; j++) {
                        if (specs[j].enabled) specs[j].expected++;
                    }
                }
                try {
                    t.tick(16, o);
                } catch (e) {
                    die('T5 fuzz: tick threw at seed=' + s + ' op=' + o + ': ' + e.message);
                }
            } else if (op === 2) {
                const j = rnd() % nSys;
                t.enable('s' + j, true);
                specs[j].enabled = true;
            } else if (op === 3) {
                const j = rnd() % nSys;
                t.enable('s' + j, false);
                specs[j].enabled = false;
            } else {
                if ((rnd() & 1) === 0) { t.pause(); paused = true; }
                else { t.resume(); paused = false; }
            }
        }

        for (let j = 0; j < nSys; j++) {
            if (specs[j].counter.n !== specs[j].expected) {
                die('T5 fuzz: system ' + j + ' updated ' + specs[j].counter.n +
                    ' != expected ' + specs[j].expected + ' at seed=' + s);
            }
        }

        t.dispose();
        await c.shutdown();
    }

    process.stderr.write('T5 fuzz: ' + (SEEDS * OPS) + ' ops clean across ' + SEEDS + ' seeds\n');
}
