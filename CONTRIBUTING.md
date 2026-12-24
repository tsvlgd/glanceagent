# Contributing

Bug reports and ideas are welcome as
[issues](https://github.com/tsvlgd/glanceagent/issues). For a bug, please paste
the output of `glanceagent doctor`.

## Set up

You need git, Node 24, Python 3.9 or newer, ESLint 9 or newer, and the GNOME Shell
and GLib tools (`gsettings`, `glib-compile-schemas`).

## Test

```bash
npm test                              # Node and Python tests
npm run lint
scripts/container-test.sh fedora-43   # a real GNOME Shell in a container (Docker)
```

To try a change in a private GNOME Shell that never touches your desktop:

```bash
glib-compile-schemas extension/glanceagent@mehfooj.dev/schemas
AIMON_HEADLESS=1 scripts/dev-nested.sh 1600x900
scripts/devctl.sh state
```

`container-test.sh` removes its image when it ends and trims Docker's build cache to
3 GB. Set `AIMON_BUILD_CACHE_MAX` for another limit.

Every pull request runs the tests on GitHub. A change that can affect the
extension also runs on Ubuntu 24.04 and 26.04, Debian 13, Fedora 43 and 45, and
Arch.

## Rules

* `lib/core` stays free of GNOME imports, so Node can test it.
* The hook and the plugin never print, never fail and never hold up the agent.
* Everything created in `enable()` is released in `disable()`.
* A new event kind needs a mapping in the adapter, a case in
  `lib/core/model.js`, a row in [docs/EVENTS.md](docs/EVENTS.md) and tests.
* Commit messages follow [Conventional Commits](https://www.conventionalcommits.org).
