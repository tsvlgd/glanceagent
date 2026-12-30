// Presence: is the user already looking at this session? Then a bounce or a
// notification only repeats what is on screen. Pure, so Node tests cover it.
//
// The shell side (lib/windows.js) describes the focused window as:
//   title     the window title; for a terminal, the active tab's title
//   owns      the window's process is an ancestor of the session's process
//   detached  the session's process has no window process above it at all
//             (an agent can start its terminal client from a helper that
//             systemd adopted), so ownership cannot be proven either way
//   terminal  the window is a terminal, so its title names the active tab
//   siblings  live sessions of the same agent owned by that window's process
//
// Every unsure case answers false: notifying once too often is better than
// hiding a question the user never saw.

const norm = s => s.replace(/\s+/g, ' ').trim().toLowerCase();

// Real cuts leave far more than this. A shorter rest could be any session.
const MIN_CUT = 16;
const isCut = s => s.trimEnd().endsWith('…');

// Exact match, except that a long title may be cut with an ellipsis: by the
// adapter, by the agent in its tab, or by both. Then what is left must agree.
export function sameTitle(tab, title) {
    const a = norm(tab), b = norm(title);
    if (!a || !b)
        return false;
    if (a === b)
        return true;
    const cutA = isCut(a), cutB = isCut(b);
    const restA = cutA ? a.slice(0, -1).trimEnd() : a;
    const restB = cutB ? b.slice(0, -1).trimEnd() : b;
    return (cutA && restA.length >= MIN_CUT && restB.startsWith(restA)) ||
        (cutB && restB.length >= MIN_CUT && restA.startsWith(restB));
}

// Does the tab name this session and no other? A cut title fits every session
// that starts the same way, so it proves nothing when another one fits it too.
export function namesOnly(tab, session, others) {
    if (!sameTitle(tab, session.title))
        return false;
    return !(isCut(tab) || isCut(session.title)) || !others.some(o => sameTitle(tab, o.title ?? ''));
}

// The same, but sure enough to stay quiet: behind a cut title there may also be
// a session whose title is not known.
function showsSession(tab, session, others) {
    return namesOnly(tab, session, others) &&
        (!(isCut(tab) || isCut(session.title)) || others.every(o => o.title));
}

function basename(path) {
    return (path ?? '').replace(/\/+$/, '').split('/').pop() ?? '';
}

// tabText(title): the session part of a tab title, or null when the tab is not
// this agent's. Each agent brings its own (lib/providers.js).
// others: the other live sessions of the same agent.
export function isWatching(session, focus, tabText, others = []) {
    if (!session || !focus || !tabText)
        return false;
    if (focus.detached && !focus.owns) {
        // Only the tab title proves the user is on this session.
        if (!focus.terminal || !session.title)
            return false;
        const t = tabText((focus.title ?? '').trim());
        return t !== null && showsSession(t, session, others);
    }
    if (!focus.owns)
        return false;
    if (!focus.terminal) {
        // An editor such as VS Code: one window per project, and the window
        // title names the project folder.
        const project = basename(session.projectDir || session.cwd);
        return project.length > 0 && norm(focus.title ?? '').includes(project.toLowerCase());
    }
    const tab = tabText((focus.title ?? '').trim());
    if (tab === null)
        return false; // the active tab runs something else
    if (session.title)
        return showsSession(tab, session, others);
    // No title to tell tabs apart: sure only when this agent runs in one tab.
    return (focus.siblings ?? 0) <= 1;
}

// isWatching with what it needs taken from the live sessions of every agent.
// tabPid(session): the process in the session's tab. focusInfo(pid, peerPids):
// the focused window, see above.
export function watchesSession(session, live, {tabPid, focusInfo, tabText}) {
    const peers = live.filter(o => o.provider === session.provider);
    return isWatching(session, focusInfo(tabPid(session), peers.map(tabPid)), tabText,
        peers.filter(o => o.key !== session.key));
}
