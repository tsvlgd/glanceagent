# GlanceAgent

See what Claude Code and OpenCode are doing, right in your GNOME top bar.

![GlanceAgent in the top bar, with a card that shows an agent waiting for approval](docs/glanceagent.png)

* **Working:** the icon tilts gently from side to side, with a small green dot.
* **Needs you:** the icon pulses and says "need you!". A sign sits on its corner: a
  padlock means the agent asks for approval, a speech bubble with a question mark
  means it has a question. The sign stays until you have answered.
* **Done:** the icon pulses a few times, then keeps a green check on its corner
  until you have looked.
* **Failed:** the icon pulses a few times and keeps a red triangle with an
  exclamation mark.

The icons also float on your empty desktop. Drag one anywhere and it floats on from
there. Drop it in a corner of the screen to keep it there; a double click lets it
float again. You can switch either place off in the settings.

Click an icon to see what the agent is doing and jump to its terminal. For a
session you are already looking at, you get no notification and no motion, only
the sign. The check and the red triangle then go after about 10 seconds.

## Install

This is an early beta. You need GNOME 46 to 51 on Wayland, Python 3.9 or newer,
and Claude Code or OpenCode 2.

```bash
curl -fsSL https://tsvlgd.github.io/glanceagent/get.sh | bash
```

Log out and back in, then send your agent a message. Its icon appears in the top
bar. If OpenCode was already running, restart it and its background server once
(`opencode service restart`).

No root needed. To see every change without making it, end the command with
`| bash -s -- --dry-run`. To update, run the install command again. Turn
GlanceAgent on and off in Extension Manager like any other extension.

Or install it with git:

```bash
git clone https://github.com/tsvlgd/glanceagent.git
cd glanceagent
./glanceagent install
```

## Change how it looks

```bash
glanceagent config set size 28
glanceagent config set float off
glanceagent config set fullscreen off
```

The first makes the icons smaller, in the top bar and on the desktop. The second
keeps the desktop icons still. The third stops approvals and questions from showing
over fullscreen apps and in Do Not Disturb.

A change shows at once, without logging out. If the command is not found, write
`~/.local/bin/glanceagent`.

`glanceagent config` lists every setting with its value and what it does, so your
coding agent can do this for you: just ask it. Prefer a window?
`glanceagent settings` opens the same settings there. [More about it](docs/SETTINGS.md)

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

* It is an early beta, so you may find rough edges. It is used every day on
  Ubuntu 24.04 with GNOME 46. Automatic checks also pass on Ubuntu 26.04, Debian
  13, Fedora 43 and 45, and Arch. GNOME 47 is not tested.
* It works with Claude Code and OpenCode. Codex is planned and does not work yet.
* Everything stays on your computer. Nothing is sent anywhere.
* Approvals and questions also show over fullscreen windows and while Do Not
  Disturb is on. You can switch that off in the settings.
* "Open in Terminal" finds the right tab in GNOME Terminal. In other terminals it
  brings the window forward.

## More

[Install guide](docs/INSTALL.md) ·
[Settings](docs/SETTINGS.md) ·
[How it works](docs/ARCHITECTURE.md) ·
[Connect an agent](docs/ADAPTERS.md) ·
[Contributing](CONTRIBUTING.md)

GPL-2.0-or-later. Claude and OpenCode are trademarks of their owners, and their
logos are not covered by the licence. GlanceAgent is not affiliated with them.
