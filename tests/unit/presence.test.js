// Presence decides whether a bounce or notification is redundant because the
// user is already looking at the session. Every unsure case must say false.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import {isWatching as watching, sameTitle} from '../../extension/glanceagent@mehfooj.dev/lib/core/presence.js';
import {providerInfo} from '../../extension/glanceagent@mehfooj.dev/lib/providers.js';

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
