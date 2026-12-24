#!/usr/bin/env bash
# Remove everything the installer added, and nothing else.
#
#   glanceagent uninstall [--dry-run]
#
#   --dry-run    show what would be removed, remove nothing
#
# Each part is removed on its own: a missing tool or an unreadable settings
# file never keeps the rest in place. What could not be removed is listed at
# the end, with exit status 1.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DRY=""
for a in "$@"; do  # all of them, before anything is touched
  case "$a" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $a. Nothing was removed." >&2; exit 2 ;;
  esac
done
command -v python3 >/dev/null || { echo "python3 is missing. Install it with your package manager, then run this again. Nothing was removed." >&2; exit 1; }

UUID="glanceagent@mehfooj.dev"
DATA_DIR="$HOME/.local/share/ai-activity-monitor"
OC_PLUGIN="${XDG_CONFIG_HOME:-$HOME/.config}/opencode/plugins/ai-activity-monitor.js"
COMMAND="$HOME/.local/bin/glanceagent"
SPOOL="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/ai-activity-monitor"
LEFT=()
run() { if [ -n "$DRY" ]; then echo "[dry run] $*"; else "$@"; fi; }
attempt() { local what="$1"; shift; run "$@" || LEFT+=("$what"); }

drop_from_list() {  # drop_from_list <settings key> <uuid>
  local current next
  current="$(gsettings get org.gnome.shell "$1" 2>/dev/null)" || return 0  # no GNOME here anymore
  [[ "$current" == *"'$2'"* ]] || return 0
  next="$(python3 -c "import ast,sys; print([x for x in ast.literal_eval(sys.argv[1].replace('@as ','')) if x != sys.argv[2]])" "$current" "$2")"
  attempt "$2 in GNOME's list $1" gsettings set org.gnome.shell "$1" "$next"
}

# Every folder a copy can be in: where GNOME looks, the default, and the one
# this terminal names.
mapfile -t EXT_ROOTS < <(printf '%s\n' "$(python3 "$ROOT/scripts/session.py" --extensions-dir)" \
  "$HOME/.local/share/gnome-shell/extensions" "${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions" | sort -u)
# Current name first, then the earlier one (ai-activity-monitor@local).
for pair in "$UUID:glanceagent" "ai-activity-monitor@local:ai-activity-monitor"; do
  id="${pair%%:*}"; key="${pair##*:}"
  if command -v gsettings >/dev/null; then
    drop_from_list enabled-extensions "$id"
    drop_from_list disabled-extensions "$id"
  fi
  # Settings first: without the dconf tool they are reset through the schema,
  # which lives in the extension folder.
  if command -v dconf >/dev/null; then attempt "the settings of $id" dconf reset -f "/org/gnome/shell/extensions/$key/"; fi
  for base in "${EXT_ROOTS[@]}"; do
    dir="$base/$id"
    [ -d "$dir" ] || continue
    if ! command -v dconf >/dev/null && command -v gsettings >/dev/null && [ -f "$dir/schemas/gschemas.compiled" ]; then
      attempt "the settings of $id" gsettings --schemadir "$dir/schemas" reset-recursively "org.gnome.shell.extensions.$key"
    fi
    attempt "$dir" rm -rf "$dir"
  done
done

if [ -f "$OC_PLUGIN" ]; then attempt "$OC_PLUGIN" rm -f "$OC_PLUGIN"; fi

# The settings files the installer changed, the usual one, and the one this
# terminal names: CLAUDE_CONFIG_DIR may differ from the day of the install.
CLAUDE_LEFT=""
while IFS= read -r file; do
  [ -f "$file" ] || continue
  found=0; grep -qs aimon_hook.py "$file" || found=$?
  [ "$found" != 1 ] || continue  # readable, and none of our entries in it
  if [ -n "$DRY" ]; then echo "[dry run] remove our hook entries from $file"
  elif ! python3 "$ROOT/scripts/claude_hooks.py" uninstall "$file"; then LEFT+=("our hook entries in $file"); CLAUDE_LEFT=1
  elif compgen -G "$file.aimon-backup-*" >/dev/null; then echo "Backups of your settings stay beside it: $file.aimon-backup-*"
  fi
done < <({ cat "$DATA_DIR/claude-settings" 2>/dev/null || true
           printf '%s\n' "$HOME/.claude/settings.json" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"; } | sort -u)

if [ -d "$SPOOL" ]; then attempt "$SPOOL" rm -rf "$SPOOL"; fi
if [ -n "$CLAUDE_LEFT" ]; then
  # Entries of an earlier version need the hook file to exist, or Claude Code
  # refuses every prompt. Keep it, and keep this command to finish the job.
  LEFT+=("$DATA_DIR (still needed by those entries)")
else
  if [ -L "$COMMAND" ] && [[ "$(readlink "$COMMAND")" == "$DATA_DIR/"* ]]; then attempt "$COMMAND" rm -f "$COMMAND"; fi
  if [ -d "$DATA_DIR" ]; then attempt "$DATA_DIR" rm -rf "$DATA_DIR"; fi
fi

if [ -n "$DRY" ]; then echo "Nothing was changed."; exit 0; fi
if [ "${#LEFT[@]}" -gt 0 ]; then
  echo "Removed what was possible. Still there:" >&2
  printf '  %s\n' "${LEFT[@]}" >&2
  echo "Fix the cause shown above, then run this again." >&2
  exit 1
fi
echo "GlanceAgent is removed. Log out and back in to finish."
