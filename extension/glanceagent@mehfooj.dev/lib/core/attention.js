// How an agent asks for the user. An approval or a question that nobody
// answered, saw or dismissed keeps its icon hopping, and its bubble comes back
// after a while. Results and errors ask once. The sign on the icon is quieter
// and stays longer than the motion, also for what the user has seen. Pure.

import {State} from './model.js';

export const REMIND_SECONDS = 60;
// How long the sign of a seen result or error stays: one that arrived while the
// user was already there, and one the user came to later.
export const SIGN_WATCHED_SECONDS = 10;
export const SIGN_ARRIVED_SECONDS = 2;

const isAsking = s => s.state === State.WAITING && !s.acknowledged && !s.hidden;

// The motion of one agent's icon (lib/ui/motion.js), from its aggregate. One
// open question among several sessions is enough; a seen or dismissed one is not.
export function motionFor({state, acknowledged, sessions}) {
    if (sessions.some(isAsking))
        return 'ask';
    if (state === State.WORKING)
        return 'work';
    if (!acknowledged && (state === State.WAITING || state === State.COMPLETED || state === State.ERROR))
        return 'attention';
    return 'none';
}

// What one session needs the user to see: 'approval', 'question', 'error',
// 'done' or null. An approval or a question is needed until it is settled, seen
// or not: a window in front does not prove that anybody read it. Only Dismiss ends
// it earlier. A seen result or error is needed until its sign ends
// (SessionStore.acknowledge). A hidden session needs nothing.
function needOf(s) {
    if (s.hidden || s.dismissed || (s.acknowledged && s.state !== State.WAITING && !s.signUntil))
        return null;
    switch (s.state) {
    case State.WAITING:
        return s.waitingKind === 'input' ? 'question' : 'approval';
    case State.ERROR:
        return 'error';
    case State.COMPLETED:
        return 'done';
    default:
        return null;
    }
}

// An approval comes before all, then what the user has not seen yet.
const urgency = s => (needOf(s) === 'approval' ? 2 : 0) + (s.acknowledged ? 0 : 1);

// The session that needs the user most, from an aggregate, whose sessions come
// most urgent first. It can differ from the main one, which may be seen or busy.
export function markedSession({sessions}) {
    return sessions.filter(needOf).sort((a, b) => urgency(b) - urgency(a))[0] ?? null;
}

// The mark on one agent's icon (lib/ui/mark.js): the need of that session.
// Without any, the state dot shows.
export function markFor(agg) {
    const s = markedSession(agg);
    return s && needOf(s);
}

// Seconds until the sign of a seen result or error ends, or null when none does.
export function nextSignEnd(sessions, now) {
    const at = Math.min(Infinity, ...sessions.map(s => s.signUntil || Infinity));
    return at === Infinity ? null : Math.max(0, at - now);
}

function dueAt(s, every) {
    if (!isAsking(s))
        return Infinity;
    return Math.max(s.since ?? 0, s.remindedAt ?? 0) + every;
}

// Seconds until the next reminder, or null when nothing waits.
export function nextReminder(sessions, now, every = REMIND_SECONDS) {
    const at = Math.min(Infinity, ...sessions.map(s => dueAt(s, every)));
    return at === Infinity ? null : Math.max(0, at - now);
}

export function isReminderDue(session, now, every = REMIND_SECONDS) {
    return dueAt(session, every) <= now;
}
