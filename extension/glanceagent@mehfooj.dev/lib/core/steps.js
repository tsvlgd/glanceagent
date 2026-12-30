// The movement of an icon while its agent works: slow steps up and down. Pure.
//
// Working can last for many minutes, and every step makes the shell draw a
// frame, with the whole top bar in it. So there are about six steps a second,
// and one that moves nothing draws nothing: all moves are whole pixels.

export const STEP_MS = 160;
const STEPS_UP = 3;
export const CYCLE = 2 * STEPS_UP;

// Vertical offset at the nth step, in whole pixels: 0 at rest, -amplitude at
// the top.
export function workOffset(n, amplitude) {
    const k = n % CYCLE;
    return 0 - Math.round(Math.min(k, CYCLE - k) / STEPS_UP * amplitude);
}
