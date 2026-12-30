#!/usr/bin/env bash
# Remove everything the installer added, and nothing else.
#
#   glanceagent uninstall [--dry-run]
#
#   --dry-run    show what would be removed, remove nothing
#
# Each part is removed on its own: a missing tool or an unreadable settings
# file never keeps the rest in place. What could not be removed is listed at
# the end, with exit status 1. An install under the earlier name,
# ai-activity-monitor, is removed too.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DRY=""
for a in "$@"; do  # all of them, before anything is touched
  case "$a" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $a. Nothing was removed." >&2; exit 2 ;;
  esac
done
command -v python3 >/dev/null || { echo "python3 is missing. Install it with your package manager, then run this again. Nothing was removed." >&2; exit 1; }

UUID="glanceagent@mehfooj.dev"
COMMAND="$HOME/.local/bin/glanceagent"
# Each with its earlier name.
DATA_DIRS=("$HOME/.local/share/"{glanceagent,ai-activity-monitor})
OC_PLUGINS=("${XDG_CONFIG_HOME:-$HOME/.config}/opencode/plugins/"{glanceagent,ai-activity-monitor}.js)
REPORTS=("${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/"{glanceagent,ai-activity-monitor})
LEFT=()
run() { if [ -n "$DRY" ]; then echo "[dry run] $*"; else "$@"; fi; }
attempt() { local what="$1"; shift; run "$@" || LEFT+=("$what"); }

remove_data() {  # remove_data <folder>: our files, and the folder when nothing else is in it
  local path others=""
  shopt -s dotglob nullglob
  for path in "$1"/*; do
    case "${path##*/}" in
      app|.app.new|.app.new.old|claude-settings|glanceagent_hook.py|aimon_hook.py|.aimon_hook.py.new) attempt "$path" rm -rf "$path" ;;
      *) others=1 ;;
    esac
  done
  shopt -u dotglob nullglob
  if [ -n "$others" ]; then echo "Kept $1: it holds files that are not ours."
  elif [ -L "$1" ]; then attempt "$1" rm -f "$1"
  else attempt "$1" rmdir "$1"; fi
}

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

for file in "${OC_PLUGINS[@]}"; do
  if [ -f "$file" ] || [ -L "$file" ]; then attempt "$file" rm -f "$file"; fi
done

# The settings files the installer changed, the usual one, and the one this
# terminal names: CLAUDE_CONFIG_DIR may differ from the day of the install.
CLAUDE_LEFT=""
while IFS= read -r file; do
  [ -f "$file" ] || continue
  found=0; grep -qsE '(glanceagent|aimon)_hook\.py' "$file" || found=$?
  [ "$found" != 1 ] || continue  # readable, and none of our entries in it
  if [ -n "$DRY" ]; then
    echo "[dry run] remove our hook entries from $file"
    python3 "$ROOT/scripts/claude_hooks.py" uninstall "$file" --dry-run || true
  elif ! python3 "$ROOT/scripts/claude_hooks.py" uninstall "$file"; then LEFT+=("our hook entries in $file"); CLAUDE_LEFT=1
  else
    for backups in "$file.glanceagent-backup-*" "$file.aimon-backup-*"; do
      if compgen -G "$backups" >/dev/null; then echo "Backups of your settings stay beside it: $backups"; fi
    done
  fi
done < <({ cat "${DATA_DIRS[@]/%//claude-settings}" 2>/dev/null || true
           printf '%s\n' "$HOME/.claude/settings.json" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"; } | sort -u)

for path in "${REPORTS[@]}"; do
  if [ -d "$path" ] || [ -L "$path" ]; then attempt "$path" rm -rf "$path"; fi
done
if [ -n "$CLAUDE_LEFT" ]; then
  # Entries of an earlier version need the hook file to exist, or Claude Code
  # refuses every prompt. Keep it, and keep this command to finish the job.
  for dir in "${DATA_DIRS[@]}"; do
    if [ -d "$dir" ]; then LEFT+=("$dir (still needed by those entries)"); fi
  done
else
  if [ -e "${DATA_DIRS[1]}/aimon_hook.py" ]; then
    echo "If another Claude Code settings folder still names aimon_hook.py, remove those lines, or prompts can be refused there."
  fi
  for dir in "${DATA_DIRS[@]}"; do
    if [ -L "$COMMAND" ] && [[ "$(readlink "$COMMAND")" == "$dir/"* ]]; then attempt "$COMMAND" rm -f "$COMMAND"; fi
    if [ -d "$dir" ]; then remove_data "$dir"; fi
  done
fi

if [ -n "$DRY" ]; then echo "Nothing was changed."; exit 0; fi
if [ "${#LEFT[@]}" -gt 0 ]; then
  echo "Removed what was possible. Still there:" >&2
  printf '  %s\n' "${LEFT[@]}" >&2
  echo "Fix the cause shown above, then run this again." >&2
  exit 1
fi
echo "GlanceAgent is removed. Log out and back in to finish."
