# How it works

Each agent reports what it does through a small adapter: a hook for Claude Code,
a plugin for OpenCode. The adapter writes one line per event to a private file in
memory. The extension reads those lines, works out the state of each session and
draws the icons, the card and the notifications.

## Components

```
 Claude Code session                        OpenCode server (shared, all sessions)
   hook events (stdin JSON)                   event bus (ctx.event.subscribe)
          |                                             |
 adapters/claude-code/glanceagent_hook.py   adapters/opencode/glanceagent.js
   map to normalized event                    map to normalized event
          \                                     /
           \   append one JSON line per change /
            v                                 v
   $XDG_RUNTIME_DIR/glanceagent/spool/<provider>--<session>.jsonl
                              |
                Gio.FileMonitor (lib/spool.js)
                              |
           SessionStore (lib/core/store.js, pure)
             reduceSession (lib/core/model.js)
             decideNotification (lib/core/policy.js)
                              |
        extension.js (orchestrator, liveness sweep, decay timer)
         /          |            |               \
 EdgeIndicators  PanelIndicators  PreviewCard    Notifier
 (desktop tiles, (top bar icons,  (lib/ui/        (lib/notifier.js)
  lib/ui/         lib/ui/          preview.js)
  indicators.js)  panel.js)           |
        |                     lib/windows.js (Open in Terminal: raise window, switch tab)
 lib/core/roaming.js (which tiles float, which stay in a corner)
 lib/desktopstate.js (which areas windows cover)
```

| Layer | Files | Responsibility |
| --- | --- | --- |
| Claude Code adapter | `adapters/claude-code/glanceagent_hook.py` | Map hook payloads to normalized events. Record the agent PID and terminal identity. Redact secrets. Never print, always exit 0. |
| OpenCode adapter | `adapters/opencode/glanceagent.js` | Subscribe to the v2 event bus. Ignore streaming deltas. Fold subagent sessions into their root. One writer per server process. |
| Session state store | `lib/core/store.js`, `lib/core/model.js` | Pure reducer from events to session records. Aggregation per provider. Pending prompts are tracked per agent and, where the agent names it, per request. No GObject imports, so Node tests run it unchanged. |
| Activity manager | `extension.js` | Wires spool, store, liveness, decay, notifications and UI. Owns every timer and signal and releases them in `disable()`. |
| Notification integration | `lib/core/policy.js`, `lib/core/presence.js`, `lib/notifier.js` | Pure spam policy, a pure "is the user already watching this session" check, and the GNOME MessageTray. One notification per session, replaced in place. |
| Presentation | `lib/ui/indicators.js`, `lib/ui/panel.js`, `lib/ui/preview.js`, `lib/ui/motion.js`, `lib/ui/mark.js`, `lib/core/attention.js`, `lib/core/steps.js`, `lib/core/markart.js`, `lib/core/barsize.js`, `lib/core/bar.js`, `lib/core/roaming.js`, `lib/desktopstate.js`, `stylesheet.css` | Desktop icons (tiles in the code) that float in play mode and stay in a corner of the screen when dropped there, top bar icons placed anywhere on the bar with a "done" or "needs you" bubble, motion by state (small steps while working, pulsing without a pause while a question waits, four pulses for a result or an error, still when idle), a sign for what the agent needs on the top right corner of the logo and of the desktop icon (padlock, speech bubble, triangle, check), the logo version that can be seen on the bar, a focus safe preview card 380 px wide, hover labels. |
| Settings | `schemas/`, `prefs.js`, `lib/core/settingslist.js`, `scripts/config.py` | The schema holds every setting with its name, explanation and limits. The settings window and `glanceagent config` both read them from there and write the same keys, so a change in one shows in the other. A test compares the two lists. |
| Provider registry | `lib/providers.js` | Name, icon, order and liveness strategy per agent. Adding an agent means one adapter plus one entry here. |

## Key decisions

1. **GNOME Shell extension for presentation.** On Wayland only the
   compositor can draw always on top edge chrome, raise another client's
   window, and observe stage input without a grab. A separate GTK app
   cannot do any of these reliably.
2. **Spool files instead of D-Bus or sockets.** Adapters append to per
   session JSONL files in the per user tmpfs runtime dir (mode 0700 dir,
   0600 files). Writers never block on the desktop being up, and the
   extension rebuilds full state by replaying the files after a shell
   restart. Files are compacted at 256 KiB (first line plus last 200 lines).
3. **Event driven, with process checks only for liveness.** State comes from
   agent lifecycle events. A slow sweep every 4 seconds checks that the agent
   process still exists (PID plus comm plus start time, so a recycled PID is
   not mistaken for the agent). That catches a terminal closed hard, where no
   `SessionEnd` hook can run.
4. **Shared server providers.** OpenCode 2.x hosts every session in one
   background server, so the plugin PID says nothing about a single session.
   A session counts as attached while an `opencode` client process runs in
   the session directory. A detached idle session ends quietly after 20
   seconds. One that waits for an answer is set aside instead, unless a
   client could be showing it, and returns with its window. Only the server dying is reported as unexpected.
5. **One icon per provider.** Several sessions of the same agent share one
   icon with a count, and the preview has a session switcher. Icons are never
   repeated, on the desktop or in the top bar.
6. **Focus safety.** Tiles and preview buttons never take key focus
   (`can_focus: false`). On Wayland, presses on application windows never reach
   the shell's stage handlers, so while the card is open a transparent click
   catcher sits under it and closes it on any outside click (the closing click
   is consumed, like a GNOME popover). Terminal focus happens only on an
   explicit Open in Terminal click.
7. **Fullscreen.** The layout manager owns a wrapper actor's visibility
   (`trackFullscreen`), and the extension owns the inner stack's visibility,
   so an agent event during a fullscreen video can never show the tiles again.
   The preview closes when a window goes fullscreen.
8. **Two surfaces.** Top bar icons are visible from every window. Desktop tiles
   live on the desktop layer of the current workspace: `lib/desktopstate.js`
   reports which areas application windows cover and a tile hides where it is
   covered (`show-on` `always` puts them above every app).
9. **Parked and roaming tiles.** In play mode, desktop tiles roam the empty
   desktop and bounce off each other. Where a tile is dropped is saved per
   provider in `tile-positions`, and it roams on from there. A place within 80
   pixels of two edges of the screen is a corner: there it is parked, keeps its
   state motion but does not roam, and roaming tiles bounce off it. A double
   click on a parked tile, or Release all in the preferences, removes the saved
   position. While tiles do not roam they stay at their saved place. The rule
   lives in the pure `lib/core/roaming.js` so Node tests cover it.
10. **One texture for the bar.** GNOME draws the whole top bar through one
   texture sized to everything in it, so a single icon at an impossible place
   blanks every item. An icon that moves in it also has the whole bar
   drawn again for every frame. The motion of a working agent, which can last for
   many minutes, and of one that waits is therefore fewer than six steps a second
   (`lib/core/steps.js`), all icons in the same frame and on one timer that runs
   only while an icon moves. There is never a repeating animation, which breaks
   after a stall. As a safety net,
   a check every 4 seconds looks at what our icons paint: impossible once, they
   are taken out and put back; twice, they stay out until the next login and one
   notification says so. Agents keep notifying.

## State machine

States: `idle`, `working`, `waiting`, `completed`, `error`, `ended`.

| Event | Transition |
| --- | --- |
| `session_start` | new session to `idle`; with `clear` always, with `resume` unless a question is open |
| `prompt` | to `working`, turn timer starts |
| `activity`, `tool_start` | to `working` (tool start also counts active tools) |
| `tool_end`, `tool_error` | stays `working`; clears `waiting` |
| `permission`, `input_needed` | to `waiting` (approval or input) |
| `permission_resolved` | `waiting` to `working` |
| `turn_complete` | to `completed`, sets the turn boundary |
| `turn_error` | to `error` |
| `turn_interrupted` | to `idle` |
| `idle_hint` | `working` to `idle`; an open question stays |
| `session_end` | to `ended`, removed after 2.5 seconds |
| `process_gone` (synthesized) | to `ended`, flagged unexpected |
| another session was opened in the same process with `clear` or `resume`, and this one is silent for a minute | to `ended`, quietly; never while it waits or runs a tool, and it returns if it reports again |
| no event for 20 minutes, or 2 hours while a tool runs | `working` to `idle`; the end of that tool continues the turn |
| decay timer | `completed` or `error` back to `idle` after the hold time |

Late events whose timestamp is older than the last turn boundary are ignored,
because parallel hook processes can deliver them out of order.

## Notification policy

Notify on: approval or input needed (urgent), error (urgent), completion of
a turn of at least 15 seconds, unexpected termination. Old events
read again after a restart are silent, but a question that is still open is shown
again. The same result for the same session within 30
seconds is suppressed; approvals and questions never are. Each session owns at most one notification, replaced
in place, and an approval notification is withdrawn as soon as the agent moves
on. Approvals and questions are shown over fullscreen windows and under Do Not
Disturb too, unless `approvals-get-through` is off.

Presence: when the user is already looking at the session, a new attention
state is marked as seen at once, so there is no notification, no bounce and no
bubble. Looking means the focused window's process is an ancestor of the
session's process and, for a terminal, the active tab's title (the window
title) equals the session title; for an editor such as VS Code the window
title names the project folder. Switching to that tab or window later also
counts as seeing it and withdraws its notification. Every unsure case notifies.

The top bar icon takes its sizes from the real height of the bar (the pure
`lib/core/barsize.js`): the logo takes nine tenths of the height, 36 of 40, and the
sign on its corner is 22. That leaves no room to move up, so a working icon tilts and
one that needs the user gets smaller and comes back (`lib/core/steps.js`). The logo
has a narrow gap around the sign through which the bar shows, so it works on any
bar. A sign reaches into the space beside the icon and moves nothing. When an icon
with a number of sessions stands beside the clock, as much empty room is added on
the other side of the clock, so the clock keeps its place.

The user can choose the size of the logo (`logo-size`). It is always the same in both
places: a number above those nine tenths is limited in the top bar and on the desktop.
The extension writes that limit to `size-limit`, so that the settings window and the
command can say what is used.

A desktop icon has the logo in the same size, on a square of light
glass. The colour of the wallpaper is not known, and the icon can move,
so the glass keeps every logo readable and the sign has a white ring.

The sign on the icon does not go with the motion, because a window in front does
not prove that the user reads that session. An approval or a question keeps its
sign until it is settled, dismissed or the session ends, also when seen. A
result or an error that arrives while the user looks keeps its sign for 10
seconds. One that arrived unseen keeps it until it is seen, plus 2 seconds, or
until the hold time ends. Dismiss removes any sign at once. Among several sessions an
approval comes first, then what was not seen yet. The hover label, the accessible
name and the card speak of the same session (`markedSession` in the pure
`lib/core/attention.js`). One timer ends signs and repeats reminders, and it runs
only while one of them is due.

The rule is `isWatching` in the pure `lib/core/presence.js`; `focusInfo` in
`lib/windows.js` describes the focused window.

The event format is described in [EVENTS.md](EVENTS.md), the rules for an adapter
in [ADAPTERS.md](ADAPTERS.md).
