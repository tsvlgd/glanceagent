# Changes

## 0.2.1 (30 December 2026)

* `glanceagent config` shows and changes every setting from the terminal, at once
  and without logging out. Your coding agent can use it too. `glanceagent settings`
  opens the settings window, which has the same settings in the same words.
* You can choose the size of the icons in the top bar. It is always the same on the
  desktop. What does not fit the top bar is limited in both places. A size you had
  chosen for the desktop now counts for both.

## 0.2.0 (30 December 2026, first beta)

* An icon keeps pulsing while an agent waits for your approval or an answer.
* A sign on the corner of the icon shows what the agent needs: a padlock, a speech
  bubble with a question mark or a red triangle, and a green check that stays until
  you have seen the result. Nothing in the bar moves when it comes or goes.
* The icons in the top bar are much larger and follow the height of your bar.
* The icons on the desktop have the same size and the same signs, on a square of
  light glass. You can choose another size in the settings.
* An icon you drag on the desktop floats on from where you drop it. Drop it in a
  corner of the screen to keep it there. A double click lets it float again.
* The padlock and the question mark stay until you have answered or pressed
  Dismiss, also when the window of the agent is already in front. A result or an error shows its sign
  there for about 10 seconds, without a motion or a notification.
* The OpenCode logo can be seen on a dark top bar.
* The logo in a notification sits on a light plate, so it can be seen in dark themes too.
* Approvals and questions also show over fullscreen windows and while Do Not
  Disturb is on. You can switch that off in the settings.
* The card says what is waiting for you, not just that something is. It opens on
  the session the sign on the icon is about.
* When you are in the OpenCode tab, you get no notification from it, also when
  OpenCode cuts a long title there. Focus terminal finds such a tab too.
* Cards and icons stay together on one monitor when you have several.
* The top bar no longer goes blank after the desktop stalls for a moment. If an
  icon is ever drawn wrongly, GlanceAgent repairs the bar by itself.
* The icon of a working agent tilts in small, slow steps, so that the desktop has
  less to do while an agent works.
* After Esc or a refused approval the icon stops asking or working at once. For
  Claude Code this needs version 2.1.335 or later.
* A session whose agent was killed goes away, and so does an old one that Claude
  Code left with clear or resume.
* Agents are found in more setups, such as Claude Code run by node or under
  another name. The icons on the desktop also show with a live wallpaper and
  with older desktop icon extensions.
* When the hook, the plugin and the extension do not fit together, GlanceAgent
  tells you, and `glanceagent doctor` says what to update.
* One line in a terminal installs the newest release, after checking the download.
* The Claude Code hook never waits long, so it cannot hold up a prompt.
* A subagent that needs your approval keeps asking after the main agent is done.
  Anything else a subagent does no longer changes a finished session.
* Everything on disk is now called glanceagent. Installing moves an earlier
  ai-activity-monitor install over, and sessions that are open keep working.
