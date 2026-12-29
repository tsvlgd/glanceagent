import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mapEvent, createTracker, createRegistry, createWriter, oneLine, commandLine} from '../../adapters/opencode/glanceagent.js';

const kinds = (events, tr = createTracker()) => events.flatMap(e => mapEvent(e, tr)).map(p => `${p.session}:${p.kind}`);

test('observed v2 turn sequence maps to prompt, activity, tool, complete', () => {
    const sid = 'ses_1';
    const seq = [
        {type: 'session.inbox.enqueued', data: {sessionID: sid, item: {payload: {text: 'say hello'}}}},
        {type: 'session.execution.started', data: {sessionID: sid}},
        {type: 'session.step.started', data: {sessionID: sid}},
        {type: 'session.text.started', data: {sessionID: sid}},
        {type: 'session.text.delta', data: {sessionID: sid, delta: 'h'}},
        {type: 'session.tool.input.started', data: {sessionID: sid, id: 'c1', name: 'bash'}},
        {type: 'session.tool.called', data: {sessionID: sid, id: 'c1', input: {command: 'npm test'}}},
        {type: 'session.tool.success', data: {sessionID: sid, id: 'c1'}},
        {type: 'session.execution.succeeded', data: {sessionID: sid}},
    ];
    assert.deepEqual(kinds(seq), [
        'ses_1:session_start', 'ses_1:prompt', 'ses_1:activity', 'ses_1:tool_start', 'ses_1:tool_end', 'ses_1:turn_complete',
    ]);
});

test('tool name comes from input.started and detail is descriptive', () => {
    const tr = createTracker();
    mapEvent({type: 'session.tool.input.started', data: {sessionID: 's', id: 'c', name: 'bash'}}, tr);
    const [, p] = mapEvent({type: 'session.tool.called', data: {sessionID: 's', id: 'c', input: {command: 'npm run build'}}}, tr);
    assert.equal(p.tool, 'bash');
    assert.equal(p.detail, 'Running npm run build');
});

test('deltas are ignored and repeated activity is not re-emitted', () => {
    const tr = createTracker();
    const out = kinds([
        {type: 'session.step.started', data: {sessionID: 's'}},
        {type: 'session.reasoning.delta', data: {sessionID: 's'}},
        {type: 'session.step.started', data: {sessionID: 's'}},
        {type: 'session.text.started', data: {sessionID: 's'}},
    ], tr);
    assert.deepEqual(out, ['s:session_start', 's:activity']);
});

test('subagent child sessions report on the root and never complete it', () => {
    const tr = createTracker();
    const out = kinds([
        {type: 'session.created', data: {sessionID: 'root'}},
        {type: 'session.created', data: {sessionID: 'child', parentID: 'root'}},
        {type: 'session.tool.called', data: {sessionID: 'child', id: 'x', input: {}}},
        {type: 'session.execution.succeeded', data: {sessionID: 'child'}},
    ], tr);
    assert.deepEqual(out, ['root:session_start', 'root:tool_start']);
});

test('permission asked and replied, interrupt, failure', () => {
    assert.deepEqual(kinds([
        {type: 'permission.asked', data: {sessionID: 's', permission: 'bash', patterns: ['rm -rf build']}},
        {type: 'permission.replied', data: {sessionID: 's', reply: 'once'}},
        {type: 'session.execution.interrupted', data: {sessionID: 's', reason: 'user'}},
        {type: 'session.execution.failed', data: {sessionID: 's', error: {message: 'overloaded'}}},
    ]), ['s:session_start', 's:permission', 's:permission_resolved', 's:turn_interrupted', 's:turn_error']);
});

// Payloads below were captured from OpenCode 2.3.0 through the plugin event stream.
const asked = (action, resources, extra = {}) => ({type: 'permission.asked', data: {id: 'per_1', sessionID: 's', action, resources,
    source: {type: 'tool', messageID: 'msg_1', id: 'call_1'}, ...extra}});
const question = {id: 'frm_1', sessionID: 's', title: 'Questions', metadata: {kind: 'question', tool: {messageID: 'msg_1', id: 'call_1'}},
    fields: [{key: 'q0', title: 'Color', description: 'Which color should the button be?', type: 'string', custom: true,
        options: [{value: 'Blue', label: 'Blue', description: 'Calm'}]}]};

test('approval text names the action and resource, with 2.x and older field names', () => {
    const detail = e => mapEvent(e, createTracker()).at(-1).detail;
    assert.equal(detail(asked('edit', ['note.txt'], {save: ['*'], metadata: {files: [{file: 'note.txt', patch: '+hello'}]}})), 'Approve: edit note.txt');
    assert.equal(detail(asked('shell', ['echo probe-ok', 'ls -la'], {save: ['echo *', 'ls *']})), 'Approve: shell echo probe-ok (+1 more)');
    assert.equal(detail(asked('shell', ['cat > out.txt <<EOF\nsecret line\nEOF'])), 'Approve: shell cat > out.txt <<EOF');
    assert.equal(detail(asked('question', ['*'])), 'Approve: question');
    assert.equal(detail(asked('shell', [`deploy --token=${'x'.repeat(200)}`, 'ls'])), 'Approve: shell deploy --[redacted] (+1 more)');
    assert.equal(detail({type: 'permission.asked', data: {sessionID: 's', permission: 'bash', patterns: ['rm -rf build']}}), 'Approve: bash rm -rf build');
    assert.equal(detail({type: 'permission.asked', data: {sessionID: 's'}}), 'Approve: tool use');
    assert.equal(detail({type: 'permission.asked', data: {sessionID: 's', action: 'edit', resources: 'oops'}}), 'Approve: edit');
});

test('a question form waits for input until it is answered or dismissed', () => {
    for (const end of ['form.replied', 'form.cancelled']) {
        const tr = createTracker();
        const ask = mapEvent({type: 'form.created', location: {directory: '/w'}, data: {form: question}}, tr).at(-1);
        assert.deepEqual(ask, {session: 's', kind: 'input_needed', cwd: '/w', detail: 'Which color should the button be?', request: 'call_1'});
        assert.deepEqual(kinds([{type: end, data: {id: 'frm_1', sessionID: 's'}}], tr), ['s:permission_resolved']);
    }
});

test('a question behind an approval rule waits again after the approval', () => {
    assert.deepEqual(kinds([
        {type: 'session.tool.input.started', data: {sessionID: 's', id: 'call_1', name: 'question'}},
        {type: 'session.tool.called', data: {sessionID: 's', id: 'call_1', input: {questions: [{question: 'Which color should the button be?'}]}}},
        asked('question', ['*']),
        {type: 'permission.replied', data: {sessionID: 's', requestID: 'per_1', reply: 'once'}},
        {type: 'form.created', data: {form: question}},
        {type: 'form.replied', data: {id: 'frm_1', sessionID: 's', answer: {q0: 'Blue'}}},
        {type: 'session.tool.success', data: {sessionID: 's', id: 'call_1'}},
    ]), ['s:session_start', 's:input_needed', 's:permission', 's:permission_resolved', 's:input_needed', 's:permission_resolved', 's:tool_end']);
});

test('forms: title when there is no question, child reports on root, global and malformed are safe', () => {
    const tr = createTracker();
    const form = f => mapEvent({type: 'form.created', data: {form: f}}, tr);
    assert.equal(form({id: 'frm_2', sessionID: 's', title: 'Release details', fields: [{key: 'v', type: 'string', title: 'Version'}]}).at(-1).detail, 'Release details');
    assert.equal(form({id: 'frm_3', sessionID: 's', metadata: {kind: 'question'}}).at(-1).detail, 'Question for you');
    mapEvent({type: 'session.created', data: {sessionID: 'kid', parentID: 'root'}}, tr);
    const child = form({...question, sessionID: 'kid'}).at(-1);
    assert.equal(child.session, 'root');
    assert.equal(child.agent, 'kid');
    assert.deepEqual(form({...question, sessionID: 'global'}), []);
    assert.deepEqual(mapEvent({type: 'form.replied', data: {id: 'frm_4', sessionID: 'global', answer: {}}}, tr), []);
    assert.deepEqual(mapEvent({type: 'form.created', data: {}}, tr), []);
});

test('shutdown ends every announced session', () => {
    const tr = createTracker();
    kinds([{type: 'session.viewed', data: {sessionID: 'a'}}, {type: 'session.created', data: {sessionID: 'b'}}], tr);
    const out = mapEvent({type: 'location.shutdown', data: {}}, tr).map(p => `${p.session}:${p.kind}`);
    assert.deepEqual(out.sort(), ['a:session_end', 'b:session_end']);
});

test('legacy properties envelope and junk are tolerated', () => {
    assert.deepEqual(kinds([{type: 'session.idle', properties: {}}, null, {}, {type: 1}]), []);
    assert.equal(oneLine('Authorization: Bearer abc123'), '[redacted]');
});

test('question tool means waiting for input; home is shortened', async () => {
    const os = await import('node:os');
    const tr = createTracker();
    mapEvent({type: 'session.tool.input.started', data: {sessionID: 's', id: 'q', name: 'question'}}, tr);
    const out = mapEvent({type: 'session.tool.called', data: {sessionID: 's', id: 'q', input: {questions: [{question: 'Proceed?'}]}}}, tr);
    assert.equal(out.at(-1).kind, 'input_needed');
    assert.equal(out.at(-1).detail, 'Proceed?');
    assert.equal(oneLine(`cd ${os.homedir()}/Dev`), 'cd ~/Dev');
});

test('each session keeps its own directory; events without location never borrow another', () => {
    const tr = createTracker();
    mapEvent({type: 'session.created', data: {sessionID: 'a', location: {directory: '/w/a'}}}, tr);
    mapEvent({type: 'session.created', data: {sessionID: 'b', location: {directory: '/w/b'}}}, tr);
    const [pa] = mapEvent({type: 'session.execution.started', data: {sessionID: 'a'}}, tr);
    const [pb] = mapEvent({type: 'session.execution.started', data: {sessionID: 'b'}}, tr);
    assert.equal(pa.cwd, '/w/a');
    assert.equal(pb.cwd, '/w/b');
    const [unknown] = mapEvent({type: 'session.viewed', data: {sessionID: 'c'}}, tr);
    assert.equal(unknown.cwd, '');
});

test('location shutdown ends only the sessions in that location', () => {
    const tr = createTracker();
    mapEvent({type: 'session.created', data: {sessionID: 'a', location: {directory: '/p/a'}}}, tr);
    mapEvent({type: 'session.created', data: {sessionID: 'b', location: {directory: '/p/b'}}}, tr);
    const out = mapEvent({type: 'location.shutdown', data: {}, location: {directory: '/p/a'}}, tr);
    assert.deepEqual(out.map(p => `${p.session}:${p.kind}`), ['a:session_end']);
    assert.ok(tr.announced.has('b'));
});

test('registry: one writer, handover on dispose, final dispose ends sessions', async () => {
    const written = [];
    const queues = [];
    // Fake ctx whose event bus yields events pushed into its queue until aborted.
    const fakeCtx = () => {
        const q = {items: [], wake: null};
        queues.push(q);
        return {event: {subscribe: ({signal}) => ({
            async *[Symbol.asyncIterator]() {
                while (!signal.aborted) {
                    if (q.items.length)
                        yield q.items.shift();
                    else
                        await new Promise(r => { q.wake = r; signal.addEventListener('abort', r, {once: true}); });
                }
            },
        })}};
    };
    const push = (i, e) => { queues[i].items.push(e); queues[i].wake?.(); };
    const tick = () => new Promise(r => setTimeout(r, 5));
    const reg = createRegistry({writer: p => written.push(`${p.session}:${p.kind}`)});
    const disposeA = reg.add(fakeCtx());
    reg.add(fakeCtx());
    push(0, {type: 'session.created', data: {sessionID: 's', location: {directory: '/p'}}});
    push(1, {type: 'session.created', data: {sessionID: 's', location: {directory: '/p'}}});
    await tick();
    assert.deepEqual(written, ['s:session_start'], 'only the active instance writes');
    disposeA();
    push(1, {type: 'session.execution.started', data: {sessionID: 's'}});
    await tick();
    assert.deepEqual(written, ['s:session_start', 's:prompt'], 'the survivor took over');
    reg.remove(reg.instances[0]);
    assert.deepEqual(written.at(-1), 's:session_end');
});

test('earlier and current plugin file in one server: every event once, in the current folder', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glanceagent-'));
    const [home, run] = [path.join(root, 'home'), path.join(root, 'run')];
    execFileSync('python3', ['-B', fileURLToPath(new URL('../e2e/old_layout.py', import.meta.url)), home, run, path.join(home, '.claude/settings.json')]);
    const plugins = path.join(home, '.config/opencode/plugins');
    fs.copyFileSync(new URL('../../adapters/opencode/glanceagent.js', import.meta.url), path.join(plugins, 'glanceagent.js'));
    fs.writeFileSync(path.join(plugins, 'package.json'), '{"type": "module"}');
    const env = {runtime: process.env.XDG_RUNTIME_DIR, spool: process.env.AIMON_SPOOL_DIR};
    const key = Symbol.for('ai-activity-monitor.registry');
    t.after(() => {
        delete globalThis[key];
        for (const [name, value] of [['XDG_RUNTIME_DIR', env.runtime], ['AIMON_SPOOL_DIR', env.spool]]) {
            if (value === undefined)
                delete process.env[name];
            else
                process.env[name] = value;
        }
        fs.rmSync(root, {recursive: true});
    });
    delete process.env.AIMON_SPOOL_DIR;
    for (const order of [['ai-activity-monitor.js', 'glanceagent.js'], ['glanceagent.js', 'ai-activity-monitor.js']]) {
        delete globalThis[key];
        const name = order[0].slice(0, 2);
        process.env.XDG_RUNTIME_DIR = path.join(run, name);
        const event = {type: 'session.created', data: {sessionID: 's', location: {directory: '/p'}}};
        const ctx = {event: {subscribe: () => ({async *[Symbol.asyncIterator]() {
            await new Promise(r => setTimeout(r, 20)); // until both are loaded
            yield event;
        }})}};
        const disposers = [];
        for (const file of order)
            disposers.push(await (await import(`${pathToFileURL(path.join(plugins, file))}?${name}`)).default.setup(ctx));
        await new Promise(r => setTimeout(r, 60));
        assert.deepEqual(fs.readdirSync(process.env.XDG_RUNTIME_DIR), ['glanceagent'], order.join(', '));
        const lines = fs.readFileSync(path.join(process.env.XDG_RUNTIME_DIR, 'glanceagent/spool/opencode--s.jsonl'), 'utf8').trim().split('\n');
        assert.equal(lines.length, 1);
        disposers.forEach(dispose => dispose());
    }
});

test('redaction shares vectors with the Claude adapter', async () => {
    const fs = await import('node:fs');
    const v = JSON.parse(fs.readFileSync(new URL('../redaction_vectors.json', import.meta.url)));
    for (const [text, secret] of v.leaks)
        assert.ok(!oneLine(text).includes(secret), `${text} -> ${oneLine(text)}`);
    assert.equal(oneLine('mkdir -p build/out'), 'mkdir -p build/out');
});

test('a command is shown by what it does, not by its cd prefix (shared vectors)', () => {
    const {shown} = JSON.parse(fs.readFileSync(new URL('../command_vectors.json', import.meta.url)));
    for (const [command, want] of shown)
        assert.equal(commandLine(command), want, command);
});

test('tools read as plain words', () => {
    const detail = (name, input) => {
        const tr = createTracker();
        mapEvent({type: 'session.tool.input.started', data: {sessionID: 's', id: 'c', name}}, tr);
        return mapEvent({type: 'session.tool.called', data: {sessionID: 's', id: 'c', input}}, tr).at(-1).detail;
    };
    assert.equal(detail('shell', {command: 'npm view x 2>&1 | head', description: 'Look up the version'}), 'Look up the version');
    assert.equal(detail('shell', {command: 'npm view x 2>&1 | head'}), 'Running npm view x …');
    assert.equal(detail('webfetch', {url: 'https://user:pw@gjs.guide/a?b=c'}), 'Reading gjs.guide');
    assert.equal(detail('webfetch', {}), 'Reading a web page');
    assert.equal(detail('websearch', {query: 'gnome 51'}), 'Searching the web for gnome 51');
    assert.equal(detail('skill', {id: 'impeccable'}), 'Using the skill impeccable');
    assert.equal(detail('execute', {code: 'x'}), 'Running a script');
});

test('text OpenCode submits by itself is not shown as typed (captured from 2.3.0 and 2.6.1)', () => {
    const prompt = item => {
        const tr = createTracker();
        mapEvent({type: 'session.inbox.enqueued', data: {sessionID: 's', item}}, tr);
        return mapEvent({type: 'session.execution.started', data: {sessionID: 's'}}, tr).at(-1).detail;
    };
    const text = '<subagent sessionID="ses_2" state="completed" description="child work">\nFinished.\n</subagent>';
    assert.equal(prompt({type: 'synthetic', payload: {text, description: 'child work', metadata: {source: 'subagent'}}}), 'Message from another agent');
    assert.equal(prompt({type: 'user', payload: {text}}), 'Message from another agent');
    assert.equal(prompt({type: 'synthetic', payload: {text: 'something else'}}), '');
    assert.equal(prompt({type: 'user', payload: {text: 'why does <subagent> fail'}}), 'why does <subagent> fail');
});

test('the first report of a session names the version of the plugin', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glanceagent-'));
    try {
        const reg = createRegistry({writer: createWriter({dir})});
        reg.handle({type: 'session.execution.started', data: {sessionID: 's'}});
        const rows = fs.readFileSync(path.join(dir, 'opencode--s.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        assert.deepEqual(rows.map(r => [r.v, r.kind, r.adapter]), [[1, 'session_start', 'source'], [1, 'prompt', undefined]]);
    } finally {
        fs.rmSync(dir, {recursive: true});
    }
});
