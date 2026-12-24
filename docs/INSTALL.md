# Install GlanceAgent

GlanceAgent shows what your Claude Code and OpenCode sessions are doing, as
small icons in the GNOME top bar: working, waiting for you, or done.

## You need

* GNOME 46 to 51 on Wayland. Check with `gnome-shell --version`. GNOME 47 is not
  tested.
* Claude Code, or OpenCode 2 or newer.
* Python 3.9 or newer (already there on most distros; on Arch:
  `sudo pacman -S python`).

## Install

1. Get it and open a terminal in its folder:

   ```bash
   git clone https://github.com/tsvlgd/glanceagent.git
   cd glanceagent
   ```

2. See what it would change, then install:

   ```bash
   ./glanceagent install --dry-run
   ./glanceagent install
   ```

3. Log out and back in.
4. Send a message in Claude Code or OpenCode. Its icon appears in the top bar.
   Restart OpenCode and its background server once, so it loads the plugin
   (`opencode service restart`).

It needs no root. You can delete the folder afterwards.

## Turn it on and off

Use Extension Manager or the Extensions app, like any other extension. Its
settings are there too.

## If something does not work

```bash
~/.local/bin/glanceagent doctor
```

It checks every link and says how to fix a broken one. It never prints your
prompts, so you can paste its output into
an [issue](https://github.com/tsvlgd/glanceagent/issues).

## What it changes

| Where | What |
| --- | --- |
| `~/.local/share/gnome-shell/extensions/glanceagent@mehfooj.dev` | The extension |
| `~/.claude/settings.json` | 11 hook entries. Your own hooks stay, and a backup is saved beside the file first |
| `~/.config/opencode/plugins/ai-activity-monitor.js` | The OpenCode plugin |
| `~/.local/share/ai-activity-monitor` | The Claude Code hook and a copy of these tools |
| `~/.local/bin/glanceagent` | The command |
| GNOME's list of extensions | GlanceAgent is added and switched on |

Nothing is sent anywhere. Reports about your sessions stay in a private folder
in memory and are gone when you log out.

## Remove it

```bash
~/.local/bin/glanceagent uninstall
```

The backups of your Claude Code settings (`settings.json.aimon-backup-*`) stay.

## Known limits

* GNOME on Wayland only. KDE and other desktops do not work.
* The button that opens a session switches to the right tab in GNOME Terminal.
  In other terminals it brings the window forward.
* With a fullscreen window or Do Not Disturb on, you may not see that an agent
  waits for your approval.
* With several monitors, the icons are on the main one.

Claude and OpenCode are trademarks of their owners. GlanceAgent is not
affiliated with them.
