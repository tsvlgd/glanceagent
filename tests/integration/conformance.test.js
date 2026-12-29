// One set of rules for every agent, run over recordings of real sessions in
// tests/fixtures. A new agent version needs a new recording and nothing here
// (scripts/record_session.py, docs/ADAPTERS.md). A new agent also needs one
// entry in ADAPTERS.
//
// A recording is a list of steps: what the agent sent (event), and what the user
// had in front of them after it: now, and the questions and approvals in waits.
// A file with madeUp is written by hand, for a case nobody has recorded.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {SessionStore} from '../../extension/glanceagent@mehfooj.dev/lib/core/store.js';
import {createRegistry, createWriter} from '../../adapters/opencode/glanceagent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = path.join(ROOT, 'tests/fixtures');
const HOOK = path.join(ROOT, 'adapters/claude-code/glanceagent_hook.py');

// How to run each adapter the way its agent does: send one event, and close the agent.
const ADAPTERS = {
    'claude-code': (dir, version) => {
        // Claude Code runs the hook only for the events the installer registers.
        const registered = JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
import claude_hooks
claude_hooks.claude_version = lambda: tuple(map(int, sys.argv[2].split(".")))
print(json.dumps(claude_hooks.wanted_events({})))`, path.join(ROOT, 'scripts'), version], {encoding: 'utf8'}));
        const env = {...process.env, AIMON_SPOOL_DIR: dir, XDG_RUNTIME_DIR: dir};
        return {
            send: event => {
                if (!registered.includes(event.hook_event_name))
                    return;
                const r = spawnSync('python3', [HOOK], {input: JSON.stringify(event), env, encoding: 'utf8'});
                assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], 'the hook is silent and succeeds');
            },
            close: () => {},
        };
    },
    opencode: dir => {
        const registry = createRegistry({writer: createWriter({dir})});
        const dispose = registry.add({});
        return {send: registry.handle, close: dispose};
    },
};

// The fields and kinds docs/EVENTS.md promises.
function documented() {
    const text = fs.readFileSync(path.join(ROOT, 'docs/EVENTS.md'), 'utf8');
    const rows = [...text.matchAll(/^\| `(\w+)` \| ([^|]*) \|/gm)];
    const types = {int: 'number', float: 'number', string: 'string', bool: 'boolean', object: 'object', list: 'list'};
    return {
        fields: new Map(rows.filter(r => r[2] in types).map(r => [r[1], types[r[2]]])),
        kinds: new Set(rows.filter(r => !(r[2] in types)).map(r => r[1])),
    };
}

function checkLine(line, {fields, kinds}, agent) {
    assert.ok(!line.includes('PRIVATE'), `text the user must not find in a report: ${line}`);
    const event = JSON.parse(line);
    for (const [name, value] of Object.entries(event))
        assert.equal(Array.isArray(value) ? 'list' : typeof value, fields.get(name), `${name} is not as docs/EVENTS.md describes it: ${line}`);
    assert.ok(kinds.has(event.kind), `${event.kind} is not in docs/EVENTS.md`);
    assert.deepEqual([event.v, event.provider], [1, agent]);
    assert.ok((event.detail ?? '').length <= 160, `too long: ${line}`);
}

const files = fs.readdirSync(FIXTURES).filter(f => f.endsWith('.json'));

for (const file of files) {
    const {agent, version, madeUp, steps} = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), 'utf8'));

    test(`${agent} ${version}${madeUp ? ' (made up)' : ''} keeps every rule`, t => {
        assert.equal(file, `${agent}-${version}${madeUp ? '-made-up' : ''}.json`);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conformance-'));
        t.after(() => fs.rmSync(dir, {recursive: true}));
        const adapter = ADAPTERS[agent](dir, version);
        const docs = documented();
        const store = new SessionStore();
        const read = new Map();
        const show = () => {
            for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.jsonl'))) {
                const lines = fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean);
                for (const line of lines.slice(read.get(name) ?? 0)) {
                    checkLine(line, docs, agent);
                    assert.ok(store.ingestLine(line), `not accepted: ${line}`);
                }
                read.set(name, lines.length);
                assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o600, 'only the user can read a report');
            }
        };

        const before = new Map();
        steps.forEach(({session, now, waits = [], event}, i) => {
            const at = `step ${i + 1}, ${event.type ?? event.hook_event_name} in ${session}`;
            adapter.send(event);
            show();
            const id = event.session_id ?? session;
            const s = store.get(`${agent}:${id}`);
            const last = before.get(session);
            before.set(session, {waits: waits.join('\n'), detail: s?.detail});
            // An agent may prepare a session before it reports the first thing.
            if (!s && now === 'idle')
                return;
            assert.ok(s, `${at}: not shown`);
            assert.equal(s.state, now, `${at}: shown as ${s.state} "${s.detail}"`);
            if (!waits.length)
                return;
            assert.ok(waits.some(w => s.detail.includes(w)), `${at}: ${waits.join(' and ')} waits, shown as "${s.detail}"`);
            assert.equal(s.waitingKind, waits.some(w => w.endsWith('?')) ? 'input' : 'approval', at);
            if (last?.waits === waits.join('\n'))
                assert.equal(s.detail, last.detail, `${at}: a reminder changed the text`);
        });

        for (const s of store.sessions.values())
            assert.ok(s.pid > 1, `${s.id}: the process is known`);
        adapter.close();
        show();
        assert.deepEqual([...store.sessions.values()].filter(s => s.state !== 'ended').map(s => s.id), [], 'every session ends');
        const seen = new Set(steps.map(s => s.now));
        for (const state of ['working', 'waiting', 'completed'])
            assert.ok(seen.has(state), `the recording never shows ${state}`);
    });
}

test('every agent has a recording that reaches each ordinary state', () => {
    for (const agent of Object.keys(ADAPTERS)) {
        const states = new Set(files.map(f => JSON.parse(fs.readFileSync(path.join(FIXTURES, f), 'utf8')))
            .filter(f => f.agent === agent && !f.madeUp).flatMap(f => f.steps.map(s => s.now)));
        for (const state of ['idle', 'working', 'waiting', 'completed', 'ended'])
            assert.ok(states.has(state), `${agent} has no recording with ${state}`);
    }
});
