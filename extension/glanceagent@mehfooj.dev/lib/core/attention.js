// Reminders: an approval or a question that nobody answered, saw or dismissed
// asks again after a while. Results and errors ask once. Pure.

import {State} from './model.js';

export const REMIND_SECONDS = 60;

function dueAt(s, every) {
    if (s.state !== State.WAITING || s.acknowledged || s.hidden)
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
