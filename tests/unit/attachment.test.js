// Which sessions of a shared server are still shown in a window. Every unsure
// case must keep the session: a hidden approval is worse than a stale icon.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {attachment, unexplainedClients} from '../../extension/glanceagent@mehfooj.dev/lib/core/attachment.js';

const session = (key, projectDir, state = 'completed') => ({key, projectDir, cwd: projectDir, state});
const client = (pid, cwd) => ({pid, cwd});

test('seen live: the server brought back a session of a closed window, and it asks', () => {
    const one = session('one', '/a'), two = session('two', '/b', 'waiting');
    const clients = [client(10, '/a')];
    assert.deepEqual(attachment(two, [one, two], clients), {client: null, maybe: null, detached: true});
    assert.deepEqual(attachment(one, [one, two], clients), {client: 10, maybe: null, detached: false});
});

test('a client nobody can explain may be showing the question: keep it', () => {
    const one = session('one', '/a'), two = session('two', '/b', 'waiting');
    assert.deepEqual(attachment(two, [one, two], [client(10, '/a'), client(11, '/c')]), {client: null, maybe: 11, detached: false});
    // Two clients in one folder, one session there: the other shows something else.
    assert.equal(attachment(two, [one, two], [client(10, '/a'), client(11, '/a')]).detached, false);
    assert.equal(attachment(two, [two], [client(10, '/a')]).maybe, 10);
});

test('no client at all: nobody can answer', () => {
    assert.equal(attachment(session('two', '/b', 'waiting'), [], []).detached, true);
});

test('a working session is never detached, a finished one is as soon as its folder is empty', () => {
    assert.equal(attachment(session('w', '/b', 'working'), [], []).detached, false);
    assert.equal(attachment(session('c', '/b', 'completed'), [], [client(10, '/c')]).detached, true);
});

test('a client below the project folder belongs to it, a folder with the same prefix does not', () => {
    assert.equal(attachment(session('s', '/a', 'waiting'), [], [client(10, '/a/src')]).client, 10);
    assert.equal(attachment(session('s', '/a', 'waiting'), [], [client(10, '/ab')]).client, null);
});

test('each session explains one client, whatever the order', () => {
    const outer = session('outer', '/a'), inner = session('inner', '/a/b');
    for (const others of [[outer, inner], [inner, outer]]) {
        for (const clients of [[client(1, '/a/b'), client(2, '/a')], [client(2, '/a'), client(1, '/a/b')]])
            assert.deepEqual(unexplainedClients(clients, others), []);
    }
    assert.equal(unexplainedClients([client(1, '/a'), client(2, '/a')], [outer, inner]).length, 1);
});
