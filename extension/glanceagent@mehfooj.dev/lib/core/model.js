// Provider independent session model.
//
// Pure ES module: no GObject imports, so it runs under GJS (inside GNOME
// Shell) and under Node (unit tests) unchanged.
//
// Data flow: adapter -> normalized event (spool line) -> reduceSession()
// -> session record -> aggregateProvider() -> presentation layer.

export const SCHEMA_VERSION = 1;

export const State = Object.freeze({
    IDLE: 'idle',
    WORKING: 'working',
    WAITING: 'waiting',
    COMPLETED: 'completed',
    ERROR: 'error',
    ENDED: 'ended',
});

// Normalized event kinds. Adapters must only emit these.
export const Kind = Object.freeze({
    SESSION_START: 'session_start',
    PROMPT: 'prompt',
    ACTIVITY: 'activity',
    TOOL_START: 'tool_start',
    TOOL_END: 'tool_end',
    TOOL_ERROR: 'tool_error',
    PERMISSION: 'permission',
    PERMISSION_RESOLVED: 'permission_resolved',
    INPUT_NEEDED: 'input_needed',
    TURN_COMPLETE: 'turn_complete',
    TURN_ERROR: 'turn_error',
    TURN_INTERRUPTED: 'turn_interrupted',
    // Agent reports it is idle at the prompt (a notice, not a turn end). Only
    // corrects a stale working/waiting state, never overrides completed.
    IDLE_HINT: 'idle_hint',
    SESSION_END: 'session_end',
    // Synthesized by the monitor itself, never by adapters.
    PROCESS_GONE: 'process_gone',
});

const KNOWN_KINDS = new Set(Object.values(Kind));
const MAX_RECENT = 8;
const MAX_TEXT = 160;

// Higher wins when several sessions of one provider are shown by one icon.
const PRIORITY = {
    [State.WAITING]: 50,
    [State.ERROR]: 40,
    [State.WORKING]: 30,
    [State.COMPLETED]: 20,
    [State.IDLE]: 10,
    [State.ENDED]: 0,
};

export function clampText(value, max = MAX_TEXT) {
    if (value === undefined || value === null)
        return '';
    // Control, zero width and bidi override characters could hide or reorder text.
    const s = String(value)
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
        .replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const PROVIDER_ID = /^[a-z0-9-]{1,32}$/;

// Why a line cannot be read, when the reason is its schema version: which agent
// sent it, whether its adapter is newer or older than this code, and what it is
// about if that still looks the same. Its texts are left out: they may mean
// something else in that version. Else null.
export function versionMismatch(obj) {
    if (!obj || typeof obj !== 'object' || !Number.isInteger(obj.v) || obj.v === SCHEMA_VERSION)
        return null;
    if (typeof obj.provider !== 'string' || !PROVIDER_ID.test(obj.provider))
        return null;
    const id = value => (typeof value === 'string' ? value.slice(0, 128) : '');
    return {
        provider: obj.provider,
        newer: obj.v > SCHEMA_VERSION,
        kind: KNOWN_KINDS.has(obj.kind) ? obj.kind : '',
        session: id(obj.session),
        agent: id(obj.agent),
        request: id(obj.request),
        notice: obj.notice === true,
    };
}

// Validate and normalize one raw spool line object. Returns null if unusable.
export function parseEvent(obj) {
    if (!obj || typeof obj !== 'object')
        return null;
    if (obj.v !== SCHEMA_VERSION)
        return null;
    if (typeof obj.provider !== 'string' || !PROVIDER_ID.test(obj.provider))
        return null;
    if (typeof obj.session !== 'string' || obj.session.length === 0 || obj.session.length > 128)
        return null;
    if (!KNOWN_KINDS.has(obj.kind) || obj.kind === Kind.PROCESS_GONE)
        return null;
    const ts = Number(obj.ts);
    if (!Number.isFinite(ts) || ts <= 0)
        return null;
    const pid = Number.isInteger(obj.pid) && obj.pid > 1 ? obj.pid : null;
    return {
        v: SCHEMA_VERSION,
        ts,
        provider: obj.provider,
        session: obj.session,
        kind: obj.kind,
        detail: clampText(obj.detail),
        tool: clampText(obj.tool, 48),
        cwd: typeof obj.cwd === 'string' ? obj.cwd.slice(0, 1024) : '',
        title: clampText(obj.title, 96),
        pid,
        reason: clampText(obj.reason, 48),
        // Which agent inside the session (main thread, subagent id, child session).
        agent: typeof obj.agent === 'string' ? obj.agent.slice(0, 64) : '',
        // The tool call or prompt this is about, when the agent names it.
        request: typeof obj.request === 'string' ? obj.request.slice(0, 64) : '',
        // Which subagents still run at the end of a turn, when the agent says so.
        running: Array.isArray(obj.running) && obj.running.every(a => typeof a === 'string') ? obj.running.slice(0, 32) : null,
        // A reminder about something that already waits, with a vaguer text.
        notice: obj.notice === true,
        term: sanitizeTerm(obj.term),
    };
}

function sanitizeTerm(term) {
    if (!term || typeof term !== 'object')
        return null;
    const out = {};
    for (const key of ['screen', 'service', 'program', 'window'])
        if (typeof term[key] === 'string' && term[key].length < 256)
            out[key] = term[key];
    return Object.keys(out).length ? out : null;
}

export function sessionKey(provider, session) {
    return `${provider}:${session}`;
}

export function newSession(event) {
    return {
        key: sessionKey(event.provider, event.session),
        provider: event.provider,
        id: event.session,
        state: State.IDLE,
        since: event.ts,
        startedAt: event.ts,
        updatedAt: event.ts,
        turnStartedAt: null,
        turnBoundaryTs: 0,
        cwd: '',
        // First directory seen: a stable project label even if the agent cd's.
        projectDir: '',
        title: '',
        pid: null,
        switched: null, // {pid, ts}: when that process last turned to this session
        quiet: null, // {since, detail} from before decay took it for idle
        term: null,
        detail: '',
        waitingKind: null,
        // Pending approvals or questions, keyed by agent and, when the agent
        // names it, by request: neither a parallel subagent nor a parallel
        // tool call can clear a prompt that is not its own.
        pending: {},
        // What the main agent shows since its turn ended, {state, detail, seen, news};
        // null while it works. Its subagents may go on, but only their questions show.
        done: null,
        // Whether this session reports the end of a subagent or lists those that run.
        // null until a turn has ended or a subagent was reported.
        tracked: null,
        activeTools: 0,
        lastError: '',
        endReason: '',
        unexpectedEnd: false,
        recent: [],
    };
}

function pushRecent(s, ts, text, level = 'info') {
    if (!text)
        return;
    const last = s.recent[s.recent.length - 1];
    if (last && last.text === text && last.level === level)
        return;
    s.recent.push({ts, text, level});
    if (s.recent.length > MAX_RECENT)
        s.recent.splice(0, s.recent.length - MAX_RECENT);
}

function setState(s, state, ts) {
    if (s.state !== state) {
        s.state = state;
        s.since = ts;
        // A new state is news again: it may bounce until seen.
        s.acknowledged = false;
        s.signUntil = 0;
        s.dismissed = false;
        s.remindedAt = 0;
    }
}

const pendingKey = event => [event.agent || 'main', event.request].filter(Boolean).join('|');

// An event that names a request settles that one only. Without a name, any
// later event of an agent means all its prompts were answered.
// The session leaves WAITING only when nothing is still blocked.
function resolvePending(s, event, ts) {
    const own = pendingKey(event);
    const before = Object.keys(s.pending).length;
    delete s.pending[own];
    if (!event.request) {
        for (const key of Object.keys(s.pending)) {
            if (key.startsWith(`${own}|`))
                delete s.pending[key];
        }
    }
    const left = Object.values(s.pending);
    if (s.state !== State.WAITING)
        return;
    if (left.length === 0 && s.done) {
        setState(s, s.done.state, ts);
        s.waitingKind = null;
        s.detail = s.done.detail;
        s.acknowledged = s.done.seen;
    } else if (left.length === 0) {
        setState(s, State.WORKING, ts);
        s.waitingKind = null;
        s.detail = s.activeTools > 0 ? 'Working' : 'Generating response';
    } else {
        // Dismiss was about the one that is answered now, if one is.
        if (left.length < before)
            s.dismissed = false;
        s.waitingKind = left[0].kind;
        s.detail = left[0].detail;
    }
}

function clearTurn(s) {
    s.pending = {};
    s.waitingKind = null;
    s.activeTools = 0;
}

// A subagent can still wait for an answer when the main agent finishes or gets
// its next prompt. Keep those. True when something is still waiting.
function keepSubagentPrompts(s, open, ts) {
    const left = Object.entries(open).filter(([key]) => key !== 'main' && !key.startsWith('main|'));
    if (left.length === 0)
        return false;
    s.pending = Object.fromEntries(left);
    setState(s, State.WAITING, ts);
    s.waitingKind = left[0][1].kind;
    s.detail = left[0][1].detail;
    return true;
}

// The main agent's turn ended in this state. A subagent that still waits shows first.
// The answer to a named prompt is always reported, but a refusal of another may not
// be. So that one ends here when no subagent runs any more, and at the next prompt
// when this one is not known to run.
function endTurn(s, state, detail, event, news = false) {
    const open = {};
    for (const [key, p] of Object.entries(s.pending)) {
        const sure = key.includes('|') || Boolean(event.running?.includes(key));
        if (sure || event.running?.length !== 0)
            open[key] = {...p, unsure: !sure && Boolean(event.running)};
    }
    s.turnBoundaryTs = event.ts;
    // Only a completed turn is known to carry the list, a failed one may lack it.
    if (event.running)
        s.tracked = true;
    else if (event.kind === Kind.TURN_COMPLETE)
        s.tracked ??= false;
    s.done = {state, detail, seen: false, news};
    clearTurn(s);
    if (!keepSubagentPrompts(s, open, event.ts)) {
        setState(s, state, event.ts);
        s.detail = detail;
    }
}

// Pure reducer: returns a new session object, never mutates `prev`.
export function reduceSession(prev, event) {
    const s = prev
        ? {...prev, recent: prev.recent.slice(), pending: {...prev.pending}}
        : newSession(event);

    // An ended session only comes back if the agent explicitly restarts it.
    if (s.state === State.ENDED && event.kind !== Kind.SESSION_START)
        return s;

    // Events older than the last turn boundary are late stragglers from a
    // turn that already finished (parallel hook processes can reorder). The
    // subagents have no part in that turn end.
    const isTurnStart = event.kind === Kind.PROMPT || event.kind === Kind.SESSION_START;
    if (!isTurnStart && !event.agent && event.ts < s.turnBoundaryTs)
        return s;

    s.updatedAt = Math.max(s.updatedAt, event.ts);
    if (event.cwd) {
        s.cwd = event.cwd;
        if (!s.projectDir)
            s.projectDir = event.cwd;
    }
    if (event.title)
        s.title = event.title;
    if (event.pid)
        s.pid = event.pid;
    if (event.pid && event.kind === Kind.SESSION_START && ['clear', 'resume'].includes(event.reason) && event.ts >= (s.switched?.ts ?? 0))
        s.switched = {pid: event.pid, ts: event.ts};
    if (event.term)
        s.term = event.term;

    const background = Boolean(event.agent && s.done);
    switch (event.kind) {
    case Kind.SESSION_START:
        if (s.state === State.ENDED || !prev) {
            s.done = null;
            setState(s, State.IDLE, event.ts);
            s.unexpectedEnd = false;
            s.endReason = '';
        }
        // Neither goes on with the old turn, but a question stays open on resume.
        if (event.reason === 'clear' ||
            (event.reason === 'resume' && s.state !== State.WAITING && Object.keys(s.pending).length === 0)) {
            setState(s, State.IDLE, event.ts);
            s.turnStartedAt = null;
        }
        if (event.reason === 'clear')
            s.recent = [];
        s.activeTools = 0;
        s.detail = s.state === State.IDLE ? 'Ready' : s.detail;
        break;

    case Kind.PROMPT: {
        // When subagents are known not to be tracked, a refusal goes unreported: the question ends here.
        const open = Object.fromEntries(Object.entries(s.pending).filter(([key, p]) => key.includes('|') || (s.tracked !== false && !p.unsure)));
        s.turnStartedAt = event.ts;
        s.done = null;
        clearTurn(s);
        s.lastError = '';
        if (!keepSubagentPrompts(s, open, event.ts)) {
            setState(s, State.WORKING, event.ts);
            s.detail = 'Generating response';
        }
        pushRecent(s, event.ts, event.detail ? `› ${event.detail}` : '› New prompt');
        break;
    }

    case Kind.ACTIVITY:
        if (s.state === State.WAITING)
            resolvePending(s, event, event.ts);
        if (background)
            break;
        s.done = null;
        if (s.state !== State.WAITING) {
            if (s.state !== State.WORKING)
                s.turnStartedAt = event.ts;
            setState(s, State.WORKING, event.ts);
            s.detail = event.detail || 'Working';
        }
        break;

    case Kind.TOOL_START: {
        if (background) {
            s.activeTools += 1;
            resolvePending(s, event, event.ts);
            break;
        }
        s.done = null;
        if (s.state !== State.WORKING && s.state !== State.WAITING)
            s.turnStartedAt = event.ts;
        s.activeTools += 1;
        const text = event.detail || (event.tool ? `Running ${event.tool}` : 'Running tool');
        pushRecent(s, event.ts, text);
        if (s.state === State.WAITING) {
            resolvePending(s, event, event.ts);
            if (s.state === State.WORKING)
                s.detail = text;
        } else {
            setState(s, State.WORKING, event.ts);
            s.detail = text;
        }
        break;
    }

    case Kind.TOOL_END:
    case Kind.TOOL_ERROR:
        s.activeTools = Math.max(0, s.activeTools - 1);
        if (event.kind === Kind.TOOL_ERROR && !background)
            pushRecent(s, event.ts, event.detail || `${event.tool || 'Tool'} failed`, 'warn');
        if (s.state === State.WAITING)
            resolvePending(s, event, event.ts);
        else if (s.state === State.WORKING)
            s.detail = s.activeTools > 0 ? s.detail : 'Generating response';
        break;

    case Kind.PERMISSION:
    case Kind.INPUT_NEEDED:
        // Something already waits, whichever agent asked: its own text says more.
        // An approval notice with no tool running came after the answer.
        if (event.notice && (s.state === State.WAITING || (event.kind === Kind.PERMISSION && s.activeTools === 0)))
            break;
        if (!event.agent && !event.notice)
            s.done = null;
        else if (s.done && s.state !== State.WAITING)
            s.done = {state: s.state, detail: s.detail, seen: Boolean(s.acknowledged), news: false};
        setState(s, State.WAITING, event.ts);
        s.waitingKind = event.kind === Kind.PERMISSION ? 'approval' : 'input';
        s.detail = event.detail || (s.waitingKind === 'approval' ? 'Approval required' : 'Waiting for input');
        // A further question is news, even if the user has seen the first one. One
        // without a name after Dismiss is a further one too: the answer to the
        // first may never have been reported.
        if (!s.pending[pendingKey(event)] || (s.dismissed && !event.request)) {
            s.acknowledged = false;
            s.dismissed = false;
            s.since = event.ts;
        }
        s.pending[pendingKey(event)] = {kind: s.waitingKind, detail: s.detail};
        pushRecent(s, event.ts, s.detail, 'attention');
        break;

    case Kind.PERMISSION_RESOLVED:
        if (event.agent && !event.request)
            s.tracked = true;
        resolvePending(s, event, event.ts);
        break;

    case Kind.TURN_COMPLETE: {
        const dur = s.turnStartedAt ? event.ts - s.turnStartedAt : 0;
        endTurn(s, State.COMPLETED, event.detail || 'Task completed', event);
        s.lastTurnSeconds = dur;
        pushRecent(s, event.ts, `Completed${dur >= 1 ? ` in ${formatDuration(dur)}` : ''}`, 'success');
        s.turnStartedAt = null;
        break;
    }

    case Kind.TURN_INTERRUPTED:
        // After the end of a turn there is nothing left to interrupt.
        if (s.done || (s.state !== State.WORKING && s.state !== State.WAITING))
            break;
        s.pending = {};
        endTurn(s, State.IDLE, 'Interrupted', event);
        s.turnStartedAt = null;
        pushRecent(s, event.ts, 'Interrupted', 'warn');
        break;

    case Kind.IDLE_HINT:
        // Idle at the prompt: corrects a stale working state. An open
        // approval dialog is never overridden by an idle hint.
        if (s.state === State.WORKING) {
            endTurn(s, State.IDLE, 'Waiting for your next prompt', event);
            s.turnStartedAt = null;
        }
        break;

    case Kind.TURN_ERROR:
        s.lastError = event.detail || 'Agent error';
        endTurn(s, State.ERROR, s.lastError, event, true);
        s.turnStartedAt = null;
        pushRecent(s, event.ts, s.lastError, 'error');
        break;

    case Kind.SESSION_END:
        setState(s, State.ENDED, event.ts);
        s.endReason = event.reason || 'exit';
        s.unexpectedEnd = false;
        clearTurn(s);
        break;

    case Kind.PROCESS_GONE:
        setState(s, State.ENDED, event.ts);
        s.endReason = 'terminated';
        s.unexpectedEnd = true;
        clearTurn(s);
        pushRecent(s, event.ts, 'Session ended unexpectedly', 'error');
        break;
    }
    return s;
}

// Time based decay, applied by the monitor on a slow timer.
// Completed and error states fall back to idle after `holdSeconds` so a
// stale check mark does not stay forever.
// A working session with no event for this long is treated as idle: the
// end of its turn was missed (interrupt, crash of a hook). Long running
// tools get a longer allowance, since tools emit nothing while they run.
export const STALE_WORKING_SECONDS = 20 * 60;
export const STALE_TOOL_SECONDS = 2 * 3600;

export function decaySession(s, now, holdSeconds) {
    if ((s.state === State.COMPLETED || s.state === State.ERROR) && now - s.since >= holdSeconds) {
        const next = {...s};
        setState(next, State.IDLE, now);
        next.detail = 'Ready';
        return next;
    }
    const staleAfter = s.activeTools > 0 ? STALE_TOOL_SECONDS : STALE_WORKING_SECONDS;
    if (s.state === State.WORKING && now - s.updatedAt >= staleAfter) {
        const next = {...s, quiet: {since: s.since, detail: s.detail}};
        setState(next, State.IDLE, now);
        next.detail = 'No activity reported';
        return next;
    }
    return s;
}

// The next event of a session that decay took for idle. The end of a tool that
// was running proves that it worked all along, so its result is still news.
// Anything else says nothing about the old turn: that one is over.
export function leaveQuiet(s, event) {
    if (!s?.quiet)
        return s;
    if ((event.kind === Kind.TOOL_END || event.kind === Kind.TOOL_ERROR) && s.activeTools > 0)
        return {...s, state: State.WORKING, since: s.quiet.since, detail: s.quiet.detail, quiet: null};
    return {...s, pending: {}, activeTools: 0, waitingKind: null, turnStartedAt: null, quiet: null};
}

// Whether the process of session s went on to session other. A shared process
// number alone proves nothing: two agents can report the same one. So other must
// have been opened there with clear or resume, and s must have been silent since.
// A session that asks something is never given up.
export const SWITCH_SILENCE_SECONDS = 60;
const LATE_SECONDS = 5; // the last hooks of s can finish after the switch

export function isLeftFor(s, other, now) {
    const at = other.switched;
    const cameBack = at && s.switched?.pid === at.pid && s.switched.ts >= at.ts;
    return Boolean(at) && !cameBack && s !== other && s.provider === other.provider && s.pid === at.pid &&
        s.state !== State.WAITING && Object.keys(s.pending).length === 0 &&
        !(s.state === State.WORKING && s.activeTools > 0) &&
        s.updatedAt <= at.ts + LATE_SECONDS && now - Math.max(s.updatedAt, at.ts) >= SWITCH_SILENCE_SECONDS;
}

export function aggregateProvider(sessions) {
    const live = sessions.filter(s => s.state !== State.ENDED);
    if (live.length === 0)
        return null;
    let top = live[0];
    for (const s of live) {
        const a = PRIORITY[s.state], b = PRIORITY[top.state];
        if (a > b || (a === b && s.updatedAt > top.updatedAt))
            top = s;
    }
    return {
        provider: top.provider,
        state: top.state,
        // Seen by the user (Dismiss): keep showing, stop asking for attention.
        acknowledged: live.every(s => s.acknowledged || s.state === State.WORKING || s.state === State.IDLE),
        // When the newest unseen attention began, or was repeated: a later one moves the icon again.
        attentionSince: Math.max(0, ...live.filter(s => !s.acknowledged &&
            (s.state === State.WAITING || s.state === State.COMPLETED || s.state === State.ERROR)).map(s => Math.max(s.since ?? 0, s.remindedAt ?? 0))),
        primary: top,
        count: live.length,
        working: live.filter(s => s.state === State.WORKING).length,
        sessions: live.slice().sort((x, y) => PRIORITY[y.state] - PRIORITY[x.state] || y.updatedAt - x.updatedAt),
    };
}

export function formatDuration(seconds) {
    const sec = Math.max(0, Math.round(seconds));
    if (sec < 60)
        return `${sec}s`;
    const m = Math.floor(sec / 60);
    if (m < 60)
        return `${m}m`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
}

export function formatAgo(seconds) {
    if (seconds < 10)
        return 'just now';
    return `${formatDuration(seconds)} ago`;
}

export const STATE_LABEL = {
    [State.IDLE]: 'Idle',
    [State.WORKING]: 'Working',
    [State.WAITING]: 'Waiting',
    [State.COMPLETED]: 'Completed',
    [State.ERROR]: 'Error',
    [State.ENDED]: 'Ended',
};
