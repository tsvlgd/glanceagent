// How an agent asks: an unanswered question hops without end and repeats its
// bubble once a minute; results and errors ask once.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {SessionStore} from '../../extension/glanceagent@mehfooj.dev/lib/core/store.js';
import {markFor, markedSession, motionFor, nextReminder, nextSignEnd, REMIND_SECONDS, SIGN_ARRIVED_SECONDS, SIGN_WATCHED_SECONDS} from '../../extension/glanceagent@mehfooj.dev/lib/core/attention.js';

const KEY = 'claude-code:s';
function waiting(kind = 'permission') {
    const st = new SessionStore();
    const at = (k, ts, extra = {}) => st.ingestLine(JSON.stringify({v: 1, ts, provider: 'claude-code', session: 's', kind: k, ...extra}), {now: ts});
    at('session_start', 1);
    at('prompt', 2);
    at(kind, 100);
    return {st, at, next: now => nextReminder(st.liveSessions(), now), since: () => st.byProvider().get('claude-code')?.attentionSince};
}

test('a question left alone asks again every minute, as a new attention', () => {
    for (const kind of ['permission', 'input_needed']) {
        const {st, next, since} = waiting(kind);
        assert.equal(next(100), REMIND_SECONDS);
        assert.equal(st.remind(159, REMIND_SECONDS), 0);
        assert.equal(since(), 100);
        assert.equal(st.remind(160, REMIND_SECONDS), 1);
        assert.equal(since(), 160);
        assert.equal(next(170), 50);
        assert.equal(st.get(KEY).since, 100); // the card still says how long it has waited
    }
});

test('seen, answered or hidden: no reminder', () => {
    const seen = waiting();
    seen.st.acknowledge(KEY);
    assert.equal(seen.next(500), null);
    const answered = waiting();
    answered.at('tool_end', 120);
    assert.equal(answered.next(500), null);
    const hidden = waiting();
    assert.equal(hidden.st.setHidden(KEY, true), true);
    assert.equal(hidden.next(500), null);
    assert.equal(hidden.st.remind(500, REMIND_SECONDS), 0);
});

test('results and errors ask once', () => {
    for (const kind of ['turn_complete', 'turn_error'])
        assert.equal(waiting(kind).next(5000), null);
});

test('a later question starts its own minute', () => {
    const {st, at, next} = waiting();
    st.remind(400, REMIND_SECONDS);
    at('tool_end', 401);
    at('permission', 402);
    assert.equal(next(402), REMIND_SECONDS);
});

test('a hidden session is not listed, and comes back with a window or with news', () => {
    const {st, at} = waiting();
    st.setHidden(KEY, true);
    assert.equal(st.byProvider().size, 0);
    assert.equal(st.setHidden(KEY, false), true);
    assert.equal(st.byProvider().get('claude-code').state, 'waiting');
    st.setHidden(KEY, true);
    at('tool_end', 130);
    assert.equal(st.byProvider().get('claude-code').state, 'working');
});

// Several sessions of one agent: each entry is [session, last event].
function groupOf(events, seen = []) {
    const st = new SessionStore();
    for (const [i, [session, kind]] of events.entries())
        st.ingestLine(JSON.stringify({v: 1, ts: 10 + i, provider: 'claude-code', session, kind}), {now: 10 + i});
    for (const session of seen)
        st.acknowledge(`claude-code:${session}`);
    return st.byProvider().get('claude-code');
}
const motionOf = (...args) => motionFor(groupOf(...args));
const markOf = (...args) => markFor(groupOf(...args));

test('an open question hops without end, until it is answered or seen', () => {
    for (const kind of ['permission', 'input_needed']) {
        assert.equal(motionOf([['a', 'prompt'], ['a', kind]]), 'ask');
        assert.equal(motionOf([['a', 'prompt'], ['a', kind]], ['a']), 'none');
        assert.equal(motionOf([['a', 'prompt'], ['a', kind], ['a', 'tool_end']]), 'work');
    }
});

test('results and errors hop a few times, working moves gently, idle is still', () => {
    assert.equal(motionOf([['a', 'prompt'], ['a', 'turn_complete']]), 'attention');
    assert.equal(motionOf([['a', 'prompt'], ['a', 'turn_error']]), 'attention');
    assert.equal(motionOf([['a', 'prompt'], ['a', 'turn_complete']], ['a']), 'none');
    assert.equal(motionOf([['a', 'prompt']]), 'work');
    assert.equal(motionOf([['a', 'session_start']]), 'none');
});

test('one open question among several sessions is enough; a seen one is not', () => {
    const asks = [['a', 'prompt'], ['a', 'permission'], ['b', 'prompt'], ['b', 'permission']];
    assert.equal(motionOf(asks), 'ask');
    assert.equal(motionOf(asks, ['a']), 'ask');
    assert.equal(motionOf(asks, ['a', 'b']), 'none');
    assert.equal(motionOf([...asks.slice(0, 3)]), 'ask'); // the other one works
    // A result next to a dismissed question hops as a result, not without end.
    assert.equal(motionOf([...asks.slice(0, 3), ['b', 'turn_complete']], ['a']), 'attention');
});

test('a new question in a session whose first one was seen asks again', () => {
    const st = new SessionStore();
    const at = (kind, ts, more = {}) => st.ingestLine(JSON.stringify({v: 1, ts, provider: 'claude-code', session: 's', kind, ...more}), {now: ts});
    const motion = () => motionFor(st.byProvider().get('claude-code'));
    at('prompt', 10);
    assert.equal(at('permission', 11, {detail: 'Approve: first'}).notify.kind, 'approval');
    st.acknowledge(KEY);
    assert.equal(motion(), 'none');
    // A helper asks a few seconds later: hop, notify and remind again.
    assert.equal(at('permission', 15, {detail: 'Approve: second', agent: 'helper'}).notify?.kind, 'approval');
    assert.equal(motion(), 'ask');
    assert.equal(nextReminder(st.liveSessions(), 15), REMIND_SECONDS);
    // The same question told twice is not a new one.
    st.acknowledge(KEY);
    assert.equal(at('permission', 16, {detail: 'Approve: second', agent: 'helper'}).notify, null);
    assert.equal(motion(), 'none');
});

test('each need has its own mark; working and idle have none', () => {
    for (const [kind, mark] of [['permission', 'approval'], ['input_needed', 'question'], ['turn_error', 'error'], ['turn_complete', 'done']]) {
        assert.equal(markOf([['a', 'prompt'], ['a', kind]]), mark);
        const stays = kind === 'permission' || kind === 'input_needed';
        assert.equal(markOf([['a', 'prompt'], ['a', kind]], ['a']), stays ? mark : null, `${kind} seen`);
        assert.equal(markOf([['a', 'prompt'], ['a', kind], ['a', 'prompt']]), null, `${kind} over`);
    }
    assert.equal(markOf([['a', 'session_start']]), null);
});

test('the marked session is the one the mark is about, not always the main one', () => {
    const marked = (...args) => markedSession(groupOf(...args))?.id ?? null;
    const doneWhileBusy = [['a', 'prompt'], ['a', 'turn_complete'], ['b', 'prompt']];
    assert.equal(groupOf(doneWhileBusy).primary.id, 'b');
    assert.equal(marked(doneWhileBusy), 'a');
    assert.equal(marked(doneWhileBusy, ['a']), null);
    // A seen question stays the main one, but a new error is what the icon shows.
    const seenQuestion = [['a', 'prompt'], ['a', 'input_needed'], ['b', 'prompt'], ['b', 'turn_error']];
    assert.equal(marked(seenQuestion), 'a');
    assert.equal(groupOf(seenQuestion, ['a']).primary.id, 'a');
    assert.equal(marked(seenQuestion, ['a']), 'b');
    assert.equal(marked(seenQuestion, ['a', 'b']), 'a');
});

test('an approval is marked before all, then an unseen need before a seen one', () => {
    const mixed = [['a', 'prompt'], ['a', 'turn_complete'], ['b', 'prompt'], ['b', 'turn_error'], ['c', 'prompt'], ['c', 'input_needed'], ['d', 'prompt']];
    assert.equal(markOf(mixed), 'question');
    assert.equal(markOf(mixed, ['c']), 'error');
    assert.equal(markOf(mixed, ['c', 'b']), 'done'); // also while d still works
    assert.equal(markOf(mixed, ['c', 'b', 'a']), 'question'); // seen, but still open
    const marked = (...args) => markedSession(groupOf(...args)).id;
    // Also before a question that is newer, and when only the approval was seen.
    const both = [['b', 'prompt'], ['b', 'permission'], ['a', 'prompt'], ['a', 'input_needed']];
    assert.equal(marked(both), 'b');
    assert.equal(marked(both, ['b']), 'b');
    const approvals = [['a', 'prompt'], ['a', 'permission'], ['b', 'prompt'], ['b', 'permission']];
    assert.equal(marked(approvals), 'b');
    assert.equal(marked(approvals, ['b']), 'a');
});

// One session at a given time, seen through the store like the extension does.
function signs() {
    const st = new SessionStore({holdSeconds: 180});
    const at = (kind, ts, more = {}) => st.ingestLine(JSON.stringify({v: 1, ts, provider: 'claude-code', session: 's', kind, ...more}), {now: ts});
    at('prompt', 90);
    return {st, at, next: now => nextSignEnd(st.liveSessions(), now),
        watched: now => st.acknowledge(KEY, {now, signSeconds: SIGN_WATCHED_SECONDS}),
        arrived: now => st.acknowledge(KEY, {now, signSeconds: SIGN_ARRIVED_SECONDS}),
        group: () => st.byProvider().get('claude-code'),
        mark: now => {
            st.endSigns(now);
            const agg = st.byProvider().get('claude-code');
            return agg ? markFor(agg) : null;
        }};
}

test('an open approval or question keeps its sign, watched or visited', () => {
    for (const [kind, mark] of [['permission', 'approval'], ['input_needed', 'question']]) {
        for (const see of ['watched', 'arrived']) {
            const s = signs();
            s.at(kind, 100);
            assert.equal(s[see](100), true);
            assert.equal(s.next(100), null); // no timer for a sign that has no end
            assert.equal(s.mark(5000), mark, `${kind} ${see}`);
            // Quiet all the same.
            assert.equal(motionFor(s.group()), 'none');
            assert.equal(s.group().acknowledged, true);
            assert.equal(nextReminder(s.st.liveSessions(), 5000), null);
        }
    }
});

test('dismiss takes the sign of an open question away, and the next one brings it back', () => {
    for (const [kind, mark] of [['permission', 'approval'], ['input_needed', 'question']]) {
        for (const seen of [false, true]) {
            const s = signs();
            s.at(kind, 100, {request: 'a'});
            if (seen)
                s.watched(100);
            assert.equal(s.mark(100), mark);
            assert.equal(s.st.dismiss(KEY), true);
            assert.equal(s.mark(101), null);
            assert.equal(s.st.get(KEY).state, 'waiting'); // only the sign went
            assert.equal(s.st.dismiss(KEY), false);
            s.at(kind, 102, {request: 'a'}); // the same question, reported twice
            assert.equal(s.mark(102), null);
            s.at(kind, 103, {request: 'b'});
            assert.equal(s.mark(103), mark);
            s.st.dismiss(KEY);
            s.at('turn_complete', 104);
            assert.equal(s.mark(104), 'done');
        }
    }
});

test('no approval gets lost after a dismissed one', () => {
    // The answer to the first was never reported, and neither has a name.
    const s = signs();
    s.at('permission', 100);
    s.st.dismiss(KEY);
    assert.equal(s.mark(101), null);
    s.at('permission', 200);
    assert.equal(s.mark(200), 'approval');
    assert.equal(s.group().acknowledged, false);
    assert.equal(motionFor(s.group()), 'ask');
    // Two are open and the user dismisses: the other one still needs an answer.
    const two = signs();
    two.at('permission', 100, {request: 'a'});
    two.at('permission', 101, {request: 'b', agent: 'helper'});
    two.st.dismiss(KEY);
    two.at('tool_end', 101.5, {agent: 'other'}); // answers nothing
    assert.equal(two.mark(101.5), null);
    two.at('permission_resolved', 102, {request: 'b', agent: 'helper'});
    assert.equal(two.mark(102), 'approval');
});

test('the sign of a seen approval goes when it is answered, cancelled or the session ends', () => {
    for (const kind of ['permission_resolved', 'tool_end', 'turn_interrupted', 'prompt', 'session_end']) {
        const s = signs();
        s.at('permission', 100);
        s.watched(100);
        s.at(kind, 101);
        assert.equal(s.mark(101), null, kind);
    }
    const hidden = signs();
    hidden.at('permission', 100);
    hidden.watched(100);
    hidden.st.setHidden(KEY, true);
    assert.equal(hidden.mark(101), null);
    assert.equal(markFor({sessions: hidden.st.liveSessions()}), null);
});

test('a result or an error that arrives while watched shows its sign for 10 seconds, quietly', () => {
    assert.equal(SIGN_WATCHED_SECONDS, 10);
    for (const [kind, mark] of [['turn_complete', 'done'], ['turn_error', 'error']]) {
        const s = signs();
        s.at(kind, 100);
        s.watched(100);
        assert.equal(motionFor(s.group()), 'none');
        assert.equal(s.group().acknowledged, true);
        assert.equal(s.next(103), 7);
        assert.equal(s.mark(109.9), mark);
        assert.equal(s.mark(110), null);
        assert.equal(s.next(110), null);
        assert.equal(s.st.get(KEY).state, kind === 'turn_complete' ? 'completed' : 'error'); // only the sign went
    }
});

test('an unseen result keeps its sign until the user comes, and 2 seconds more', () => {
    assert.equal(SIGN_ARRIVED_SECONDS, 2);
    for (const [kind, mark] of [['turn_complete', 'done'], ['turn_error', 'error']]) {
        const s = signs();
        s.at(kind, 100);
        assert.equal(s.next(150), null);
        assert.equal(s.mark(150), mark);
        s.arrived(150);
        assert.equal(s.mark(151.9), mark);
        assert.equal(s.mark(152), null);
    }
});

test('dismiss ends the sign of a result at once, and nothing makes a sign longer', () => {
    const s = signs();
    s.at('turn_complete', 100);
    s.watched(100);
    assert.equal(s.watched(105), false);
    assert.equal(s.next(105), 5);
    assert.equal(s.st.dismiss(KEY), true);
    assert.equal(markFor(s.group()), null);
    assert.equal(s.next(105), null);
    assert.equal(s.st.dismiss(KEY), false);
    assert.equal(s.arrived(106), false); // it does not come back
    const unseen = signs();
    unseen.at('turn_error', 100);
    unseen.st.dismiss(KEY);
    assert.equal(markFor(unseen.group()), null);
});

test('the time of an old sign does not touch the next one', () => {
    const s = signs();
    s.at('turn_complete', 100);
    s.watched(100);
    s.at('prompt', 102);
    assert.equal(s.next(102), null);
    s.at('turn_complete', 105); // nobody there this time
    assert.equal(s.mark(150), 'done');
});

test('the done mark goes when the result decays', () => {
    const st = new SessionStore({holdSeconds: 180});
    for (const [ts, kind] of [[10, 'prompt'], [11, 'turn_complete']])
        st.ingestLine(JSON.stringify({v: 1, ts, provider: 'claude-code', session: 's', kind}), {now: ts});
    const mark = () => markFor(st.byProvider({hideIdle: false}).get('claude-code'));
    st.decayAll(100);
    assert.equal(mark(), 'done');
    st.decayAll(200);
    assert.equal(mark(), null);
});
