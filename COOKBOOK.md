# Cookbook -- @zakkster/lite-di-ticker

Recipes, beginner to pro. This is a stub for the alpha; it grows alongside the
`@zakkster/lite-di-*` dependents line. Every snippet is runnable against the
shipped `@zakkster/lite-di-container` v2.0.0 and `@zakkster/lite-raf` v1.1.0
surfaces.

## 1. A minimal frame system

```javascript
import { Container } from '@zakkster/lite-di-container';
import { Ticker } from '@zakkster/lite-di-ticker';

class Spin { update(dt) { /* advance by dt ms */ } }

const c = new Container();
const ticker = new Ticker(c);
ticker.system('spin', Spin);      // default lane: 'normal'
c.boot();
ticker.start();                   // binds the rAF loop
```

## 2. Systems with injected dependencies

Systems are DI-constructed, so they receive their own deps by name:

```javascript
class Render {
  constructor(scene, camera) { this.scene = scene; this.camera = camera; }
  update() { this.scene.draw(this.camera); }
}

c.value('scene', myScene);
c.value('camera', myCamera);
ticker.system('render', Render, { deps: ['scene', 'camera'] });
```

## 3. Priority lanes: pre -> normal -> post

```javascript
ticker.system('input',   Input,   { lane: 'pre' })     // sample input first
      .system('physics', Physics, { lane: 'pre' })     // then integrate
      .system('render',  Render,  { lane: 'normal' })  // then draw
      .system('stats',   Stats,   { lane: 'post' });   // then read back
```

Every frame drains `pre`, then `normal`, then `post`, in registration order within
each lane.

## 4. Interpolation is a usage pattern, not a lane

There is no separate interpolation lane. Register a smoothing system on `post`:

```javascript
import { damp } from '@zakkster/lite-raf';

class SmoothFollow {
  constructor(cam, target) { this.cam = cam; this.target = target; }
  update(dt) { this.cam.x = damp(this.cam.x, this.target.x, 10, dt * 0.001); }
}
ticker.system('follow', SmoothFollow, { lane: 'post', deps: ['cam', 'target'] });
```

## 5. timeScale for slow-mo / fast-forward

```javascript
const ticker = new Ticker(c, { timeScale: 0.25 });   // quarter speed
ticker.timeScale = 2;                                 // live: double speed
```

The `dt` each `update` receives is the frame delta multiplied by `timeScale`.

## 6. Enable / disable and pause

```javascript
ticker.enable('physics', false);   // skip physics (queued before start, live after)
ticker.pause();                    // freeze the whole loop
ticker.resume();
```

## 7. Deterministic driving in tests (headless -- no DOM)

Drive `tick(dt, time)` by hand. No requestAnimationFrame, no wall-clock flakiness.
Because lite-raf's `start()` touches `requestAnimationFrame`, install a shim that
returns a dummy id and never schedules -- then step frames yourself:

```javascript
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};

const ticker = new Ticker(c, { getDelta: () => 16, getTime: () => 0 });
ticker.system('sys', Sys);
c.boot();
ticker.start();
ticker.tick(16, 0);   // one frame, deterministic
ticker.tick(16, 16);  // advance by hand
```

## 8. Teardown and reboot

```javascript
ticker.dispose();     // stop, unbind the rAF lanes, release the resolved systems
c.reset(); c.boot();  // reboot the container (fresh instances)
ticker.start();       // re-resolves fresh; the torn-down instances are never ticked
```
