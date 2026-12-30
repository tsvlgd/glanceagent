// Shared motion of the desktop icons and the top bar icons. Which one an agent
// gets is decided in lib/core/attention.js, the poses in lib/core/steps.js.
//
//   work       the logo tilts from side to side while the agent is working;
//              pauses while not on screen
//   ask        the icon beats, without end, while an approval or a question waits
//              for the user. Stops when it is answered, seen or dismissed; pauses
//              while the icon is not on screen or is being dragged.
//   attention  the same beat, ATTENTION_BEATS times, then still: a result or an
//              error. A newer one (a new token) beats again.
//   none       still (idle, or reduced motion)
//
// Never use one ease with repeatCount and autoReverse: when the shell stalls
// (450 ms is already enough), Clutter's timeline loses the sign of the overflow
// and the icon jumps billions of pixels away. The top bar is drawn through one
// texture sized to everything in it, so the whole bar then goes blank.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';

import {REST, STEP_MS, poseAt, roundOf} from '../core/steps.js';

// A result or an error stops after a few beats: nothing is blocked on the user,
// so endless motion would be noise.
export const ATTENTION_BEATS = 4;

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

// One timer for all moving icons, so that they move in the same frame. It runs
// only while at least one of them moves. It counts steps, not time, so after a
// stall the icons go on with the next step.
const stepping = new Set();
let stepTimer = 0;

function startStepping(motion) {
    stepping.add(motion);
    stepTimer ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, STEP_MS, () => {
        for (const m of stepping) {
            // One icon that cannot move must not stop the others.
            try {
                m.step();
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
    // actor: the icon with its sign. logo: the logo in it.
    constructor(actor, logo) {
        this._actor = actor;
        this._logo = logo;
        for (const a of [actor, logo])
            a.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
        this._mode = 'none';
        this._token = null;
        this._n = 0;
        this._beatsLeft = 0;
        this._beatsDone = 0;
        this._held = false;
        this._mappedId = actor.connect('notify::mapped', () => this._syncEndless());
    }

    get mode() {
        return this._mode;
    }

    // Beats finished since the last ask or attention started (test harness only).
    get beats() {
        return this._beatsDone;
    }

    // What is on screen now (test harness only).
    get pose() {
        return {angle: this._logo.rotation_angle_z, scale: this._actor.scale_x, y: this._actor.translation_y};
    }

    // Whether anything is still scheduled or animating (test harness only).
    get active() {
        return stepping.has(this) || ['scale-x', 'translation-y'].some(p => this._actor.get_transition(p) !== null) ||
            this._logo.get_transition('rotation-angle-z') !== null;
    }

    // token: identifies one attention episode; a new token beats again even
    // when the mode is already 'attention'. 'ask' never ends by itself, so a
    // new token must not interrupt it.
    set(mode, token = null) {
        if (mode === this._mode && (mode !== 'attention' || token === this._token))
            return;
        this._mode = mode;
        this._token = token;
        this._clear();
        if (mode === 'ask' || mode === 'attention') {
            this._beatsLeft = mode === 'ask' ? Infinity : ATTENTION_BEATS;
            this._beatsDone = 0;
        }
        if (mode === 'attention')
            this._start();
        else if (mode === 'none')
            this._settle();
        else
            this._syncEndless();
    }

    // The user is dragging the icon: an endless beat waits until it is dropped.
    hold(on) {
        if (this._held === on)
            return; // a plain click must not restart the beat
        this._held = on;
        if (this._mode === 'ask')
            this._syncEndless();
    }

    // Endless motion must not run where nobody can see it.
    _syncEndless() {
        if (this._mode !== 'ask' && this._mode !== 'work')
            return;
        this._clear();
        if (this._actor.mapped && !(this._mode === 'ask' && this._held))
            this._start();
        else
            this._settle();
    }

    _start() {
        this._n = 0;
        this._show(REST);
        startStepping(this);
    }

    // Called by the timer.
    step() {
        const motion = this._mode === 'work' ? 'work' : 'ask';
        this._n = (this._n + 1) % roundOf(motion);
        this._show(poseAt(motion, this._n));
        if (motion === 'work' || this._n > 0)
            return;
        this._beatsDone++;
        if (--this._beatsLeft <= 0)
            stopStepping(this); // rests until the next episode
    }

    _show({angle, scale}) {
        this._logo.rotation_angle_z = angle;
        this._actor.set_scale(scale, scale);
    }

    _settle() {
        const how = {duration: this._actor.mapped ? 150 : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD};
        this._logo.ease({rotation_angle_z: REST.angle, ...how});
        this._actor.ease({scale_x: REST.scale, scale_y: REST.scale, translation_y: 0, ...how});
    }

    _clear() {
        stopStepping(this);
        this._actor.remove_all_transitions();
        this._logo.remove_all_transitions();
    }

    destroy() {
        this._mode = 'none';
        this._actor.disconnect(this._mappedId);
        this._clear();
        this._show(REST);
        this._actor.translation_y = 0;
    }
}
