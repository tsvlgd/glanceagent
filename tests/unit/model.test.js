import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SessionStore} from '../../extension/glanceagent@mehfooj.dev/lib/core/store.js';
import {State, parseEvent, clampText} from '../../extension/glanceagent@mehfooj.dev/lib/core/model.js';

let T = 1000;
const ev = (kind, extra = {}) => JSON.stringify({v: 1, ts: extra.ts ?? (T += 1), provider: 'claude-code', session: 's1', kind, ...extra});

function run(store, lines, opts = {}) {
    return lines.map(l => store.ingestLine(l, {now: T, ...opts}));
}

test('session start yields idle and is visible', () => {
    const st = new SessionStore();
    run(st, [ev('session_start', {cwd: '/w/proj', pid: 4242})]);
    const s = st.get('claude-code:s1');
    assert.equal(s.state, State.IDLE);
    assert.equal(s.pid, 4242);
    assert.equal(st.byProvider().get('claude-code').count, 1);
});

test('prompt then tool start/end keeps working, stop completes', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt', {detail: 'fix the tests'}), ev('tool_start', {tool: 'Bash', detail: 'Bash: npm test'})]);
    let s = st.get('claude-code:s1');
    assert.equal(s.state, State.WORKING);
    assert.equal(s.activeTools, 1);
    assert.equal(s.detail, 'Bash: npm test');
    run(st, [ev('tool_end', {tool: 'Bash'})]);
    s = st.get('claude-code:s1');
    assert.equal(s.state, State.WORKING);
    assert.equal(s.detail, 'Generating response');
    run(st, [ev('turn_complete')]);
    assert.equal(st.get('claude-code:s1').state, State.COMPLETED);
});

test('permission request waits, then resumes on tool end', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('tool_start', {tool: 'Bash'}), ev('permission', {detail: 'Bash: rm -rf build'})]);
    let s = st.get('claude-code:s1');
    assert.equal(s.state, State.WAITING);
    assert.equal(s.waitingKind, 'approval');
    run(st, [ev('tool_end', {tool: 'Bash'})]);
    s = st.get('claude-code:s1');
    assert.equal(s.state, State.WORKING);
});

test('late tool_end after turn_complete does not revert to working', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('tool_start')]);
    const lateTs = T + 1;
    T += 5;
    run(st, [ev('turn_complete')]);
    run(st, [ev('tool_end', {ts: lateTs})]);
    assert.equal(st.get('claude-code:s1').state, State.COMPLETED);
});

test('tool_end alone does not turn an idle session into working', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('tool_end')]);
    assert.equal(st.get('claude-code:s1').state, State.IDLE);
});

test('turn error then new prompt recovers', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('turn_error', {detail: 'rate_limit'})]);
    assert.equal(st.get('claude-code:s1').state, State.ERROR);
    assert.equal(st.get('claude-code:s1').lastError, 'rate_limit');
    run(st, [ev('prompt')]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING);
});

test('session_end hides the provider; ended session ignores later activity', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('session_end', {reason: 'prompt_input_exit'})]);
    assert.equal(st.byProvider().size, 0);
    run(st, [ev('tool_start')]);
    assert.equal(st.get('claude-code:s1').state, State.ENDED);
});

test('process gone marks unexpected end and notifies once', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt')]);
    const r = st.markProcessGone('claude-code:s1', {now: T + 1});
    assert.equal(r.session.state, State.ENDED);
    assert.equal(r.session.unexpectedEnd, true);
    assert.equal(r.notify.kind, 'terminated');
    assert.equal(st.markProcessGone('claude-code:s1', {now: T + 2}), null);
});

test('multiple sessions of one provider aggregate by priority with count', () => {
    const st = new SessionStore();
    const a = (kind, x = {}) => JSON.stringify({v: 1, ts: (T += 1), provider: 'opencode', session: 'A', kind, ...x});
    const b = (kind, x = {}) => JSON.stringify({v: 1, ts: (T += 1), provider: 'opencode', session: 'B', kind, ...x});
    run(st, [a('session_start'), b('session_start'), a('prompt')]);
    let agg = st.byProvider().get('opencode');
    assert.equal(agg.count, 2);
    assert.equal(agg.state, State.WORKING);
    run(st, [b('permission')]);
    agg = st.byProvider().get('opencode');
    assert.equal(agg.state, State.WAITING);
    assert.equal(agg.primary.id, 'B');
    assert.equal(agg.working, 1);
});

test('both providers tracked independently', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt')]);
    st.ingestLine(JSON.stringify({v: 1, ts: (T += 1), provider: 'opencode', session: 'x', kind: 'permission'}), {now: T});
    const groups = st.byProvider();
    assert.equal(groups.get('claude-code').state, State.WORKING);
    assert.equal(groups.get('opencode').state, State.WAITING);
});

test('completed decays to idle after hold time', () => {
    const st = new SessionStore({holdSeconds: 60});
    run(st, [ev('session_start'), ev('prompt'), ev('turn_complete')]);
    assert.equal(st.decayAll(T + 10).length, 0);
    assert.equal(st.decayAll(T + 61).length, 1);
    assert.equal(st.get('claude-code:s1').state, State.IDLE);
});

test('interrupt returns to idle', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('turn_interrupted')]);
    assert.equal(st.get('claude-code:s1').state, State.IDLE);
});

test('an interrupt after the turn ended changes nothing', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('turn_complete'), ev('turn_interrupted')]);
    assert.equal(st.get('claude-code:s1').state, State.COMPLETED);
});

test('malformed and foreign lines are rejected, not thrown', () => {
    const st = new SessionStore();
    assert.equal(st.ingestLine('not json'), null);
    assert.equal(st.ingestLine(JSON.stringify({v: 2, ts: 1, provider: 'x', session: 's', kind: 'prompt'})), null);
    assert.equal(st.ingestLine(JSON.stringify({v: 1, ts: 1, provider: 'BAD PROVIDER', session: 's', kind: 'prompt'})), null);
    assert.equal(st.ingestLine(JSON.stringify({v: 1, ts: 1, provider: 'x', session: 's', kind: 'process_gone'})), null);
    assert.equal(st.rejected, 4);
});

test('text is clamped and control characters stripped', () => {
    const e = parseEvent({v: 1, ts: 1, provider: 'x', session: 's', kind: 'prompt', detail: `a\nb\u0007${'z'.repeat(500)}`});
    assert.ok(e.detail.length <= 160);
    assert.ok(!/[\n\u0007]/.test(e.detail));
    assert.equal(clampText(null), '');
});

test('recent activity is bounded', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt')]);
    for (let i = 0; i < 30; i++)
        run(st, [ev('tool_start', {detail: `step ${i}`})]);
    assert.ok(st.get('claude-code:s1').recent.length <= 8);
});

test('project label stays on the first directory when the agent changes directory', () => {
    const st = new SessionStore();
    run(st, [ev('session_start', {cwd: '/w/app'}), ev('tool_start', {cwd: '/w/app/sub'})]);
    const s = st.get('claude-code:s1');
    assert.equal(s.projectDir, '/w/app');
    assert.equal(s.cwd, '/w/app/sub');
});

test('a parallel subagent tool event does not clear another agent approval', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'sub-a', detail: 'Approve: rm build'})]);
    run(st, [ev('tool_start', {agent: 'sub-b'}), ev('tool_end', {agent: 'sub-b'})]);
    let s = st.get('claude-code:s1');
    assert.equal(s.state, State.WAITING);
    assert.equal(s.detail, 'Approve: rm build');
    run(st, [ev('tool_end', {agent: 'sub-a'})]);
    s = st.get('claude-code:s1');
    assert.equal(s.state, State.WORKING);
});

test('two agents waiting: resolving one keeps waiting on the other', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {detail: 'A'}), ev('input_needed', {agent: 'x', detail: 'B?'})]);
    run(st, [ev('permission_resolved')]);
    const s = st.get('claude-code:s1');
    assert.equal(s.state, State.WAITING);
    assert.equal(s.waitingKind, 'input');
    assert.equal(s.detail, 'B?');
});

test('without request ids, any later event of an agent settles its prompt', () => {
    for (const kind of ['activity', 'tool_start', 'tool_end', 'permission_resolved']) {
        const st = new SessionStore();
        run(st, [ev('session_start'), ev('prompt'), ev('permission', {detail: 'A'}), ev(kind)]);
        assert.equal(st.get('claude-code:s1').state, State.WORKING, kind);
    }
});

test('a subagent that waits outlives the end of the main turn', () => {
    for (const [end, state] of [['turn_complete', State.COMPLETED], ['turn_error', State.ERROR]]) {
        for (const running of [['kid'], ['other'], undefined]) {
            const st = new SessionStore();
            const get = () => st.get('claude-code:s1');
            run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid', detail: 'Approve: ls'}), ev(end, {detail: 'over', running})]);
            assert.deepEqual([get().state, get().detail], [State.WAITING, 'Approve: ls'], end);
            run(st, [ev('permission_resolved', {agent: 'other'})]);
            assert.equal(get().state, State.WAITING, 'another subagent answers nothing here');
            run(st, [ev('permission_resolved', {agent: 'kid'})]);
            assert.deepEqual([get().state, get().detail], [state, 'over'], 'the main agent is as it was');
        }
    }
});

test('a question of a subagent that is written just after the main turn ended still shows', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt')]);
    const ts = (T += 1);
    run(st, [ev('turn_complete', {ts: ts + 0.5, running: ['kid']}), ev('permission', {agent: 'kid', ts})]);
    assert.equal(st.get('claude-code:s1').state, State.WAITING);
});

test('an interrupt after the main turn leaves a subagent that waits alone', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid'}), ev('turn_complete', {running: ['kid']}), ev('turn_interrupted')]);
    assert.equal(st.get('claude-code:s1').state, State.WAITING);
});

test('an approval of a subagent whose refusal nobody reported does not ask forever', () => {
    const asks = (...more) => {
        const st = new SessionStore();
        run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid'}), ...more]);
        return st.get('claude-code:s1').state;
    };
    assert.equal(asks(ev('turn_complete', {running: []})), State.COMPLETED, 'no subagent runs any more');
    assert.equal(asks(ev('turn_complete', {running: ['kid']}), ev('prompt')), State.WAITING, 'it still runs');
    assert.equal(asks(ev('turn_complete', {running: ['kid']}), ev('prompt'), ev('turn_complete', {running: []})), State.COMPLETED);
    assert.equal(asks(ev('turn_complete'), ev('prompt')), State.WORKING, 'not known: until the next prompt');
    assert.equal(asks(ev('turn_complete', {running: ['other']}), ev('prompt')), State.WORKING);
    assert.equal(asks(ev('turn_complete', {running: [7]}), ev('prompt')), State.WORKING, 'a list that cannot be read is not an empty one');
    assert.equal(asks(ev('turn_complete', {running: [7]})), State.WAITING);
    assert.equal(asks(ev('turn_complete'), ev('prompt'), ev('turn_complete'), ev('permission', {agent: 'late'}), ev('prompt')), State.WORKING, 'this agent never lists them');
    assert.equal(asks(ev('turn_error'), ev('prompt')), State.WAITING, 'a failed turn without a list proves nothing');
    assert.equal(asks(ev('turn_error'), ev('prompt'), ev('permission', {agent: 'late'}), ev('prompt')), State.WAITING);
    assert.equal(asks(ev('turn_error'), ev('prompt'), ev('turn_complete'), ev('prompt')), State.WORKING, 'until a turn completes without one');
    assert.equal(asks(ev('turn_complete', {running: ['kid']}), ev('prompt'), ev('turn_error'), ev('prompt')), State.WAITING);
    assert.equal(asks(ev('prompt'), ev('turn_complete'), ev('prompt')), State.WORKING, 'refused in the first turn: until the prompt after its end');
    assert.equal(asks(ev('turn_complete', {running: ['kid']}), ev('turn_complete'), ev('prompt'), ev('permission', {agent: 'late'}), ev('prompt')), State.WAITING, 'one list is enough');
    assert.equal(asks(ev('turn_complete', {running: []}), ev('permission', {agent: 'late'}), ev('prompt')), State.WAITING, 'asked after the turn');
});

test('the end of a subagent shows that refusals are reported', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('turn_complete'), ev('permission_resolved', {agent: 'other'}),
        ev('prompt'), ev('permission', {agent: 'kid'}), ev('prompt')]);
    assert.equal(st.get('claude-code:s1').state, State.WAITING);
});

test('a new prompt in the first turn keeps the approvals of subagents', () => {
    for (const before of [[], [ev('permission'), ev('permission_resolved')], [ev('turn_interrupted'), ev('prompt')], [ev('idle_hint'), ev('prompt')]]) {
        const st = new SessionStore();
        const get = () => st.get('claude-code:s1');
        run(st, [ev('session_start'), ev('prompt'), ...before, ev('permission', {agent: 'a', detail: 'Approve: ls'}),
            ev('permission', {agent: 'b', detail: 'Approve: pwd'}), ev('prompt')]);
        assert.equal(get().state, State.WAITING);
        run(st, [ev('tool_end', {agent: 'a'})]);
        assert.deepEqual([get().state, get().detail], [State.WAITING, 'Approve: pwd'], 'the other one still waits');
        run(st, [ev('prompt')]);
        assert.equal(get().state, State.WAITING);
        run(st, [ev('tool_end', {agent: 'b'})]);
        assert.equal(get().state, State.WORKING);
    }
});

test('a single subagent keeps asking after a new prompt in the first turn', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid'}), ev('prompt')]);
    assert.equal(st.get('claude-code:s1').state, State.WAITING);
    run(st, [ev('tool_end', {agent: 'kid'})]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING);
});

test('what a subagent does after the main turn changes nothing and alerts nobody', () => {
    const st = new SessionStore();
    const get = () => st.get('claude-code:s1');
    const told = events => run(st, events).map(r => r?.notify?.kind).filter(Boolean);
    told([ev('session_start'), ev('prompt'), ev('tool_start', {agent: 'kid', detail: 'Running ls'})]);
    assert.equal(get().state, State.WORKING);
    T += 60;
    assert.deepEqual(told([ev('turn_complete')]), ['completed']);
    st.acknowledge('claude-code:s1');
    const log = get().recent.length;
    assert.deepEqual(told([ev('tool_end', {agent: 'kid'}), ev('activity', {agent: 'kid', detail: 'Thinking'}), ev('tool_start', {agent: 'kid', detail: 'Running pwd'}),
        ev('tool_error', {agent: 'kid', detail: 'failed'}), ev('permission_resolved', {agent: 'kid'})]), []);
    assert.deepEqual([get().state, get().acknowledged, get().recent.length], [State.COMPLETED, true, log]);
    T += 60;
    assert.deepEqual(told([ev('permission', {agent: 'kid', detail: 'Approve: ls'})]), ['approval'], 'only a question gets through');
    T += 60;
    assert.deepEqual(told([ev('tool_end', {agent: 'kid'})]), [], 'back to a result that is no news');
    assert.deepEqual([get().state, get().acknowledged], [State.COMPLETED, true]);
    run(st, [ev('prompt', {detail: 'Background task update'})]);
    assert.equal(get().state, State.WORKING, 'its result starts a new main turn');
});

test('an error of the main agent is told once the subagent has its answer', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid'}), ev('turn_error', {detail: 'overloaded'})]);
    const [r] = run(st, [ev('tool_end', {agent: 'kid'})]);
    assert.deepEqual([r.session.state, r.notify?.kind], [State.ERROR, 'error']);
});

test('a turn that ended behind a question shows its result after the answer, without a notification', () => {
    const st = new SessionStore();
    const get = () => st.get('claude-code:s1');
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid'})]);
    T += 60;
    run(st, [ev('turn_complete', {running: ['kid']})]);
    const [r] = run(st, [ev('tool_end', {agent: 'kid'})]);
    assert.deepEqual([r.notify, get().state, Boolean(get().acknowledged)], [null, State.COMPLETED, false]);
    assert.ok(st.acknowledge('claude-code:s1'), 'seen like any other result');
});

test('behind a finished turn, a second approval and an unexpected end still alert', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('turn_complete', {running: ['a', 'b']}), ev('permission', {agent: 'a'})]);
    st.acknowledge('claude-code:s1');
    T += 60;
    assert.equal(run(st, [ev('permission', {agent: 'b'})])[0].notify?.kind, 'approval');
    assert.equal(st.markProcessGone('claude-code:s1', {now: T += 60}).notify?.kind, 'terminated');
});

test('the main agent works again after a prompt, a tool, an activity, a question or a new start', () => {
    const over = [ev('session_start'), ev('prompt'), ev('turn_complete', {running: ['kid']})];
    for (const again of [['prompt'], ['tool_start'], ['activity'], ['input_needed', 'tool_end'], ['session_end', 'session_start']]) {
        const st = new SessionStore();
        run(st, [...over, ...again.map(kind => ev(kind)), ev('permission', {agent: 'kid', ts: T += 1}), ev('tool_end', {agent: 'kid'})]);
        assert.equal(st.get('claude-code:s1').state, State.WORKING, again.join());
        run(st, [ev('turn_interrupted')]);
        assert.equal(st.get('claude-code:s1').state, State.IDLE, `${again.join()}: there is a turn to interrupt`);
    }
    const st = new SessionStore();
    run(st, [...over, ev('input_needed'), ev('tool_end')]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING, 'the answer to its own question');
});

test('after an idle notice a subagent does not make the session work', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('idle_hint'), ev('tool_start', {agent: 'kid'})]);
    assert.equal(st.get('claude-code:s1').state, State.IDLE);
});

test('a question ends with its session, also when that is resumed at once', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid'}), ev('turn_complete', {running: ['kid']}), ev('session_end'), ev('session_start', {reason: 'resume'}), ev('prompt')]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING);
    run(st, [ev('permission', {agent: 'kid'})]);
    st.markProcessGone('claude-code:s1', {now: T += 1});
    run(st, [ev('session_start', {reason: 'resume'}), ev('prompt')]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING);
});

test('after a refused subagent the text is no longer the approval', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('tool_start', {agent: 'kid'}), ev('permission', {agent: 'kid', detail: 'Approve: ls'}), ev('permission_resolved', {agent: 'kid'})]);
    const {state, detail} = st.get('claude-code:s1');
    assert.deepEqual([state, detail], [State.WORKING, 'Working']);
});

test('one main session that finishes or is answered leaves the approval of another alone', () => {
    const st = new SessionStore();
    const b = (kind, extra = {}) => ev(kind, {session: 's2', ...extra});
    run(st, [ev('session_start'), b('session_start'), ev('prompt'), b('prompt'), ev('permission', {detail: 'Approve: one'}), b('permission', {detail: 'Approve: two'})]);
    run(st, [b('tool_end'), b('turn_complete', {running: []})]);
    assert.deepEqual(['s1', 's2'].map(s => st.get(`claude-code:${s}`).state), [State.WAITING, State.COMPLETED]);
    const shown = st.byProvider().get('claude-code');
    assert.deepEqual([shown.state, shown.count, shown.primary.detail], [State.WAITING, 2, 'Approve: one']);
});

test('with request ids, only the same request or an unnamed event of that agent settles a prompt', () => {
    const st = new SessionStore();
    const state = () => st.get('claude-code:s1').state;
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {request: 'c1', detail: 'one'}), ev('permission', {request: 'c2', detail: 'two'})]);
    run(st, [ev('permission_resolved', {request: 'c2'}), ev('tool_end', {request: 'c9'})]);
    assert.equal(state(), State.WAITING);
    assert.equal(st.get('claude-code:s1').detail, 'one');
    run(st, [ev('tool_error', {request: 'c1'})]); // ended without an answer
    assert.equal(state(), State.WORKING);
    run(st, [ev('permission', {request: 'c3'}), ev('permission', {request: 'c4'}), ev('activity')]);
    assert.equal(state(), State.WORKING);
});

test('a named subagent approval survives a finished turn and a new prompt', () => {
    const st = new SessionStore();
    const get = () => st.get('claude-code:s1');
    run(st, [ev('session_start'), ev('prompt'), ev('permission', {agent: 'kid', request: 'c1', detail: 'Approve: ls'}), ev('turn_complete')]);
    assert.equal(get().state, State.WAITING);
    run(st, [ev('prompt', {detail: 'next'}), ev('activity', {detail: 'Thinking'})]);
    assert.equal(get().state, State.WAITING);
    assert.equal(get().detail, 'Approve: ls');
    run(st, [ev('permission_resolved', {agent: 'kid', request: 'c1'})]);
    assert.equal(get().state, State.WORKING);
    run(st, [ev('permission', {agent: 'kid', request: 'c2'}), ev('turn_interrupted')]);
    assert.equal(get().state, State.IDLE);
});

test('idle hint never overrides an open approval', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('permission'), ev('idle_hint')]);
    assert.equal(st.get('claude-code:s1').state, State.WAITING);
});

test('stale working decays to idle; running tools get a longer allowance', async () => {
    const {STALE_WORKING_SECONDS, STALE_TOOL_SECONDS} = await import('../../extension/glanceagent@mehfooj.dev/lib/core/model.js');
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt')]);
    const t0 = st.get('claude-code:s1').updatedAt;
    assert.equal(st.decayAll(t0 + STALE_WORKING_SECONDS - 1).length, 0);
    assert.equal(st.decayAll(t0 + STALE_WORKING_SECONDS + 1).length, 1);
    assert.equal(st.get('claude-code:s1').state, State.IDLE);
    run(st, [ev('prompt'), ev('tool_start')]);
    const t1 = st.get('claude-code:s1').updatedAt;
    assert.equal(st.decayAll(t1 + STALE_WORKING_SECONDS + 1).length, 0);
    assert.equal(st.decayAll(t1 + STALE_TOOL_SECONDS + 1).length, 1);
});

test('zero width and bidi override characters are stripped', () => {
    assert.equal(clampText('ab​c‮def'), 'abcdef');
});

test('hideIdle drops idle sessions so an unused agent shows no tile', () => {
    const st = new SessionStore();
    run(st, [ev('session_start')]);
    assert.equal(st.byProvider().size, 1);
    assert.equal(st.byProvider({hideIdle: true}).size, 0);
    run(st, [ev('prompt')]);
    assert.equal(st.byProvider({hideIdle: true}).get('claude-code').state, State.WORKING);
});

test('dismiss acknowledges without hiding: state kept, attention stops, new state resets it', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('turn_complete')]);
    assert.equal(st.acknowledge('claude-code:s1'), true);
    const s = st.get('claude-code:s1');
    assert.equal(s.state, State.COMPLETED);
    assert.equal(st.byProvider({hideIdle: true}).get('claude-code').acknowledged, true);
    run(st, [ev('prompt'), ev('turn_complete')]);
    assert.equal(st.get('claude-code:s1').acknowledged, false);
});

test('attentionSince moves when a second session needs the user, so the icon hops again', () => {
    const st = new SessionStore();
    const at = (session, kind, ts) => st.ingestLine(JSON.stringify({v: 1, ts, provider: 'claude-code', session, kind}), {now: ts});
    at('a', 'session_start', 10);
    at('b', 'session_start', 10);
    at('a', 'prompt', 11);
    at('b', 'prompt', 11);
    at('a', 'turn_complete', 40);
    const first = st.byProvider().get('claude-code').attentionSince;
    assert.equal(first, 40);
    at('b', 'permission', 50);
    assert.equal(st.byProvider().get('claude-code').attentionSince, 50);
    // Seen sessions no longer ask: acknowledging both clears the episode.
    st.acknowledge('claude-code:a');
    st.acknowledge('claude-code:b');
    const agg = st.byProvider().get('claude-code');
    assert.equal(agg.acknowledged, true);
    assert.equal(agg.attentionSince, 0);
});

test('a new attention state is news again after the previous one was seen', () => {
    const st = new SessionStore();
    const at = (kind, ts) => st.ingestLine(JSON.stringify({v: 1, ts, provider: 'claude-code', session: 's', kind}), {now: ts});
    at('session_start', 1);
    at('prompt', 2);
    at('permission', 3);
    st.acknowledge('claude-code:s');
    assert.equal(st.get('claude-code:s').acknowledged, true);
    at('tool_end', 4);
    at('turn_complete', 30);
    assert.equal(st.get('claude-code:s').acknowledged, false);
});

test('a notice never replaces the text of what waits', () => {
    const st = new SessionStore();
    run(st, [ev('session_start'), ev('prompt'), ev('tool_start', {agent: 'sub1'}), ev('permission', {agent: 'sub1', detail: 'Approve: Remove the build'})]);
    for (const kind of ['permission', 'input_needed']) {
        const [r] = run(st, [ev(kind, {notice: true, detail: 'Claude is waiting for your input'})]);
        assert.equal(r.session.detail, 'Approve: Remove the build');
        assert.equal(r.session.waitingKind, 'approval');
        assert.equal(r.notify, null, 'no second notification');
    }
    // It left nothing of its own behind that would keep the session waiting.
    run(st, [ev('tool_end', {agent: 'sub1'})]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING);
    // Late, after the answer: nothing waits.
    run(st, [ev('permission', {notice: true, detail: 'Claude needs your permission'})]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING);
    // The only sign of an approval: it asks for the user.
    const [, alone] = run(st, [ev('tool_start'), ev('permission', {ts: T += 60, notice: true, detail: 'Claude needs your permission'})]);
    assert.equal(alone.session.state, State.WAITING);
    assert.ok(alone.notify);
});

test('a line of another schema version says who is older', () => {
    const st = new SessionStore();
    const line = (v, extra) => ev('prompt', {v, ...extra});
    st.ingestLine(line(2, {detail: 'text', kind: 'permission', agent: 'a1', request: 7}));
    assert.deepEqual(st.mismatch, {provider: 'claude-code', newer: true, kind: 'permission', session: 's1', agent: 'a1', request: '', notice: false},
        'says what it is about, never its text');
    st.ingestLine(line(0));
    assert.equal(st.mismatch.newer, false);
    st.ingestLine(line(2, {kind: 'no_such_kind'}));
    assert.equal(st.mismatch.kind, '');
    // Anything else that is dropped is not about versions.
    for (const other of ['not json', line('2'), line(2, {provider: 'Bad Name'}), ev('new_kind'), 'null']) {
        st.ingestLine(other);
        assert.equal(st.mismatch, null, other);
    }
    st.ingestLine(line(2));
    st.ingestLine(ev('prompt'));
    assert.equal(st.mismatch, null, 'a line that fits clears it');
    assert.equal(st.rejected, 9);
});

test('a newer adapter with the same schema version still works', () => {
    const st = new SessionStore();
    run(st, [ev('session_start', {adapter: '9.0.0', brand_new: {x: 1}}), ev('brand_new_kind'), ev('prompt')]);
    assert.equal(st.get('claude-code:s1').state, State.WORKING);
});

// Sessions of one agent on a clock. send(session, kind, second, fields) defaults to process 50.
function timeline(st = new SessionStore()) {
    const T0 = 1_000_000;
    return {
        st,
        send: (session, kind, at, extra = {}) => st.ingestLine(JSON.stringify({v: 1, ts: T0 + at, provider: 'claude-code', session, kind, cwd: '/w', pid: 50, ...extra}), {now: T0 + at}),
        decay: at => st.decayAll(T0 + at),
        get: (id, provider = 'claude-code') => st.get(`${provider}:${id}`),
        // Sessions left open when looked at in that second.
        open: (at, shares = () => false) => {
            for (const s of st.endReplaced(shares, T0 + at))
                assert.ok(s.state === State.ENDED && !s.unexpectedEnd);
            return st.liveSessions().map(s => s.id).sort();
        },
    };
}
const resume = {reason: 'resume'};

test('a session left for another one in its process ends after a minute of silence', () => {
    for (const reason of ['resume', 'clear']) {
        const t = timeline();
        t.send('old', 'prompt', 0);
        t.send('next', 'session_start', 10, {reason});
        t.send('old', 'activity', 11); // its last hook was slow
        assert.deepEqual(t.open(69), ['next', 'old']);
        assert.deepEqual(t.open(71), ['next']);
    }
    const t = timeline();
    t.send('next', 'session_start', 10, resume);
    t.send('old', 'prompt', 0);
    assert.deepEqual(t.open(71), ['next'], 'the files are read in any order after a restart');
});

test('a session that was silent long before the switch still gets its minute', () => {
    const t = timeline();
    t.send('a', 'prompt', 0);
    t.send('b', 'session_start', 1000, resume);
    assert.deepEqual(t.open(1059), ['a', 'b']);
    assert.deepEqual(t.open(1060), ['b']);
});

test('sessions without a process number never end each other', () => {
    const t = timeline();
    t.send('a', 'prompt', 0, {pid: undefined});
    t.send('b', 'session_start', 10, {pid: undefined, ...resume});
    assert.deepEqual(t.open(9999), ['a', 'b']);
});

test('a session that asks is never ended for another one', () => {
    const t = timeline();
    t.send('main', 'prompt', 0);
    t.send('main', 'permission', 1, {agent: 'sub1', request: 'r1'});
    t.send('other', 'session_start', 10, resume);
    assert.deepEqual(t.open(9999), ['main', 'other']);
    assert.equal(t.get('main').state, State.WAITING);
    // Also when only one of the two, the state or the open requests, says so.
    const s = t.get('main');
    for (const part of [{state: State.IDLE}, {pending: {}}]) {
        t.st.sessions.set(s.key, {...s, ...part});
        assert.deepEqual(t.open(9999), ['main', 'other']);
    }
});

test('the same process number alone ends nothing', () => {
    const cases = {
        'a new agent, for example started by the first one': ['session_start', {reason: 'startup'}],
        'only a prompt': ['prompt', {}],
        'another process': ['session_start', {reason: 'resume', pid: 51}],
        'process unknown': ['session_start', {reason: 'resume', pid: undefined}],
        'another agent': ['session_start', {reason: 'resume', provider: 'lab'}],
    };
    for (const [name, [kind, extra]] of Object.entries(cases)) {
        const t = timeline();
        t.send('a', 'prompt', 0);
        t.send('b', kind, 10, extra);
        assert.deepEqual(t.open(9999), ['a', 'b'], name);
    }
    const server = timeline();
    server.send('a', 'prompt', 0, {provider: 'opencode'});
    server.send('b', 'session_start', 10, {provider: 'opencode', ...resume});
    assert.deepEqual(server.open(9999, p => p === 'opencode'), ['a', 'b'], 'one server for all sessions');
});

test('signs of life keep a session', () => {
    const tool = timeline();
    tool.send('a', 'prompt', 0);
    tool.send('a', 'tool_start', 1);
    tool.send('b', 'session_start', 10, resume);
    assert.deepEqual(tool.open(3000), ['a', 'b'], 'a tool runs, maybe the one that started b');

    // Also what remains of a compacted file: an old number, a recent event.
    const both = timeline();
    both.send('a', 'prompt', 0);
    both.send('b', 'session_start', 10, resume);
    both.send('a', 'activity', 20, {pid: undefined});
    assert.deepEqual(both.open(3000), ['a', 'b'], 'it reported after the switch');
});

test('back and forth between two sessions: the last one opened stays', () => {
    const t = timeline();
    t.send('a', 'session_start', 0, resume);
    t.send('b', 'session_start', 1, resume);
    t.send('a', 'session_start', 2, resume);
    t.send('a', 'session_start', 0, resume); // read late
    assert.deepEqual(t.open(100), ['a']);
});

test('a subagent shares the session of its agent and never ends it', () => {
    const t = timeline();
    ['main', 'sub1', 'sub2'].forEach((agent, i) => t.send('a', 'prompt', i, {agent}));
    assert.deepEqual(t.open(9999), ['a']);
});

test('a session ended for another one that reports after all is back as it was', () => {
    const t = timeline();
    t.send('a', 'prompt', 0, {title: 'Fix the login'});
    t.send('b', 'session_start', 10, resume);
    assert.deepEqual(t.open(100), ['b']);
    t.st.remove('claude-code:a'); // pruned
    t.send('a', 'tool_start', 120, {pid: undefined});
    const a = t.get('a');
    assert.deepEqual([a.state, a.pid, a.title], [State.WORKING, 50, 'Fix the login']);
    t.send('a', 'tool_start', 121);
    assert.equal(t.get('a').activeTools, 2, 'only its first event brings the old record back');
    assert.deepEqual(t.open(9999), ['a', 'b']);
    // A line that was only written late does not keep it.
    t.send('c', 'prompt', 0);
    assert.deepEqual(t.open(100), ['a', 'b']);
    t.send('c', 'tool_end', 2, {pid: undefined});
    assert.deepEqual(t.open(200), ['a', 'b']);
});

test('only the last few sessions ended for another one are kept', () => {
    const t = timeline();
    for (let i = 0; i < 30; i++)
        t.send(`s${i}`, 'prompt', 0);
    t.send('next', 'session_start', 10, resume);
    assert.deepEqual(t.open(100), ['next']);
    assert.deepEqual([...t.st.replaced.keys()], Array.from({length: 10}, (_, i) => `claude-code:s${i + 20}`), 'the oldest go first');
});

test('a session opened again does not go on with its old turn', () => {
    for (const kind of ['prompt', 'tool_start', 'turn_error', 'turn_complete']) {
        const t = timeline();
        t.send('a', 'prompt', 0);
        t.send('a', kind, 1);
        t.send('a', 'session_start', 100, resume);
        const a = t.get('a');
        assert.deepEqual([a.state, a.detail, a.since], [State.IDLE, 'Ready', 1_000_100], kind);
        assert.ok(a.recent.length > 0, 'what it did is still listed');
        assert.equal(t.send('a', 'turn_complete', 900).session.lastTurnSeconds, 0, kind);
    }
    const start = timeline();
    start.send('a', 'prompt', 0);
    start.send('a', 'session_start', 100, {reason: 'compact'});
    assert.equal(start.get('a').state, State.WORKING, 'any other reason says nothing about the turn');
});

test('a question stays open when its session is opened again', () => {
    for (const kind of ['permission', 'input_needed']) {
        const t = timeline();
        t.send('a', 'prompt', 0);
        t.send('a', kind, 1, {agent: 'sub1', detail: 'Approve: x'});
        t.send('a', 'session_start', 100, resume);
        const a = t.get('a');
        assert.deepEqual([a.state, a.detail, Object.keys(a.pending)], [State.WAITING, 'Approve: x', ['sub1']]);
        // Also when only one of the two, the state or the open requests, says so.
        for (const part of [{state: State.WORKING}, {pending: {}}]) {
            const s = {...a, ...part};
            t.st.sessions.set(a.key, s);
            t.send('a', 'session_start', 101, resume);
            assert.equal(t.get('a').state, s.state);
        }
    }
});

const DAY = 86400;

test('a tool that ends after a very long time continues its turn', () => {
    const t = timeline();
    t.send('a', 'prompt', 0);
    t.send('a', 'tool_start', 1, {detail: 'Building'});
    t.send('a', 'tool_start', 2, {detail: 'Building'});
    t.decay(3 * 3600);
    assert.deepEqual([t.get('a').state, t.get('a').detail], [State.IDLE, 'No activity reported']);
    t.send('a', 'tool_end', 3 * 3600 + 1);
    const a = t.get('a');
    assert.deepEqual([a.state, a.since, a.detail], [State.WORKING, 1_000_000, 'Building']);
    const done = t.send('a', 'turn_complete', 3 * 3600 + 5);
    assert.equal(done.notify?.kind, 'completed');
    assert.equal(done.session.lastTurnSeconds, 3 * 3600 + 5);
});

test('a tool that fails after a very long time continues its turn too', () => {
    const t = timeline();
    t.send('a', 'prompt', 0);
    t.send('a', 'tool_start', 1);
    t.decay(3 * 3600);
    assert.equal(t.send('a', 'tool_error', 3 * 3600 + 1).session.since, 1_000_000);
});

test('after a missed end the next turn starts afresh', () => {
    const quiet = () => {
        const t = timeline();
        t.send('a', 'prompt', 0);
        t.send('a', 'tool_start', 1);
        t.decay(3 * 3600);
        return t;
    };
    let t = quiet();
    t.send('a', 'session_start', DAY);
    assert.deepEqual([t.get('a').state, t.get('a').detail], [State.IDLE, 'Ready']);
    t = quiet();
    t.send('a', 'prompt', DAY);
    assert.deepEqual([t.get('a').state, t.get('a').since, t.get('a').activeTools], [State.WORKING, 1_000_000 + DAY, 0]);
    assert.notEqual(t.get('a').detail, 'No activity reported');
    t = quiet();
    t.send('a', 'tool_start', DAY); // its prompt was missed
    assert.equal(t.get('a').activeTools, 1);
    t.send('a', 'tool_end', DAY + 1);
    assert.equal(t.send('a', 'turn_complete', DAY + 5).session.lastTurnSeconds, 5);
    t = quiet();
    assert.equal(t.send('a', 'turn_complete', DAY + 5).session.lastTurnSeconds, 0);
    t = timeline(); // no tool ran, so the end of one proves nothing
    t.send('a', 'prompt', 0);
    t.decay(3600);
    assert.equal(t.send('a', 'tool_end', DAY).session.state, State.IDLE);
});
