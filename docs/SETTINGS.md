# Change how it looks

```bash
glanceagent config
glanceagent config get size
glanceagent config set size 28
glanceagent config reset size
glanceagent settings
```

The first lists every setting with its value, what it can be and what it does. The
last opens the settings window. It comes with GNOME, you need no other app for it.
`glanceagent config reset` without a name puts everything back to the default, also
icons you moved.

![The list of settings in a terminal, and a new size](img/config-terminal.png)

![The settings window](img/settings-window.png)

The window and the command are the same settings, in the same words. Change one in
the window and the command shows it at once, and the other way round.

If the command is not found, write `~/.local/bin/glanceagent`. A change shows at
once, without logging out. These are the ones people change most:

| Name | What it can be | What it does |
| --- | --- | --- |
| `size` | 0 to 64 | Size of the icons in pixels, always the same in the top bar and on the desktop. 0 fits the top bar |
| `top-bar` | on or off | Icons in the top bar |
| `desktop-icons` | on or off | Icons on the desktop |
| `float` | on or off | Icons float on the empty desktop |
| `show-on` | desktop or always | Desktop icons under windows, or above every app |
| `edge` | left or right | Where desktop icons line up when they do not float |
| `hide-idle` | on or off | Show an icon only while its agent is busy, waits for you or just finished |
| `fullscreen` | on or off | Approvals and questions also show over fullscreen apps and in Do Not Disturb |
| `notify-done` | on or off | A notification when an agent is done |
| `notify-error` | on or off | A notification when an agent reports an error |

![Size 0, 28 and 20, in the top bar and on the desktop](img/sizes.png)

The smallest icon is 16 pixels, so 1 to 15 count as 16. The largest is what fits your
top bar, 36 in a bar of 40. A larger number is limited in both places, and the
command and the window say so: "44 asked, 36 used".

Your coding agent can do this for you, because `glanceagent config` explains itself.
Ask it for example: "Make the GlanceAgent icons smaller and stop them floating."
A wrong name or value changes nothing and says what is possible.

