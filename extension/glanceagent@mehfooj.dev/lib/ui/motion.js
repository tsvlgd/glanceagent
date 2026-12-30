// Shared tile motion, used by the desktop tiles and the top bar icons.
// Which one an agent gets is decided in lib/core/attention.js.
//
//   work       up and down in a few small steps a second while the agent is
//              working (lib/core/steps.js); pauses while not on screen
//   ask        hops with a bounce and a short rest, without end, while an
//              approval or a question waits for the user. Stops when it is
//              answered, seen or dismissed; pauses while the icon is not on
//              screen or is being dragged.
//   attention  the same hop, ATTENTION_HOPS times, then still: a result or an
//              error. A newer one (a new token) hops again.
//   none       still (idle, or reduced motion)
//
// Never use one ease with repeatCount and autoReverse: when the shell stalls
// (450 ms is already enough), Clutter's timeline loses the sign of the overflow
// and the icon jumps billions of pixels away. The top bar is drawn through one
// texture sized to everything in it, so the whole bar then goes blank.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {CYCLE, STEP_MS, workOffset} from '../core/steps.js';

const HOP_UP_MS = 170;
const HOP_DOWN_MS = 460;
// Hop again almost at once, so it reads as urgent next to the working motion.
// A result or an error stops after a few hops: nothing is blocked on the user,
// so endless motion would be noise.
const ATTENTION_REST_MS = 120;
export const ATTENTION_HOPS = 4;

// Speech bubble text when a state needs the user (tiles and top bar).
export const SAYINGS = {waiting: 'need you!', completed: 'done!', error: 'oops, an error'};

// Fade and slide a small overlay in or out (hover labels, bubbles).
export function popIn(actor, dy = -4) {
    actor.remove_all_transitions();
    actor.opacity = 0;
    actor.translation_y = dy;
    actor.visible = true;
    actor.ease({opacity: 255, translation_y: 0, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
}

export function popOut(actor) {
    actor.remove_all_transitions();
    actor.ease({
        opacity: 0, duration: 110, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete: () => {
            actor.visible = false;
        },
    });
}

// One timer for all working icons, so that they move in the same frame. It runs
// only while at least one of them is on screen. It counts steps, not time, so
// after a stall the icons go on with the next step.
const stepping = new Set();
let stepTimer = 0;
let step = 0;

function startStepping(motion) {
    if (!stepTimer) {
        step = 0;
        stepTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STEP_MS, () => {
            step = (step + 1) % CYCLE;
            for (const m of stepping) {
                // One icon that cannot move must not stop the others.
                try {
                    m.stepTo(step);
                } catch (e) {
                    stepping.delete(m);
                    logError(e, 'GlanceAgent: an icon stopped moving');
                }
            }
            if (stepping.size)
                return GLib.SOURCE_CONTINUE;
            stepTimer = 0;
            return GLib.SOURCE_REMOVE;
        });
    }
    stepping.add(motion);
    motion.stepTo(step);
}

function stopStepping(motion) {
    stepping.delete(motion);
    if (stepping.size || !stepTimer)
        return;
    GLib.source_remove(stepTimer);
    stepTimer = 0;
}

// Whether the timer for the steps runs (test harness only).
export const isStepping = () => stepTimer !== 0;

export class Motion {
    // work, hop: how many pixels each motion goes up.
    constructor(actor, {work, hop}) {
        this._actor = actor;
        this._work = work;
        this._hopHeight = hop;
        this._mode = 'none';
        this._timer = 0;
        this._token = null;
        this._hopsLeft = 0;
        this._hopsDone = 0;
        this._held = false;
        this._mappedId = actor.connect('notify::mapped', () => this._syncEndless());
    }

    resize({work, hop}) {
        this._work = work;
        this._hopHeight = hop;
    }

    get mode() {
        return this._mode;
    }

    // Hops finished since the last ask or attention started (test harness only).
    get hops() {
        return this._hopsDone;
    }

    // Whether anything is still scheduled or animating (test harness only).
    get active() {
        return this._timer !== 0 || stepping.has(this) || this._actor.get_transition('translation-y') !== null;
    }

    // token: identifies one attention episode; a new token hops again even
    // when the mode is already 'attention'. 'ask' never ends by itself, so a
    // new token must not interrupt it.
    set(mode, token = null) {
        if (mode === this._mode && (mode !== 'attention' || token === this._token))
            return;
        this._mode = mode;
        this._token = token;
        this._clear();
        if (mode === 'work') {
            this._syncEndless();
        } else if (mode === 'attention') {
            this._hopsLeft = ATTENTION_HOPS;
            this._hopsDone = 0;
            this._hop();
        } else if (mode === 'ask') {
            this._hopsLeft = Infinity;
            this._hopsDone = 0;
            this._syncEndless();
        } else {
            this._settle();
        }
    }

    // The user is dragging the icon: an endless hop waits until it is dropped.
    hold(on) {
        if (this._held === on)
            return; // a plain click must not restart the hop
        this._held = on;
        if (this._mode === 'ask')
            this._syncEndless();
    }

    // Endless motion must not run where nobody can see it: without a screen to
    // draw on, animations end at once and the loop would only burn timers.
    _syncEndless() {
        if (this._mode !== 'ask' && this._mode !== 'work')
            return;
        this._clear();
        if (!this._actor.mapped)
            this._settle();
        else if (this._mode === 'work')
            startStepping(this);
        else if (!this._held)
            this._hop();
        else
            this._settle();
    }

    // Called at every step, and once at the start: whatever the icon did before,
    // it goes on from the height the others are at.
    stepTo(n) {
        this._actor.translation_y = workOffset(n, this._work);
    }

    _settle() {
        this._actor.ease({translation_y: 0, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    // Clearing the transitions also drops their onComplete, so a hop that was
    // cut short never schedules the next one.
    _hop() {
        this._hopsLeft--;
        this._actor.ease({
            translation_y: -this._hopHeight,
            duration: HOP_UP_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this._actor.ease({
                translation_y: 0,
                duration: HOP_DOWN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_BOUNCE,
                onComplete: () => {
                    this._hopsDone++;
                    if (this._hopsLeft <= 0)
                        return; // rests at translation 0 until the next episode
                    this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ATTENTION_REST_MS, () => {
                        this._timer = 0;
                        this._hop();
                        return GLib.SOURCE_REMOVE;
                    });
                },
            }),
        });
    }

    _clear() {
        stopStepping(this);
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        this._actor.remove_all_transitions();
    }

    destroy() {
        this._mode = 'none';
        this._actor.disconnect(this._mappedId);
        this._clear();
        this._actor.translation_y = 0;
    }
}
