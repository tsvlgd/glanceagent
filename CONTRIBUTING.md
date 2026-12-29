# Contributing

Bug reports and ideas are welcome as
[issues](https://github.com/tsvlgd/glanceagent/issues). For a bug, please paste
the output of `glanceagent doctor`.

## Set up

You need git, Node 22 or newer, Python 3.9 or newer, and the GNOME Shell and GLib
tools (`gsettings`, `glib-compile-schemas`). Then run `npm ci` once; it installs
the linter, the only package used.

## Test

```bash
npm test                              # Node and Python tests
npm run lint
scripts/container-test.sh fedora-43   # a real GNOME Shell in a container (Docker)
```

To try a change in a private GNOME Shell that never touches your desktop:

```bash
AIMON_HEADLESS=1 scripts/dev-nested.sh 1600x900
scripts/devctl.sh state
```

`container-test.sh` removes its image when it ends and trims Docker's build cache to
3 GB. Set `AIMON_BUILD_CACHE_MAX` for another limit.

Every pull request runs the tests on GitHub. A change that can affect the
extension also runs on Ubuntu 24.04 and 26.04, Debian 13, Fedora 43 and 45, and
Arch.

### Long use

Every night GitHub feeds the extension 45 minutes of dense use, about 120,000
events, and fails when something grows (`tests/stress/long_run.py`). To run it
yourself, for example for 10 minutes:

```bash
AIMON_LONG_RUN=10 scripts/container-test.sh ubuntu-24.04
```

It compares moments when all sessions have ended, after the first rounds and at
the end:

| What | May grow by | First result, 8 minutes and 21,900 events on GNOME 46 |
| --- | --- | --- |
| Sessions still remembered | 0 | 0 |
| Things on the screen (actors) | 5 | 8 fewer, of 2156 |
| Open files | 5 | 0, of 56 |
| Memory private to the shell | 25 MB | 1.4 MB, of 132 MB |
| Processor use with nothing to show | 5 points | 0.2 points, of 0.6 percent of a core |

The test shell draws in software and has no screen to pace it, so its processor
use while agents work (75 to 94 percent of a core here) says nothing about a real
desktop and has no limit.

## Release

Push a version tag such as `v0.2.0`. GitHub runs every test on the exact files a
user downloads and then prepares a draft release with their checksums. Read it
and press Publish.

## Rules

* `lib/core` stays free of GNOME imports, so Node can test it.
* The hook and the plugin never print, never fail and never hold up the agent.
* Everything created in `enable()` is released in `disable()`.
* A new event kind needs a mapping in the adapter, a case in
  `lib/core/model.js`, a row in [docs/EVENTS.md](docs/EVENTS.md) and tests.
* Commit messages follow [Conventional Commits](https://www.conventionalcommits.org).
