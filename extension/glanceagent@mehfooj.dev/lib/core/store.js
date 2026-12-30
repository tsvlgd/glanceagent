// Session store: owns all session records and turns raw spool lines into
// state transitions. Pure (no GObject), so Node tests can drive it.

import {parseEvent, versionMismatch, reduceSession, decaySession, leaveQuiet, isLeftFor, aggregateProvider, sessionKey, Kind, State} from './model.js';
import {decideNotification, DEFAULT_POLICY} from './policy.js';
import {isReminderDue} from './attention.js';

const MAX_REPLACED = 10;

export class SessionStore {
    constructor({policy = DEFAULT_POLICY, holdSeconds = 600} = {}) {
        this.sessions = new Map();
        this.policy = {...DEFAULT_POLICY, ...policy};
        this.holdSeconds = holdSeconds;
        this.lastNotified = new Map();
        this.rejected = 0;
        this.mismatch = null; // set while the last line had another schema version
        // Ended by endReplaced, as they were. One that reports after all comes back whole.
        this.replaced = new Map();
    }

    // Apply one raw line (string). Returns {session, prev, notify} or null.
    ingestLine(line, {replaying = false, now = Date.now() / 1000} = {}) {
        let obj;
        this.mismatch = null;
        try {
            obj = JSON.parse(line);
        } catch {
            this.rejected++;
            return null;
        }
        const event = parseEvent(obj);
        if (!event) {
            this.rejected++;
            this.mismatch = versionMismatch(obj);
            return null;
        }
        return this.apply(event, {replaying, now});
    }

    apply(event, {replaying = false, now = Date.now() / 1000} = {}) {
        const key = sessionKey(event.provider, event.session);
        const back = this.replaced.get(key);
        if (back)
            this.replaced.delete(key);
        const prev = leaveQuiet(back ?? this.sessions.get(key) ?? null, event);
        // A session that ended and was pruned only comes back on a real start.
        if (!prev && event.kind === Kind.SESSION_END)
            return null;
        const next = reduceSession(prev, event);
        next.hidden = false; // it moved: show it again
        this.sessions.set(key, next);
        const notify = decideNotification(prev, next, {replaying, now, lastNotified: this.lastNotified}, this.policy);
        if (notify)
            this.lastNotified.set(key, {kind: notify.kind, at: now});
        return {session: next, prev, notify};
    }

    // Synthesized by the liveness checker when the agent PID disappeared
    // without a session_end event (terminal closed, crash, kill).
    markProcessGone(key, {now = Date.now() / 1000, replaying = false} = {}) {
        const prev = this.sessions.get(key);
        if (!prev || prev.state === State.ENDED)
            return null;
        return this.apply({
            v: 1, ts: now, provider: prev.provider, session: prev.id, kind: Kind.PROCESS_GONE,
            detail: '', tool: '', cwd: '', title: '', pid: null, reason: 'terminated', term: null,
        }, {now, replaying});
    }

    decayAll(now = Date.now() / 1000) {
        const changed = [];
        for (const [key, s] of this.sessions) {
            const next = decaySession(s, now, this.holdSeconds);
            if (next !== s) {
                this.sessions.set(key, next);
                changed.push(next);
            }
        }
        return changed;
    }

    // Normal end detected by the monitor (for example a detached session).
    end(key, reason, {now = Date.now() / 1000} = {}) {
        const prev = this.sessions.get(key);
        if (!prev || prev.state === State.ENDED)
            return null;
        return this.apply({
            v: 1, ts: now, provider: prev.provider, session: prev.id, kind: Kind.SESSION_END,
            detail: '', tool: '', cwd: '', title: '', pid: null, reason, term: null,
        }, {now, replaying: true});
    }

    // End, quietly, the sessions whose process went on to another one, and
    // return them. Call it after reading a whole file, since on a replay the
    // files come in any order, and now and then, since silence is part of the proof.
    // sharesProcess(provider): one server process holds all its sessions.
    endReplaced(sharesProcess, now = Date.now() / 1000) {
        const live = this.liveSessions().filter(s => !sharesProcess(s.provider));
        return live.filter(s => live.some(other => isLeftFor(s, other, now))).map(s => {
            const {session} = this.end(s.key, 'replaced', {now});
            this.replaced.set(s.key, s);
            if (this.replaced.size > MAX_REPLACED)
                this.replaced.delete(this.replaced.keys().next().value);
            return session;
        });
    }

    // The user saw it. The session keeps its state (so its icon stays visible) but
    // stops bouncing for attention. The sign of a result or an error stays for
    // signSeconds more, and seeing it again never makes it longer.
    acknowledge(key, {now = Date.now() / 1000, signSeconds = 0} = {}) {
        const s = this.sessions.get(key);
        const timed = s?.state === State.COMPLETED || s?.state === State.ERROR;
        const signUntil = timed && signSeconds > 0 ? now + signSeconds : 0;
        if (!s || (s.acknowledged && (s.signUntil ?? 0) <= signUntil))
            return false;
        this.sessions.set(key, {...s, acknowledged: true, signUntil});
        return true;
    }

    // The user pressed Dismiss: seen, and its sign goes at once, also the one of an
    // open question. A new question, or the next state, shows its sign again.
    dismiss(key) {
        const seen = this.acknowledge(key);
        const s = this.sessions.get(key);
        if (s?.state !== State.WAITING || s.dismissed)
            return seen;
        this.sessions.set(key, {...s, dismissed: true});
        return true;
    }

    // Take away the signs whose time is over. Returns how many.
    endSigns(now) {
        let n = 0;
        for (const [key, s] of this.sessions) {
            if (!s.signUntil || s.signUntil > now)
                continue;
            this.sessions.set(key, {...s, signUntil: 0});
            n++;
        }
        return n;
    }

    // A session that still waits but that no window shows: not listed while
    // hidden, and back as it was when a window shows it again.
    setHidden(key, hidden) {
        const s = this.sessions.get(key);
        if (!s || Boolean(s.hidden) === hidden)
            return false;
        this.sessions.set(key, {...s, hidden});
        return true;
    }

    // Let unanswered questions ask again. Returns how many did.
    remind(now, every) {
        let n = 0;
        for (const [key, s] of this.sessions) {
            if (!isReminderDue(s, now, every))
                continue;
            this.sessions.set(key, {...s, remindedAt: now});
            n++;
        }
        return n;
    }

    remove(key) {
        this.sessions.delete(key);
        this.lastNotified.delete(key);
    }

    get(key) {
        return this.sessions.get(key) ?? null;
    }

    liveSessions() {
        return [...this.sessions.values()].filter(s => s.state !== State.ENDED);
    }

    // hideIdle: only sessions that are busy, waiting or just finished count,
    // so an open but unused agent shows no tile.
    byProvider({hideIdle = false} = {}) {
        const groups = new Map();
        for (const s of this.sessions.values()) {
            if (s.hidden || (hideIdle && s.state === State.IDLE))
                continue;
            if (!groups.has(s.provider))
                groups.set(s.provider, []);
            groups.get(s.provider).push(s);
        }
        const out = new Map();
        for (const [provider, list] of groups) {
            const agg = aggregateProvider(list);
            if (agg)
                out.set(provider, agg);
        }
        return out;
    }
}
