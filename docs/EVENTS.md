# Normalized event schema (v1)

Every adapter appends one JSON object per line to
`$XDG_RUNTIME_DIR/glanceagent/spool/<provider>--<session>.jsonl`
(override with `AIMON_SPOOL_DIR`). The extension validates every line in
`parseEvent()` (`lib/core/model.js`) and drops anything malformed.

| Field | Type | Notes |
| --- | --- | --- |
| `v` | int | The schema version, `1`. See [Versions](#versions). |
| `ts` | float | Unix seconds with milliseconds. |
| `provider` | string | `[a-z0-9-]{1,32}`, for example `claude-code`, `opencode`. |
| `session` | string | Agent session id, at most 128 characters. |
| `kind` | string | One of the kinds below. |
| `detail` | string | Human text, clamped to 160 characters, control characters removed. |
| `tool` | string | Tool name when relevant. |
| `cwd` | string | Session directory. |
| `title` | string | Optional session title, as the agent shows it in the terminal tab. The Claude hook reads the newest `ai-title` record from the last 64 KiB of the transcript and sends it on `session_start`, `prompt`, `permission`, `input_needed`, `turn_complete` and `turn_error` (main agent only). The extension compares it with the focused tab title to stay quiet while the user watches. |
| `pid` | int | Agent process (Claude) or server process (OpenCode). Sent on `session_start` and `prompt`. Left out in a container with process numbers of its own. It stands for one session at a time, unless the agent has `clientComm` in `lib/providers.js`. |
| `reason` | string | For `session_start` (`startup`, `resume`, `clear`) and `session_end`. `resume` and `clear` say that the process turned to this session, so another one in the same `pid` ends once it is silent. If that `pid` was only a guess, a quiet session can leave the card this way until its next event. |
| `agent` | string | Which agent inside the session: a Claude `agent_id` or an OpenCode child session id, at most 64 characters. Pending approvals are tracked per agent. Empty means the main agent. |
| `request` | string | Optional, at most 64 characters: the tool call or prompt an event is about. OpenCode sends it, Claude Code does not. An event with a `request` settles only that prompt, so one answer cannot clear another one that still waits. Without it, any later event of the same agent settles all of its prompts. |
| `running` | list | Optional, on `turn_complete` and `turn_error`: ids of the subagents that still run, as in `agent`. An approval of a subagent outlives the turn of the main agent. Claude Code does not always report a refusal, so without its answer such an approval ends when this list is empty, and at the next prompt when the subagent is not in it. A list that holds anything but strings counts as missing. |
| `notice` | bool | Optional. The event only reminds of something that waits, with a vaguer text. It is used when nothing else waits and never replaces the text of a question or approval. |
| `term` | object | Optional terminal identity: `screen`, `service`, `program`, `window`. |
| `adapter` | string | Only on `session_start`: the release the adapter comes from, for example `0.2.0`, or `source` for a copy from a git checkout. The extension ignores it; `glanceagent doctor` reads it. |

## Versions

The hook, the plugin and the extension are installed separately, so an older one
can meet a newer one. `v` says whether they understand each other. It changes only
when they do not.

| Change | Schema version |
| --- | --- |
| A new optional field that an older extension can ignore | stays |
| A new kind, when the state is still right without that line | stays |
| Other words in `detail`, `tool` or `title` | stays |
| A field or kind is removed, renamed, or changes its type or meaning | goes up |
| A new field or kind without which the state would be wrong | goes up |

| Who is older | Same `v` | Different `v` |
| --- | --- | --- |
| The extension | Ignores fields it does not know and drops lines of a kind it does not know. Everything else works. | Drops every line of that adapter. |
| The adapter | Missing optional fields count as empty. Everything works. | Drops every line of that adapter. |

When a new line of a supported agent is dropped because of its `v`, the extension
shows an ordinary notification that says which side is older and what to do. Once
it was on the screen it does not come back until the next login. A dropped
`permission` or `input_needed` is different: the agent waits for the user, so it
gets the title, the urgency and the settings of any other question every time, but
not its text. There is one such notification per agent, and it goes away when the
question is settled. For this the names of these two kinds and the fields `session`,
`agent` and `request` keep their meaning in every schema version. Lines from
before the extension started do not count: they say nothing about what is
installed now. `glanceagent doctor` compares the installed parts and names the
older one.

To raise the version, change `SCHEMA_VERSION` in `lib/core/model.js` and in both
adapters in the same commit. The release version is not part of this: the build
writes it into all three, and a different release with the same `v` still works.

## Kinds and their sources

| Kind | Claude Code hook | OpenCode 2.x event |
| --- | --- | --- |
| `session_start` | `SessionStart` | `session.created`, `session.viewed`, first event of a session |
| `prompt` | `UserPromptSubmit` | `session.execution.started` (text from `session.inbox.enqueued`) |
| `activity` | `PreCompact` | `session.step.started`, `session.text.started`, `session.reasoning.started`, `session.retry.scheduled`, `session.compaction.started` |
| `tool_start` | `PreToolUse` | `session.tool.called` (name from `session.tool.input.started`) |
| `tool_end` | `PostToolUse` | `session.tool.success` |
| `tool_error` | `PostToolUseFailure` | `session.tool.failed` |
| `permission` | `PermissionRequest`, `Notification` permission_prompt | `permission.asked` (`action` and `resources`; older versions `permission` and `patterns`) |
| `input_needed` | `PreToolUse` and `PermissionRequest` for AskUserQuestion or ExitPlanMode, `Notification` elicitation | `session.tool.called` with tool `question`, `form.created`; older versions `question.asked` |
| `permission_resolved` | `SubagentStop` (Claude Code 2.1.311 or newer) for that subagent only, else inferred from the next tool event | `permission.replied`, `form.replied`, `form.cancelled`; older versions `permission.rejected`, `question.replied`, `question.rejected` |
| `turn_complete` | `Stop` (main agent only) | `session.execution.succeeded` (root session only) |
| `turn_error` | `StopFailure` (`error` field, for example `model_not_found`) | `session.execution.failed`, `session.error` |
| `turn_interrupted` | `Interrupt` (Claude Code 2.1.335 or newer: Esc, or No to an approval; from a subagent it is `permission_resolved`), `PostToolUseFailure` with `is_interrupt` | `session.execution.interrupted` |
| `idle_hint` | `Notification` idle_prompt | none |
| `session_end` | `SessionEnd` | `session.deleted`, `location.shutdown`, plugin dispose |

Subagents never complete their parent: Claude subagent `Stop` events carry
`agent_id` and are dropped, and OpenCode child sessions (`parentID`) are folded
into their root session.

Only the main agent has a state. What a subagent does after the main turn ended
changes nothing and alerts nobody. The one exception is an approval or question of
a subagent: it shows as its session asking, through `turn_complete`, `turn_error`
and the next `prompt`, until it is settled or the session ends. Then the main agent
shows again as it was, and a result that was not seen yet still counts as new. When
a turn has completed without a `running` list and the end of a subagent was never
reported, the next `prompt` ends such an approval, because a refusal goes
unreported. Before a turn has completed this is not known, and the approval
stays. When `turn_interrupted` ends a turn, it ends these too.

## Privacy

Adapters never write file contents or tool output, except the first line of the
error when a tool fails. Commands and prompts are
reduced to one line, the home directory becomes `~`, and obvious
secrets (bearer tokens, `api_key=`, `token:`, `ghp_`, `sk-`, URL credentials)
become `[redacted]`. A command is named by the description the agent gives it,
as Claude Code itself shows it. Without one, the line shows the first step of the
command: setup in front of it (`cd`, `set`, plain assignments, comments) and
everything after the first pipe or separator are left out. An approval shows the
description and the command as written. Text Claude Code submits by itself is named ("Message from
another agent", "Background task update"), and context blocks in front of a
typed prompt are skipped. Prompt previews can be hidden in the preview card with
the `show-prompt-text` setting.
