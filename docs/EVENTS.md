# Normalized event schema (v1)

Every adapter appends one JSON object per line to
`$XDG_RUNTIME_DIR/glanceagent/spool/<provider>--<session>.jsonl`
(override with `AIMON_SPOOL_DIR`). The extension validates every line in
`parseEvent()` (`lib/core/model.js`) and drops anything malformed.

| Field | Type | Notes |
| --- | --- | --- |
| `v` | int | Always `1`. |
| `ts` | float | Unix seconds with milliseconds. |
| `provider` | string | `[a-z0-9-]{1,32}`, for example `claude-code`, `opencode`. |
| `session` | string | Agent session id, at most 128 characters. |
| `kind` | string | One of the kinds below. |
| `detail` | string | Human text, clamped to 160 characters, control characters removed. |
| `tool` | string | Tool name when relevant. |
| `cwd` | string | Session directory. |
| `title` | string | Optional session title, as the agent shows it in the terminal tab. The Claude hook reads the newest `ai-title` record from the last 64 KiB of the transcript and sends it on `session_start`, `prompt`, `permission`, `input_needed`, `turn_complete` and `turn_error` (main agent only). The extension compares it with the focused tab title to stay quiet while the user watches. |
| `pid` | int | Agent process (Claude) or server process (OpenCode). Sent on `session_start` and `prompt`. Left out in a container with process numbers of its own. |
| `reason` | string | For `session_start` (`startup`, `resume`, `clear`) and `session_end`. |
| `agent` | string | Which agent inside the session: a Claude `agent_id` or an OpenCode child session id, at most 64 characters. Pending approvals are tracked per agent. Empty means the main agent. |
| `request` | string | Optional, at most 64 characters: the tool call or prompt an event is about. OpenCode sends it, Claude Code does not. An event with a `request` settles only that prompt, so one answer cannot clear another one that still waits. Without it, any later event of the same agent settles all of its prompts. |
| `notice` | bool | Optional. The event only reminds of something that waits, with a vaguer text. It is used when nothing else waits and never replaces the text of a question or approval. |
| `term` | object | Optional terminal identity: `screen`, `service`, `program`, `window`. |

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
| `permission_resolved` | (inferred from the next tool event) | `permission.replied`, `form.replied`, `form.cancelled`; older versions `permission.rejected`, `question.replied`, `question.rejected` |
| `turn_complete` | `Stop` (main agent only) | `session.execution.succeeded` (root session only) |
| `turn_error` | `StopFailure` (`error` field, for example `model_not_found`) | `session.execution.failed`, `session.error` |
| `turn_interrupted` | `Interrupt` (Claude Code 2.1.335 or newer: Esc, or No to an approval; from a subagent it is `permission_resolved`), `PostToolUseFailure` with `is_interrupt` | `session.execution.interrupted` |
| `idle_hint` | `Notification` idle_prompt | none |
| `session_end` | `SessionEnd` | `session.deleted`, `location.shutdown`, plugin dispose |

Subagents never complete their parent: Claude subagent `Stop` events carry
`agent_id` and are dropped, and OpenCode child sessions (`parentID`) are folded
into their root session.

A subagent can wait for approval after the main agent finished its turn. Such a
prompt, when it has a `request`, keeps the session waiting through
`turn_complete` and the next `prompt`.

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
