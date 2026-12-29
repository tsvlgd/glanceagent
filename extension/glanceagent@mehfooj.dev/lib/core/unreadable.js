// Questions in reports of another schema version. Such a report cannot be shown,
// but an agent that waits for an answer must still reach the user. Pure.

import {Kind} from './model.js';

const ASKS = new Set([Kind.PERMISSION, Kind.INPUT_NEEDED]);
const TURN_EDGES = new Set([Kind.PROMPT, Kind.TURN_COMPLETE, Kind.TURN_ERROR, Kind.TURN_INTERRUPTED, Kind.SESSION_END]);

// Does this later report end the question? The same rules as for reports that can be read.
function settles(m, q) {
    if (m.session !== q.session)
        return false;
    if (m.kind === Kind.SESSION_END)
        return true;
    // A subagent's named question outlives the main agent's turn.
    if (!m.agent && TURN_EDGES.has(m.kind))
        return !(q.agent && q.request);
    return m.agent === q.agent && (!m.request || m.request === q.request);
}

export class UnreadableQuestions {
    constructor() {
        this._open = new Map(); // provider -> Map of questions
    }

    // The kind of question that still waits for this agent, or null.
    waiting(provider) {
        return [...this._open.get(provider)?.values() ?? []].at(-1)?.kind ?? null;
    }

    // Take in what versionMismatch() returned. True when it asks the user something.
    see(m) {
        const open = this._open.get(m.provider) ?? new Map();
        this._open.set(m.provider, open);
        if (ASKS.has(m.kind)) {
            // A reminder of a question that is already known.
            if (m.notice && [...open.values()].some(q => q.session === m.session))
                return false;
            const key = JSON.stringify([m.session, m.agent, m.request]);
            open.delete(key); // the newest goes last
            open.set(key, m);
            return true;
        }
        if (m.kind !== Kind.IDLE_HINT) {
            for (const [key, q] of open) {
                if (settles(m, q))
                    open.delete(key);
            }
        }
        return false;
    }
}
