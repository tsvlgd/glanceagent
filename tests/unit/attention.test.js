// An unanswered question asks again once a minute; nothing else does.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {SessionStore} from '../../extension/glanceagent@mehfooj.dev/lib/core/store.js';
import {nextReminder, REMIND_SECONDS} from '../../extension/glanceagent@mehfooj.dev/lib/core/attention.js';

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
