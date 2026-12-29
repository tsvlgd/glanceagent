// Contract test: cases the recordings of conformance.test.js do not hold. Runs
// the Claude hook as a subprocess and the OpenCode writer in process, both into
// a temporary spool directory.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {SessionStore} from '../../extension/glanceagent@mehfooj.dev/lib/core/store.js';
import {mapEvent, createTracker, createWriter} from '../../adapters/opencode/glanceagent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, 'adapters/claude-code/glanceagent_hook.py');

function replay(dir) {
    const store = new SessionStore();
    for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')))
        for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean))
            assert.ok(store.ingestLine(line), `rejected line from ${f}: ${line}`);
    return store;
}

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

// An install from before SubagentStop was registered: nothing reports the refusal
// of a subagent's approval, but the next end of a main turn does not list it.
test('claude: a refused subagent does not ask forever when SubagentStop is not registered', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimon-'));
    const {steps} = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/claude-code-2.1.358.json'), 'utf8'));
    const seen = [];
    for (const {session, event} of steps.filter(s => s.session === 'session-3' && s.event.hook_event_name !== 'SubagentStop')) {
        execFileSync('python3', [HOOK], {input: JSON.stringify(event), env: {...process.env, AIMON_SPOOL_DIR: dir}});
        if (event.hook_event_name === 'Stop')
            seen.push([event.background_tasks.length, replay(dir).get(`claude-code:${session}`).state]);
    }
    assert.deepEqual(seen, [[1, 'waiting'], [0, 'completed'], [1, 'waiting'], [0, 'completed'], [0, 'completed']]);
    fs.rmSync(dir, {recursive: true});
});
