// Attachment: does any window still show this session? Only for agents whose
// sessions live in a shared server (OpenCode): the server can keep a session
// alive, even waiting for an answer, after its last window was closed, or bring
// it back after a restart. Pure, so Node tests cover it.
//
// clients are the running client processes: {pid, cwd}. A client shows one
// session at a time, normally one of the folder it runs in, but it can also
// have opened a session of another folder. Every unsure case keeps the
// session: hiding a question the user must answer is worse than a stale icon.

import {State} from './model.js';

const folder = s => s.projectDir || s.cwd || '';

function inside(cwd, dir) {
    return Boolean(cwd && dir) && (cwd === dir || cwd.startsWith(`${dir.replace(/\/+$/, '')}/`));
}

// Clients that no session in `others` can explain, each session explaining at
// most one client.
export function unexplainedClients(clients, others) {
    const explains = new Map(); // session -> client
    const assign = (client, tried) => {
        for (const s of others) {
            if (tried.has(s) || !inside(client.cwd, folder(s)))
                continue;
            tried.add(s);
            if (!explains.has(s) || assign(explains.get(s), tried)) {
                explains.set(s, client);
                return true;
            }
        }
        return false;
    };
    return clients.filter(c => !assign(c, new Set()));
}

// sessions: the live sessions of the same agent, this one included or not.
// Returns {client, maybe, detached}:
//   client    pid of the client that sits in the session's folder, else null
//   maybe     pid of a client that could be showing it, else null
//   detached  no window shows it, as far as can be proven
export function attachment(session, sessions, clients) {
    const own = clients.find(c => inside(c.cwd, folder(session)));
    if (own)
        return {client: own.pid, maybe: null, detached: false};
    if (session.state === State.WORKING)
        return {client: null, maybe: null, detached: false}; // the server keeps working without a client
    if (session.state !== State.WAITING)
        return {client: null, maybe: null, detached: true};
    const left = unexplainedClients(clients, sessions.filter(s => s.key !== session.key));
    return {client: null, maybe: left[0]?.pid ?? null, detached: left.length === 0};
}
