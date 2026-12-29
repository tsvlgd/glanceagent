import {test} from 'node:test';
import assert from 'node:assert/strict';
import {versionMismatch} from '../../extension/glanceagent@mehfooj.dev/lib/core/model.js';
import {UnreadableQuestions} from '../../extension/glanceagent@mehfooj.dev/lib/core/unreadable.js';

const from = (kind, extra = {}) => versionMismatch({v: 2, provider: 'claude-code', session: 's1', kind, ...extra});

test('every new question counts, a reminder of a known one does not', () => {
    const q = new UnreadableQuestions();
    assert.equal(q.see(from('prompt')), false);
    assert.equal(q.waiting('claude-code'), null);
    assert.equal(q.see(from('permission')), true);
    assert.equal(q.see(from('permission', {notice: true})), false);
    assert.equal(q.see(from('permission')), true, 'its answer may have gone unnoticed');
    assert.equal(q.see(from('input_needed', {session: 's2', notice: true})), true, 'the only word of this one');
    assert.equal(q.waiting('claude-code'), 'input_needed', 'the newest');
    assert.equal(q.waiting('opencode'), null);
});

test('a question waits until its own agent moves on', () => {
    for (const [ask, other, own] of [
        [{}, {session: 's2', kind: 'tool_end'}, {kind: 'tool_end'}],
        [{}, {agent: 'sub', kind: 'tool_end'}, {kind: 'turn_complete'}],
        [{}, {kind: 'idle_hint'}, {kind: 'turn_interrupted'}],
        [{request: 'r1'}, {request: 'r2', kind: 'permission_resolved'}, {request: 'r1', kind: 'permission_resolved'}],
        [{agent: 'sub'}, {kind: 'tool_end'}, {agent: 'sub', kind: 'tool_start'}],
        [{agent: 'sub', request: 'r1'}, {kind: 'turn_complete'}, {kind: 'session_end'}],
    ]) {
        const q = new UnreadableQuestions(), name = JSON.stringify([ask, other, own]);
        q.see(from('permission', ask));
        q.see(from(other.kind, other));
        assert.equal(q.waiting('claude-code'), 'permission', name);
        q.see(from(own.kind, own));
        assert.equal(q.waiting('claude-code'), null, name);
    }
});

test('of two questions, the other one still waits', () => {
    const q = new UnreadableQuestions();
    q.see(from('permission', {session: 's1'}));
    q.see(from('input_needed', {session: 's2'}));
    q.see(from('tool_end', {session: 's2'}));
    assert.equal(q.waiting('claude-code'), 'permission');
});
