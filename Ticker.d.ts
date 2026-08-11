// Type declarations for @zakkster/lite-di-ticker.
// The container and lite-raf are peer dependencies; their types are imported by name.

import type { Container } from '@zakkster/lite-di-container';

/** Three-place-synced version string (package.json + VERSION const + CHANGELOG). */
export declare const VERSION: string;

/** The only accepted constructor option keys. Frozen. */
export declare const OPTIONS: readonly string[];

/** A frame-signal-style accessor: called with no args, returns a number (ms). */
export type NumberSource = () => number;

/** One of the three drain lanes, in execution order pre -> normal -> post. */
export type Lane = 'pre' | 'normal' | 'post';

/** A system class the container constructs; its instances update on each frame. */
export interface System {
    /** Advance the system by `dt` ms (already scaled by timeScale) at frame `time` ms. */
    update(dt: number, time: number): void;
}

/** Constructor signature the ticker registers under a lane multi-binding. */
export type SystemClass = new (...deps: any[]) => System;

/** Per-system registration options. */
export interface SystemOptions {
    /** Drain lane. Default 'normal'. */
    lane?: Lane;
    /** Dependency tokens injected into the system class constructor. */
    deps?: string[];
}

export interface TickerOptions {
    /** Multiplier applied to the frame delta before it reaches update(). Default 1.0. */
    timeScale?: number;
    /** Delta (ms) accessor. Default the lite-raf `frameDelta` signal. */
    getDelta?: NumberSource;
    /** Time (ms) accessor. Default the lite-raf `frameTime` signal. */
    getTime?: NumberSource;
}

/**
 * A static, DI-wired system ticker for @zakkster/lite-raf. Systems are classes
 * with an `update(dt, time)` method, registered before boot as per-lane container
 * multi-bindings, resolved ONCE at start into three flat arrays, and driven by
 * index. `tick(dt, time)` runs pre -> normal -> post synchronously (headless, 0 B/
 * frame); `start()` binds the same shared per-lane loop to lite-raf's rAF lanes.
 */
export declare class Ticker {
    constructor(container: Container, options?: TickerOptions);

    /** Multiplier applied to the frame delta. Mutable at runtime. */
    timeScale: number;

    /** Register a system under a lane. Pre-boot only; delegates to container.multi. */
    system(name: string, SystemClass: SystemClass, opts?: SystemOptions): this;

    /** Enable or disable a system by id (queued before resolve, applied after). */
    enable(name: string, isEnabled: boolean): this;

    /** Pause the loop: tick() and the rAF lanes short-circuit while paused. */
    pause(): this;

    /** Resume from a pause. */
    resume(): this;

    /** Resolve the systems (once) and bind the three rAF lanes. Idempotent while running. */
    start(): this;

    /** Stop the rAF loop and dispose the lane subscriptions, then DROP the resolution (a re-start re-resolves fresh; a container torn down between stop() and start() is never re-bound). Enabled flags and registrations are kept. */
    stop(): this;

    /**
     * Stop, dispose the lane subscriptions, and release the resolved systems /
     * enabled flags. The next start() re-resolves fresh. A tick() after dispose()
     * is a no-op (never ticks torn-down instances).
     */
    dispose(): this;

    /**
     * Drive one synchronous frame over the resolved systems: pre -> normal -> post.
     * A no-op before resolve or after dispose. `dt` is scaled by timeScale. 0 B/frame.
     */
    tick(dt: number, time: number): void;

    /** Whether the rAF loop is running. */
    readonly running: boolean;

    /** Whether the systems have been resolved since construction / last dispose(). */
    readonly resolved: boolean;
}
