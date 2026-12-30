# GlanceAgent

See what Claude Code and OpenCode are doing, right in your GNOME top bar.

![GlanceAgent in the top bar, with a card that shows an agent waiting for approval](docs/glanceagent.png)

* **Working:** the icon moves gently, in small steps.
* **Needs you:** the icon hops and says "need you!". An
  amber capsule opens around it: a padlock means the agent asks for approval, a
  question mark means it has a question. It stays until you have answered.
* **Done:** the icon hops a few times, then stays in a green capsule with a
  check until you have looked.
* **Failed:** the icon hops a few times and stays in a red capsule with
  an exclamation mark.

The icons also live on your empty desktop. You can switch either place off in the
settings.

Click an icon to see what the agent is doing and jump to its terminal. For a
session you are already looking at, you get no notification and no hop, only the
sign. The green and the red capsule then go after about 10 seconds.

## Install

You need GNOME 46 to 51 on Wayland, Python 3.9 or newer, and Claude Code or
OpenCode 2.

```bash
git clone https://github.com/tsvlgd/glanceagent.git
cd glanceagent
./glanceagent install
```

Log out and back in, then send your agent a message. Its icon appears in the top
bar. If OpenCode was already running, restart it once.

No root needed. Add `--dry-run` to see every change first. Turn it on and off in
Extension Manager like any other extension.

## Something not working?

```bash
~/.local/bin/glanceagent doctor
```

It checks each part and tells you how to fix what is broken. It never shows your
prompts. Still stuck? [Open an issue](https://github.com/tsvlgd/glanceagent/issues)
and paste the output.

## Remove it

```bash
~/.local/bin/glanceagent uninstall
```

## Good to know

* It is in active development. It is used every day on Ubuntu 24.04 with GNOME 46.
  Automatic checks also pass on Ubuntu 26.04, Debian 13, Fedora 43 and 45, and
  Arch. GNOME 47 is not tested.
* Everything stays on your computer. Nothing is sent anywhere.
* Approvals and questions also show over fullscreen windows and while Do Not
  Disturb is on. You can switch that off in the settings.
* "Open in Terminal" finds the right tab in GNOME Terminal. In other terminals it
  brings the window forward.

## More

[Install guide](docs/INSTALL.md) ·
[How it works](docs/ARCHITECTURE.md) ·
[Connect an agent](docs/ADAPTERS.md) ·
[Contributing](CONTRIBUTING.md)

GPL-2.0-or-later. Claude and OpenCode are trademarks of their owners, and their
logos are not covered by the licence. GlanceAgent is not affiliated with them.
