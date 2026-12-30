// Provider registry: one entry per agent. A new agent needs an adapter plus an entry here.

import {logoOnPlate} from './core/markart.js';
import {namesOnly} from './core/presence.js';

// Claude Code titles its tab with a status glyph (a spinner while working, a
// star when idle), then the session title.
const CLAUDE_GLYPH = /^[✳✶✻✽✢·*◐-◓⠀-⣿]/;
const claudeTabText = title => (CLAUDE_GLYPH.test(title) ? title.replace(/^\S+\s*/, '') : null);

// OpenCode titles its tab "OC | <session title>", and cuts a title over 40
// characters to 37 and an ellipsis.
const opencodeTabText = title => /^OC\b\s*\|?\s*(.*)$/.exec(title)?.[1] ?? null;

// The tab names the session in full, or cut and then no other session as well.
const names = (title, tabText, session, others) => Boolean(session.title) &&
    (title.toLowerCase().includes(session.title.toLowerCase()) || namesOnly(tabText(title) ?? '', session, others));

function claudeTabScore(session, title, others) {
    if (!CLAUDE_GLYPH.test(title))
        return 0;
    if (names(title, claudeTabText, session, others))
        return 3;
    // A spinner means busy, the star means idle: prefer the tab whose glyph
    // agrees with the session state.
    const busy = !/^\u2733/.test(title);
    const sessionBusy = session.state === 'working' || session.state === 'waiting';
    return busy === sessionBusy ? 2 : 1;
}

function opencodeTabScore(session, title, others) {
    if (!/^OC\b/.test(title))
        return 0;
    if (names(title, opencodeTabText, session, others))
        return 3;
    return 1;
}

// clientComm: set for agents whose sessions live in a shared background server (OpenCode 2.x).
// The adapter PID is then the server, so a session counts as attached only while a client
// process with that comm runs in its directory.
// iconOnDark: the agent's own logo for a dark top bar, when the usual one is too dark for it.
// tabText(title): the session part of a terminal tab title, or null when the tab is not
// this agent's. Decides whether the user is already looking at the session.
// tabTitleScore(session, title, others): how well a terminal tab title matches the session
// (0 none, 1 right agent, 2 or more this session). others: the agent's other live sessions.
export const PROVIDERS = {
    'claude-code': {name: 'Claude Code', icon: 'claude-code.svg', tileClass: 'aimon-tile-claude', order: 0, clientComm: null, tabText: claudeTabText, tabTitleScore: claudeTabScore},
    'opencode': {name: 'OpenCode', icon: 'opencode.svg', iconOnDark: 'opencode-dark.svg', tileClass: 'aimon-tile-opencode', order: 1, clientComm: /^opencode$/, tabText: opencodeTabText, tabTitleScore: opencodeTabScore},
};

export function providerInfo(id) {
    return PROVIDERS[id] ?? {name: id, icon: null, tileClass: '', order: 99, clientComm: null, tabText: null, tabTitleScore: null};
}

// The score of a tab title among all live sessions, used to switch to the session's tab.
export function tabScore(session, title, live) {
    const others = live.filter(o => o.provider === session.provider && o.key !== session.key);
    return providerInfo(session.provider).tabTitleScore?.(session, title ?? '', others) ?? 0;
}

// The logo in a notification as SVG text, or null for an agent without one.
// read(name): the text of a file in icons/.
export function notificationLogo(provider, read) {
    const {icon} = providerInfo(provider);
    return icon ? logoOnPlate(read(icon)) : null;
}
