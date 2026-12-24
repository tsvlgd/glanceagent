// How an agent asks for the user. An approval or a question that nobody
// answered, saw or dismissed keeps its icon hopping, and its bubble comes back
// after a while. Results and errors ask once. Pure.

import {State} from './model.js';

export const REMIND_SECONDS = 60;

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
