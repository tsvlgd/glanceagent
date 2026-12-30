// Presence decides whether a bounce or notification is redundant because the
// user is already looking at the session. Every unsure case must say false.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import {isWatching as watching, sameTitle, watchesSession} from '../../extension/glanceagent@mehfooj.dev/lib/core/presence.js';
import {providerInfo, tabScore} from '../../extension/glanceagent@mehfooj.dev/lib/providers.js';

const tabText = (provider, title) => providerInfo(provider).tabText?.(title) ?? null;
const isWatching = (s, focus) => watching(s, focus, providerInfo(s?.provider).tabText);

const claude = (extra = {}) => ({provider: 'claude-code', cwd: '/home/u/Dev/web-shop',
    projectDir: '/home/u/Dev/web-shop', title: 'Fix the login page', ...extra});
const term = (title, extra = {}) => ({title, owns: true, terminal: true, siblings: 2, ...extra});

test('tab text strips the agent prefix and rejects other programs', () => {
    assert.equal(tabText('claude-code', '✳ Add dark mode'), 'Add dark mode');
    assert.equal(tabText('claude-code', '◐ Fix the login page'), 'Fix the login page');
    assert.equal(tabText('claude-code', '⠋ Working on it'), 'Working on it');
    assert.equal(tabText('claude-code', 'Terminal'), null);
    assert.equal(tabText('claude-code', 'user@host: ~/Dev'), null);
    assert.equal(tabText('opencode', 'OC | Fix the parser'), 'Fix the parser');
    assert.equal(tabText('opencode', 'OCaml toplevel'), null);
    assert.equal(tabText('unknown-agent', 'anything'), null);
});

test('watching the session tab, idle or busy glyph', () => {
    assert.equal(isWatching(claude(), term('✳ Fix the login page')), true);
    assert.equal(isWatching(claude(), term('◐ Fix the login page')), true);
});

test('another Claude tab in the same terminal window is not watching', () => {
    // Two Claude tabs, same gnome-terminal process.
    assert.equal(isWatching(claude(), term('✳ Add dark mode')), false);
});

test('a shell tab or another app is not watching', () => {
    assert.equal(isWatching(claude(), term('Terminal')), false);
    assert.equal(isWatching(claude(), term('✳ Fix the login page', {owns: false})), false);
    assert.equal(isWatching(claude(), null), false);
});

test('without a title, sure only when the agent runs in one tab', () => {
    const s = claude({title: ''});
    assert.equal(isWatching(s, term('✳ Whatever', {siblings: 1})), true);
    assert.equal(isWatching(s, term('✳ Whatever', {siblings: 2})), false);
});

test('an editor window counts when its title names the project', () => {
    const code = t => ({title: t, owns: true, terminal: false, siblings: 3});
    assert.equal(isWatching(claude(), code('model.js - web-shop - Visual Studio Code')), true);
    assert.equal(isWatching(claude(), code('index.ts - other-project - Visual Studio Code')), false);
    assert.equal(isWatching(claude({cwd: '', projectDir: ''}), code('x - Visual Studio Code')), false);
});

test('clamped titles match by prefix, otherwise exact', () => {
    assert.equal(sameTitle('A very long session title that goes on', 'A very long session…'), true);
    assert.equal(sameTitle('Fix the login page', 'Fix the login'), false);
    assert.equal(sameTitle('  fix  the Login ', 'Fix the login'), true);
    assert.equal(sameTitle('', 'x'), false);
});

// As OpenCode does it: over 40 characters, 37 and an ellipsis.
const LONG = 'React Router TanStack Start Next.js comparison';
const cut = title => `${title.slice(0, 37)}…`;

test('a title the tab cut matches by its prefix', () => {
    assert.equal(sameTitle(cut(LONG), LONG), true);
    assert.equal(sameTitle(cut(LONG), 'React Router TanStack Start with Remix, a comparison'), false);
    // cut on both sides, at different lengths
    const longer = `${LONG} for a shop with many pages and a slow network`;
    assert.equal(sameTitle(cut(longer), `${longer.slice(0, 60)}…`), true);
    // too little left to prove anything, on either side
    assert.equal(sameTitle('React…', LONG), false);
    assert.equal(sameTitle(LONG, 'React…'), false);
    assert.equal(sameTitle('…', LONG), false);
    assert.equal(sameTitle('Loading…', 'Loading…'), true);
});

test('the tab with the cut title is watched, unless another session fits it too', () => {
    const s = {provider: 'opencode', cwd: '/p', title: LONG};
    const {tabText: text} = providerInfo('opencode');
    const other = {provider: 'opencode', title: 'React Router TanStack Start Next.js criticism'};
    const unrelated = {provider: 'opencode', title: 'Fix the parser'};
    const detached = {owns: false, detached: true, siblings: 0};
    assert.equal(cut(other.title), cut(LONG));
    for (const extra of [{}, detached]) {
        const focus = term(`OC | ${cut(LONG)}`, extra);
        assert.equal(watching(s, focus, text), true);
        assert.equal(watching(s, focus, text, [unrelated]), true);
        assert.equal(watching(s, focus, text, [unrelated, other]), false);
        // the tab may be the one of a session whose title is not known
        assert.equal(watching(s, focus, text, [unrelated, {provider: 'opencode', title: ''}]), false);
    }
    // a full title is proof enough
    assert.equal(watching(s, term(`OC | ${LONG}`), text, [other, {provider: 'opencode', title: ''}]), true);
});

test('the other live sessions of the same agent are taken into account', () => {
    const s = {key: 'a', provider: 'opencode', cwd: '/p', title: LONG, pid: 1};
    const alike = {...s, key: 'b', title: 'React Router TanStack Start Next.js criticism', pid: 2};
    let asked;
    const by = {tabPid: o => o.pid, tabText: providerInfo('opencode').tabText,
        focusInfo: (...args) => {
            asked = args;
            return term(`OC | ${cut(LONG)}`);
        }};
    assert.equal(watchesSession(s, [s, {...alike, provider: 'claude-code'}], by), true);
    assert.deepEqual(asked, [1, [1]]);
    assert.equal(watchesSession(s, [s, alike], by), false);
    assert.deepEqual(asked, [1, [1, 2]]);
});

test('the search for the session tab knows a cut title', () => {
    const s = {key: 'a', title: LONG, state: 'working'};
    const score = (provider, session, title, ...others) =>
        tabScore({...session, provider}, title, [{...session, provider}, ...others]);
    assert.equal(score('opencode', s, `OC | ${cut(LONG)}`), 3);
    assert.equal(score('opencode', s, 'OC | React Router TanStack Start with Remix…'), 1);
    assert.equal(score('opencode', s, 'OC | React…'), 1);
    assert.equal(score('opencode', s, 'OpenCode'), 0);
    // the star says idle, so without the title this would be another session
    assert.equal(score('claude-code', s, `✳ ${cut(LONG)}`), 3);
    assert.equal(score('claude-code', s, '✳ Add dark mode'), 1);
    // another session fits it too: not sure, the search goes on and ends where it began
    const alike = {key: 'b', title: 'React Router TanStack Start Next.js criticism'};
    assert.equal(score('opencode', s, `OC | ${cut(LONG)}`, {...alike, provider: 'opencode'}), 1);
    assert.equal(score('claude-code', s, `✳ ${cut(LONG)}`, {...alike, provider: 'claude-code'}), 1);
    assert.equal(score('opencode', s, `OC | ${LONG}`, {...alike, provider: 'opencode'}), 3);
    // of another agent, or without a known title: no reason to give up
    assert.equal(score('opencode', s, `OC | ${cut(LONG)}`, {...alike, provider: 'claude-code'}, {key: 'c', title: '', provider: 'opencode'}), 3);
});

test('opencode tab matches by its session title', () => {
    const s = {provider: 'opencode', cwd: '/p', title: 'Fix the parser'};
    assert.equal(isWatching(s, term('OC | Fix the parser')), true);
    assert.equal(isWatching(s, term('OC | Something else')), false);
});

test('a detached session is watched only when the tab title matches exactly', () => {
    // Claude Code's client can run under a helper that systemd adopted, so no
    // window is an ancestor. Here the user sits on that tab.
    const det = (title, extra = {}) => ({title, owns: false, detached: true, terminal: true, siblings: 0, ...extra});
    assert.equal(isWatching(claude(), det('◐ Fix the login page')), true);
    assert.equal(isWatching(claude(), det('✳ Fix the login page')), true);
    // another tab, a shell, no session title, or a non terminal window: not sure
    assert.equal(isWatching(claude(), det('✳ Add dark mode')), false);
    assert.equal(isWatching(claude(), det('Terminal')), false);
    assert.equal(isWatching(claude({title: ''}), det('✳ Fix the login page')), false);
    assert.equal(isWatching(claude(), det('✳ Fix the login page', {terminal: false})), false);
    // a session owned by a different window is never rescued by its title
    assert.equal(isWatching(claude(), {title: '✳ Fix the login page', owns: false, detached: false, terminal: true}), false);
});

test('the core knows no agent by name', () => {
    const dir = new URL('../../extension/glanceagent@mehfooj.dev/lib/core/', import.meta.url);
    for (const file of fs.readdirSync(dir))
        assert.doesNotMatch(fs.readFileSync(new URL(file, dir), 'utf8'), /claude|opencode/i, file);
});
