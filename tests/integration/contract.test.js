// Contract test: real adapter output must be accepted by the extension store
// and drive the expected states. Runs the Claude hook as a subprocess and the
// OpenCode writer in process, both into a temporary spool directory.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {SessionStore} from '../../extension/glanceagent@mehfooj.dev/lib/core/store.js';
import {mapEvent, createTracker, createWriter} from '../../adapters/opencode/ai-activity-monitor.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, 'adapters/claude-code/aimon_hook.py');

function replay(dir) {
    const store = new SessionStore();
    for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')))
        for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean))
            assert.ok(store.ingestLine(line), `rejected line from ${f}: ${line}`);
    return store;
}

test('claude hook output drives the store through a full turn with approval', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimon-'));
    const send = (name, extra = {}) => execFileSync('python3', [HOOK], {
        input: JSON.stringify({session_id: 'cc-1', cwd: '/w/demo', hook_event_name: name, ...extra}),
        env: {...process.env, AIMON_SPOOL_DIR: dir},
    });
    send('SessionStart', {source: 'startup'});
    send('UserPromptSubmit', {prompt: 'refactor'});
    send('PreToolUse', {tool_name: 'Bash', tool_input: {command: 'npm test'}});
    let s = replay(dir).get('claude-code:cc-1');
    assert.equal(s.state, 'working');
    assert.equal(s.detail, 'Running npm test');
    assert.ok(s.pid > 1, 'agent pid recorded');
    send('PermissionRequest', {tool_name: 'Bash', tool_input: {command: 'git push'}});
    assert.equal(replay(dir).get('claude-code:cc-1').state, 'waiting');
    send('PostToolUse', {tool_name: 'Bash'});
    send('Stop');
    s = replay(dir).get('claude-code:cc-1');
    assert.equal(s.state, 'completed');
    send('SessionEnd', {reason: 'prompt_input_exit'});
    assert.equal(replay(dir).byProvider().size, 0);
    fs.rmSync(dir, {recursive: true});
});

test('opencode writer output is accepted by the store', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimon-'));
    const tr = createTracker();
    let t = 1000;
    const write = createWriter({dir, pid: 4321, term: {screen: '/org/gnome/Terminal/screen/x'}, now: () => (t += 1)});
    const feed = e => mapEvent(e, tr).forEach(p => write(p));
    feed({type: 'session.created', data: {sessionID: 'ses_9', location: {directory: '/w/oc'}}});
    feed({type: 'session.execution.started', data: {sessionID: 'ses_9'}});
    feed({type: 'session.tool.called', data: {sessionID: 'ses_9', id: 'c', input: {}}});
    const s = replay(dir).get('opencode:ses_9');
    assert.equal(s.state, 'working');
    assert.equal(s.pid, 4321);
    assert.equal(s.cwd, '/w/oc');
    feed({type: 'permission.asked', data: {sessionID: 'ses_9', permission: 'edit'}});
    assert.equal(replay(dir).get('opencode:ses_9').state, 'waiting');
    feed({type: 'permission.replied', data: {sessionID: 'ses_9'}});
    feed({type: 'permission.asked', data: {id: 'per_1', sessionID: 'ses_9', action: 'edit', source: {id: 'call_1'}}});
    feed({type: 'session.tool.success', data: {sessionID: 'ses_9', id: 'call_2'}});
    assert.equal(replay(dir).get('opencode:ses_9').state, 'waiting', 'the request id reaches the spool');
    feed({type: 'session.execution.succeeded', data: {sessionID: 'ses_9'}});
    assert.equal(replay(dir).get('opencode:ses_9').state, 'completed');
    const mode = fs.statSync(path.join(dir, fs.readdirSync(dir)[0])).mode & 0o777;
    assert.equal(mode, 0o600);
    fs.rmSync(dir, {recursive: true});
});

// Feeds captured OpenCode events through the real mapper and store, and after
// each one compares what is shown with the approvals that are really open.
function replayCaptured(name) {
    const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/opencode-2.3.0.json'), 'utf8'))[name];
    const root = `opencode:${events[0].data.sessionID}`;
    const store = new SessionStore();
    const tr = createTracker();
    const open = new Set();
    const states = [];
    let ts = 1000;
    for (const e of events) {
        ts += 1;
        for (const p of mapEvent(e, tr))
            store.ingestLine(JSON.stringify({v: 1, ts, provider: 'opencode', ...p}));
        if (e.type === 'permission.asked')
            open.add(e.data.id);
        if (e.type === 'permission.replied')
            open.delete(e.data.requestID);
        const s = store.get(root);
        states.push(s.state);
        if (open.size)
            assert.equal(s.state, 'waiting', `${open.size} approval open after ${e.type}, shown as ${s.state} "${s.detail}"`);
    }
    return {states, last: store.get(root)};
}

test('opencode: answering one of two approvals keeps the other one waiting', () => {
    const {states, last} = replayCaptured('twoParallelApprovals');
    assert.ok(states.includes('waiting'));
    assert.equal(last.state, 'completed');
});

test('opencode: a subagent waiting for approval outlives the main turn', () => {
    const {states, last} = replayCaptured('backgroundSubagent');
    assert.ok(states.includes('waiting'));
    assert.equal(last.state, 'completed');
});

// The event order of a real Claude Code 2.1.351 session: a question
// also asks for permission, and seconds later a notice says only that something waits.
test('claude: a question and an approval keep their text until they are answered', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimon-'));
    const send = (name, extra = {}) => {
        execFileSync('python3', [HOOK], {
            input: JSON.stringify({session_id: 'cc-2', cwd: '/w/demo', hook_event_name: name, ...extra}),
            env: {...process.env, AIMON_SPOOL_DIR: dir},
        });
        return replay(dir).get('claude-code:cc-2');
    };
    const notice = {notification_type: 'permission_prompt', message: 'Claude needs your permission'};
    const shows = (s, kind, detail) => assert.deepEqual([s.state, s.waitingKind, s.detail], ['waiting', kind, detail]);
    send('SessionStart', {source: 'startup'});
    send('UserPromptSubmit', {prompt: 'plan a trip'});

    const ask = {tool_name: 'AskUserQuestion', tool_input: {questions: [{question: 'Which snack for the trip?'}]}};
    shows(send('PreToolUse', ask), 'input', 'Which snack for the trip?');
    shows(send('PermissionRequest', ask), 'input', 'Which snack for the trip?');
    shows(send('Notification', notice), 'input', 'Which snack for the trip?');
    assert.equal(send('PostToolUse', {tool_name: 'AskUserQuestion'}).state, 'working');

    const run = {tool_name: 'Bash', tool_input: {command: 'echo "snack chosen" > snack.txt', description: 'Write the snack note to a file'}};
    const text = 'Approve: Write the snack note to a file · echo "snack chosen" > snack.txt';
    send('PreToolUse', run);
    shows(send('PermissionRequest', run), 'approval', text);
    const s = send('Notification', notice);
    shows(s, 'approval', text);
    assert.deepEqual(s.recent.filter(r => r.level === 'attention').map(r => r.text), ['Which snack for the trip?', text], 'the log names each once');
    assert.equal(send('PostToolUse', {tool_name: 'Bash'}).state, 'working');

    // A notice that arrives after the answer asks for nothing.
    assert.equal(send('Notification', notice).state, 'working');
    // Alone, while a tool waits, it still asks for the user.
    send('PreToolUse', run);
    shows(send('Notification', notice), 'approval', 'Claude needs your permission');
    fs.rmSync(dir, {recursive: true});
});
