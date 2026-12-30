# Install GlanceAgent

GlanceAgent shows what your Claude Code and OpenCode sessions are doing, as
small icons in the GNOME top bar: working, waiting for you, or done. This is an
early beta.

## You need

* GNOME 46 to 51 on Wayland. Check with `gnome-shell --version`. GNOME 47 is not
  tested.
* Claude Code, or OpenCode 2 or newer. Codex is planned and does not work yet.
* Python 3.9 or newer (already there on most distros; on Arch:
  `sudo pacman -S python`).

## Install

1. Paste this into a terminal:

   ```bash
   curl -fsSL https://tsvlgd.github.io/glanceagent/get.sh | bash
   ```

   It downloads the newest release, checks the download and installs it. To see
   what it would change first, run:

   ```bash
   curl -fsSL https://tsvlgd.github.io/glanceagent/get.sh | bash -s -- --dry-run
   ```

2. Log out and back in.
3. Send a message in Claude Code or OpenCode. Its icon appears in the top bar.
   Restart OpenCode and its background server once, so it loads the plugin
   (`opencode service restart`).

It needs no root. To update, run the install command again, then repeat steps 2
and 3.

### With git

```bash
git clone https://github.com/tsvlgd/glanceagent.git
cd glanceagent
./glanceagent install --dry-run
./glanceagent install
```

The first install line only shows what would change. Then go on with step 2
above. You can delete the folder afterwards.

## Upgrade from ai-activity-monitor

GlanceAgent used that name on disk before. Installing moves such an install
over: the hook entries in every Claude Code settings file it had changed, the OpenCode plugin, the tools and the reports. Your own hooks and files
stay as they are.

Agents that are open during the upgrade keep working, and you keep seeing them.
For them one small file stays, `~/.local/share/ai-activity-monitor/aimon_hook.py`.
It passes events on to the new hook, and `glanceagent uninstall` removes it.

If you connected Claude Code in another settings folder and it was not moved, run
`CLAUDE_CONFIG_DIR=<folder> glanceagent install --claude`.

If the upgrade was interrupted, run it again.

## Turn it on and off

Use Extension Manager or the Extensions app, like any other extension. Its
settings are there too.

## Change how it looks

```bash
glanceagent config
glanceagent config get size
glanceagent config set size 28
glanceagent config reset size
glanceagent settings
```

The first lists every setting with its value, what it can be and what it does. The
last opens the settings window. `glanceagent config reset` without a name puts
everything back to the default, also icons you moved.

If the command is not found, write `~/.local/bin/glanceagent`. A change shows at
once, without logging out. These are the ones people change most:

| Name | What it can be | What it does |
| --- | --- | --- |
| `size` | 0 to 64 | Size of the icons in pixels, in the top bar and on the desktop. 0 fits the top bar |
| `float` | on or off | Icons float on the empty desktop |
| `show-on` | desktop or always | Desktop icons under windows, or above every app |
| `edge` | left or right | Where desktop icons line up when they do not float |
| `hide-idle` | on or off | Show an icon only while its agent is busy, waits for you or just finished |
| `fullscreen` | on or off | Approvals and questions also show over fullscreen apps and in Do Not Disturb |
| `notify-done` | on or off | A notification when an agent is done |
| `notify-error` | on or off | A notification when an agent reports an error |

The top bar never gets higher. A size that does not fit in it shows on the desktop
only.

Your coding agent can do this for you, because `glanceagent config` explains itself.
Ask it for example: "Make the GlanceAgent icons smaller and stop them floating."
A wrong name or value changes nothing and says what is possible.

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
| `~/.claude/settings.json` | 11 to 13 hook entries, depending on the version of Claude Code. Your own hooks stay, and a backup is saved beside the file first |
| `~/.config/opencode/plugins/glanceagent.js` | The OpenCode plugin |
| `~/.local/share/glanceagent` | The Claude Code hook and a copy of these tools |
| `~/.local/bin/glanceagent` | The command |
| GNOME's list of extensions | GlanceAgent is added and switched on |

Nothing is sent anywhere. Reports about your sessions stay in a private folder
in memory and are gone when you log out.

## Remove it

```bash
~/.local/bin/glanceagent uninstall
```

The backups of your Claude Code settings (`settings.json.glanceagent-backup-*`,
earlier `settings.json.aimon-backup-*`) stay.

## Known limits

* GNOME on Wayland only. KDE and other desktops do not work.
* The button that opens a session switches to the right tab in GNOME Terminal.
  In other terminals it brings the window forward.
* With several monitors, the top bar and its icons are on the main one, as GNOME
  does it.

Claude and OpenCode are trademarks of their owners. GlanceAgent is not
affiliated with them.
