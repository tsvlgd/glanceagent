# Connect an agent

An adapter reports what one agent does. It runs inside or beside the agent and
appends events to a file; the extension does the rest. This page is the contract
every adapter keeps. The events are listed in [EVENTS.md](EVENTS.md).

## Rules

1. **Never disturb the agent.** Print nothing, always succeed, and catch every
   error. A missing file or a full disk loses an event, never a prompt.
2. **Never hold it up.** Claude Code waits for its hook, so the hook does no
   network calls and waits at most half a second for a lock. OpenCode does not
   wait for its plugin.
3. **Say little.** One line per event. Never write file contents or tool output,
   except the first line of the error when a tool fails. Remove secrets with the
   shared patterns, and shorten the home folder to `~`.
4. **Write safely.** One file per session, readable by the user only (`0600` in a
   `0700` folder). When several processes can write to one file, take the lock on
   `<file>.lock`. Shorten a file only while holding it.
5. **Report the whole turn.** At least `session_start`, `prompt`,
   `turn_complete` or `turn_error`, and `session_end`. For an agent that asks for
   approval also `permission`, and an event that shows the answer.
6. **Name what waits.** Send `request` when the agent gives a prompt an id, and
   `agent` for a subagent. Mark a vague reminder with `notice`.
7. **Say which version you are.** Send the schema version in `v` on every line and
   your own release in `adapter` on `session_start`. Keep the release in a
   constant with the value `source`, never in a file that has to be read for an
   event. `scripts/build_release.py` replaces it; add your file to `ADAPTERS` there.
   What may change without a new schema version is in
   [EVENTS.md](EVENTS.md#versions).
8. **Name the right process.** `pid` is the process that runs this session, and no
   other at the same time. If one server runs them all, set `clientComm` in
   `lib/providers.js`. If you are not sure, leave `pid` out.

## Add one

1. Write the adapter in `adapters/<agent>/`.
2. Add one entry to `lib/providers.js`: name, icon, its own version for a dark top
   bar if it needs one, and how the agent titles its terminal tab. Nothing in `lib/core` changes.
3. Record a real session as a fixture and add the adapter to `ADAPTERS` in
   `tests/integration/conformance.test.js`. See below.
4. Teach `scripts/install.sh`, `scripts/uninstall.sh` and `scripts/doctor.py`
   about it.

## Record a session

Agents change what they report. `tests/integration/conformance.test.js` replays
recordings of real sessions through the adapters and checks every step. When a
new version of an agent is out, record it:

```bash
scripts/record_session.py claude     # needs a signed in Claude Code, takes about three minutes
scripts/record_session.py opencode   # needs OpenCode 2, uses a pretend model
npm test
```

The script answers every prompt itself in a temporary folder and writes
`tests/fixtures/<agent>-<version>.json`. If it stops because an event never came,
the agent has changed there. Claude Code uses a little of your plan and keeps the
session in its history.

Each step holds the event (`event`), what the user has in front of them after it
(`now`), and the questions and approvals still open (`waits`). The script removes
ids, paths, prompts, file contents and tool output, and puts `PRIVATE` in their
place; the test fails when an adapter reports that word. Read the file before you
publish it: check that nothing of yours is left and that `now` and `waits` are
true.

## What the tests check

| Rule | Test |
| --- | --- |
| Silent, always succeeds, bounded wait | `EndToEndProcessTests` in `tests/python/test_claude_hook.py` |
| Secrets removed the same way everywhere | `tests/redaction_vectors.json` |
| Nothing lost with many writers | `ConcurrencyTests` in `tests/python/test_claude_hook.py` |
| Every part of a release has the same version | `test_every_part_has_the_same_version` in `tests/python/test_release.py` |
| Real sessions give the right states and texts, and every session ends | `tests/integration/conformance.test.js` |
| Rare and older cases | `tests/integration/contract.test.js` |
