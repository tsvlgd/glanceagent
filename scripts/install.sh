#!/usr/bin/env bash
# Install GlanceAgent for the current user. No root, nothing system wide.
#
#   scripts/install.sh [--auto] [--extension] [--claude] [--opencode] [--all] [--dry-run]
#
#   --auto       the extension, plus each supported agent found on this computer
#                (what "glanceagent install" does)
#   --extension  copy the GNOME Shell extension to ~/.local/share/gnome-shell/extensions
#                and switch it on (loads after the next login on Wayland)
#   --claude     copy the hook to ~/.local/share/glanceagent and add hook
#                entries to ~/.claude/settings.json (backup written first)
#   --opencode   copy the plugin to ~/.config/opencode/plugins/ (takes effect when
#                the OpenCode server restarts)
#   --dry-run    show what would change, change nothing
#   --help       show this text
#
# Works the same from a git checkout and from a release file. A copy of the
# tools goes to ~/.local/share/glanceagent/app, with a "glanceagent"
# command in ~/.local/bin, so the downloaded folder can be deleted afterwards.
#
# An install under the earlier name, ai-activity-monitor, is moved over once.
# Every step can be repeated, so an interrupted move is finished by running
# this again.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UUID="glanceagent@mehfooj.dev"
SCHEMA_PATH="/org/gnome/shell/extensions/glanceagent/"
# Earlier name of the extension.
OLD_UUID="ai-activity-monitor@local"
OLD_SCHEMA_PATH="/org/gnome/shell/extensions/ai-activity-monitor/"
DATA_DIR="$HOME/.local/share/glanceagent"
APP_DIR="$DATA_DIR/app"
BIN_DIR="$HOME/.local/bin"
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
CLAUDE_SETTINGS="$CLAUDE_DIR/settings.json"
OC_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
OC_PLUGIN_DIR="$OC_DIR/plugins"
RUNTIME="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
# Earlier names on disk.
OLD_DATA_DIR="$HOME/.local/share/ai-activity-monitor"
OLD_PLUGIN="$OC_PLUGIN_DIR/ai-activity-monitor.js"
OLD_REPORTS="$RUNTIME/ai-activity-monitor"
OLD_EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$OLD_UUID"
OLD_FOUND=""; OLD_UNRECORDED=""
CLAUDE_FILES=()  # the settings files that get our hook
DRY=""; AUTO=""; DO_EXT=""; DO_CLAUDE=""; DO_OC=""
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --auto) AUTO=1; DO_EXT=1 ;;
    --extension) DO_EXT=1 ;; --claude) DO_CLAUDE=1 ;; --opencode) DO_OC=1 ;;
    --all) DO_EXT=1; DO_CLAUDE=1; DO_OC=1 ;; --dry-run) DRY=1 ;;
    *) echo "unknown option $a. Nothing was changed." >&2; exit 2 ;;
  esac
done
[ -z "$DO_EXT$DO_CLAUDE$DO_OC" ] && { sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
run() { if [ -n "$DRY" ]; then echo "[dry run] $*"; else "$@"; fi; }
stop() { echo "Cannot install: $1" >&2; echo "Nothing was changed." >&2; exit 1; }

# Everything that could fail halfway is checked before the first change.
check_computer() {
  [ "$(id -u)" != 0 ] || stop "run this as your normal user, without sudo."
  command -v python3 >/dev/null || stop "python3 is missing. Install it with your package manager."
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || stop "python3 is older than 3.9."
}

check_gnome() {
  [ -n "$DO_EXT" ] || return 0
  command -v gnome-shell >/dev/null || stop "GNOME Shell was not found. GlanceAgent needs the GNOME desktop."
  command -v gsettings >/dev/null || stop "gsettings is missing. It is part of GLib (Debian and Ubuntu: libglib2.0-bin, others: glib2)."
  local version supported
  version="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -n 1 || true)"
  [ -n "$version" ] || stop "could not read the GNOME version. Does this work: gnome-shell --version"
  supported="$(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["shell-version"])' "$ROOT/extension/$UUID/metadata.json")"
  [[ " $supported " == *" $version "* ]] || stop "this computer has GNOME $version. GlanceAgent works on GNOME ${supported%% *} to ${supported##* }."
  [ -f "$ROOT/extension/$UUID/schemas/gschemas.compiled" ] || command -v glib-compile-schemas >/dev/null \
    || stop "glib-compile-schemas is missing. It is part of GLib (Debian and Ubuntu: libglib2.0-bin, others: glib2)."
  if [ "${XDG_SESSION_TYPE:-}" = x11 ]; then
    echo "Note: you are in an X11 session. GlanceAgent is made for Wayland and is not tested on X11."
  fi
  local desktop=":${XDG_CURRENT_DESKTOP:-GNOME}:"
  if [[ "${desktop^^}" != *:GNOME:* ]]; then
    echo "Note: you are in $XDG_CURRENT_DESKTOP. GlanceAgent only works in GNOME: you will see it after you log in to a GNOME session."
  fi
}

there() { [ -e "$1" ] || [ -L "$1" ]; }  # also a link that leads nowhere
old_extension() { [ -d "$OLD_EXT_DIR" ] || [[ "$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null)" == *"'$OLD_UUID'"* ]]; }
has_stand_in() { grep -qs "Stand in for the hook" "$OLD_DATA_DIR/aimon_hook.py"; }

# Uninstall must find these files again, also when CLAUDE_CONFIG_DIR changes.
record() { grep -qsxF "$1" "$DATA_DIR/claude-settings" || echo "$1" >> "$DATA_DIR/claude-settings"; }

# The parts of an install find each other by these names, so an install under
# the earlier one is moved as a whole, whichever part was asked for.
find_old_install() {
  local file
  if [ -e "$OLD_DATA_DIR/aimon_hook.py" ] && [ ! -e "$OLD_DATA_DIR/claude-settings" ] && ! has_stand_in; then OLD_UNRECORDED=1; fi
  [ -z "$DO_CLAUDE" ] || CLAUDE_FILES=("$CLAUDE_SETTINGS")
  while IFS= read -r file; do
    OLD_FOUND=1
    [ "$file" = "$CLAUDE_SETTINGS" ] && [ -n "$DO_CLAUDE" ] || CLAUDE_FILES+=("$file")
  done < <({ cat "$OLD_DATA_DIR/claude-settings" "$DATA_DIR/claude-settings" 2>/dev/null || true
             printf '%s\n' "$HOME/.claude/settings.json" "$CLAUDE_SETTINGS"; } | sort -u \
           | python3 "$ROOT/scripts/claude_hooks.py" outdated)
  if there "$OLD_PLUGIN"; then OLD_FOUND=1; DO_OC=1; fi
  if old_extension; then OLD_FOUND=1; DO_EXT=1; fi
  if [ -e "$OLD_DATA_DIR/app" ] || [ -e "$OLD_DATA_DIR/claude-settings" ]; then OLD_FOUND=1; fi
  [ -n "$OLD_FOUND" ] || return 0
  if [ -d "$EXT_DIR" ]; then DO_EXT=1; fi
  echo "Found an install under the earlier name, ai-activity-monitor. Moving it to glanceagent."
}

# The settings files must be fit for a change before anything else changes.
check_claude_settings() {
  local file
  for file in "${CLAUDE_FILES[@]}"; do
    python3 "$ROOT/scripts/claude_hooks.py" check "$file" && continue
    [ -z "$OLD_FOUND" ] || stop "repair that file, then run this again."
    stop "repair that file, or leave Claude Code out: --extension, --opencode."
  done
}

# Sessions that are open now keep the hook or plugin they started with, and the
# running GNOME Shell keeps the extension it loaded: all of them use the earlier
# report folder. Make the new name lead to the same folder, so nothing drops out
# of the top bar. The link is gone with the runtime folder after the next logout.
share_reports() {
  local link="$RUNTIME/glanceagent"
  if [ -L "$link" ] && [ ! -e "$link" ]; then run rm -f "$link"; fi
  if [ -d "$OLD_REPORTS" ] && [ ! -e "$link" ]; then
    run ln -s ai-activity-monitor "$link" || echo "Sessions that are open now may be missing from the top bar until you start new ones."
  fi
}

# Sessions that are open may still run the old hook, and so may a settings folder
# nobody recorded. One that finds the file missing can refuse every prompt, so a
# stand in takes its place: it passes events on to the new hook.
retire_old_names() {
  local file new="$OLD_DATA_DIR/.aimon_hook.py.new"
  [ -d "$OLD_DATA_DIR" ] || return 0
  if [ -f "$OLD_DATA_DIR/claude-settings" ]; then
    # Also the files that could not be moved now: the next install or uninstall looks at them again.
    while IFS= read -r file; do
      [ -n "$DRY" ] || record "$file"
      if [ -e "$file" ] && [ ! -r "$file" ]; then echo "Could not read $file. Run this again when it can be read."; fi
    done < "$OLD_DATA_DIR/claude-settings"
  fi
  run rm -rf "$OLD_DATA_DIR/app" "$OLD_DATA_DIR/.app.new" "$OLD_DATA_DIR/.app.new.old"
  run rm -f "$OLD_DATA_DIR/claude-settings"
  if there "$OLD_DATA_DIR/aimon_hook.py"; then
    has_stand_in && return 0
    if [ "${#CLAUDE_FILES[@]}" -eq 0 ] && [ ! -f "$DATA_DIR/glanceagent_hook.py" ]; then
      echo "Kept the earlier Claude Code hook. Do you still use it? Move it with: glanceagent install --claude"
      return 0  # nothing to pass events on to
    fi
    run cp "$ROOT/adapters/claude-code/moved_hook.py" "$new"
    run mv -f "$new" "$OLD_DATA_DIR/aimon_hook.py"
    echo "Claude Code sessions that are open now keep working. For them a small file stays: $OLD_DATA_DIR/aimon_hook.py"
    if [ -n "$OLD_UNRECORDED" ]; then
      echo "Do you use Claude Code with another settings folder too? Move it with: CLAUDE_CONFIG_DIR=<folder> glanceagent install --claude"
    fi
    return 0
  fi
  run rmdir "$OLD_DATA_DIR" 2>/dev/null || echo "Kept $OLD_DATA_DIR: it holds files that are not ours."
}

# A folder is replaced only once its new copy is complete.
STAGE=""
trap '[ -z "$STAGE" ] || rm -rf "$STAGE"' EXIT
put_in_place() {  # put_in_place <folder>: swap $STAGE in
  local old="$STAGE.old"
  rm -rf "$old"
  [ ! -e "$1" ] || mv "$1" "$old"
  mv "$STAGE" "$1"
  STAGE=""
  rm -rf "$old"
}

find_agents() {
  if command -v claude >/dev/null || [ -d "$CLAUDE_DIR" ]; then DO_CLAUDE=1; echo "Found Claude Code."; fi
  if command -v opencode >/dev/null || [ -d "$OC_DIR" ]; then DO_OC=1; echo "Found OpenCode."; fi
  if [ -z "$DO_CLAUDE$DO_OC" ]; then
    echo "Found no supported agent. After you install Claude Code or OpenCode, run this again."
  fi
}

change_list() {  # change_list <settings key> add|drop <uuid>
  local current next
  current="$(gsettings get org.gnome.shell "$1")"
  case "$2:$([[ "$current" == *"'$3'"* ]] && echo listed || echo missing)" in add:listed|drop:missing) return 0 ;; esac
  next="$(python3 -c "import ast,sys
v=[x for x in ast.literal_eval(sys.argv[1].replace('@as ','')) if x != sys.argv[3]]
print(v + [sys.argv[3]] if sys.argv[2] == 'add' else v)" "$current" "$2" "$3")"
  run gsettings set org.gnome.shell "$1" "$next"
}

# The extension was renamed (new UUID and settings schema, same keys). Carry
# the user's settings over once, never over settings the new name already has,
# then retire the old copy so the shell does not load both. The old settings
# stay in dconf, untouched, as a fallback.
migrate_old_name() {
  local saved
  old_extension || return 0
  echo "moving the earlier install ($OLD_UUID) to $UUID"
  if command -v dconf >/dev/null; then
    saved="$(dconf dump "$OLD_SCHEMA_PATH")"
    if [ -n "$saved" ] && [ -z "$(dconf dump "$SCHEMA_PATH")" ]; then
      if [ -n "$DRY" ]; then echo "[dry run] copy settings $OLD_SCHEMA_PATH to $SCHEMA_PATH"
      else printf '%s\n' "$saved" | dconf load "$SCHEMA_PATH"; fi
    fi
  fi
  change_list enabled-extensions drop "$OLD_UUID"
  [ -d "$OLD_EXT_DIR" ] && run rm -rf "$OLD_EXT_DIR"
  return 0
}

# Keep the tools, so checking, changing and removing work without the download.
install_app() {
  [ "$ROOT" -ef "$APP_DIR" ] && return 0  # running from the kept copy, whatever its path looks like
  if [ -n "$DRY" ]; then
    echo "[dry run] keep a copy of these tools in $APP_DIR"
    echo "[dry run] link $BIN_DIR/glanceagent to it"
    return 0
  fi
  local f link="$BIN_DIR/glanceagent"
  mkdir -p "$DATA_DIR" "$BIN_DIR"
  STAGE="$DATA_DIR/.app.new"; rm -rf "$STAGE"; mkdir -p "$STAGE/scripts"
  cp "$ROOT/glanceagent" "$ROOT/LICENSE" "$STAGE/"
  for f in install.sh uninstall.sh claude_hooks.py doctor.py session.py; do cp "$ROOT/scripts/$f" "$STAGE/scripts/"; done
  cp -r "$ROOT/adapters" "$ROOT/extension" "$STAGE/"
  rm -f "$STAGE/extension/$UUID/lib/devcontrol.js"  # test harness only
  put_in_place "$APP_DIR"
  # Ours, or a dead link: take it. Anything else belongs to the user.
  if [ ! -e "$link" ] || { [ -L "$link" ] && [[ "$(readlink "$link")" == @("$DATA_DIR"|"$OLD_DATA_DIR")/* ]]; }; then
    ln -sfn "$APP_DIR/glanceagent" "$link"
  else
    echo "Kept your own $link. Use $APP_DIR/glanceagent instead."
  fi
}

check_computer
EXT_DIR="$(python3 "$ROOT/scripts/session.py" --extensions-dir)/$UUID"  # where GNOME looks
[ -n "$AUTO" ] && find_agents
find_old_install
check_gnome
check_claude_settings
share_reports
install_app

if [ -n "$DO_EXT" ]; then
  echo "== GNOME Shell extension"
  migrate_old_name
  current="$(gsettings get org.gnome.shell enabled-extensions)"
  if [ -n "$DRY" ]; then
    echo "[dry run] copy the extension to $EXT_DIR"
  else
    # Replace, do not merge, so files removed upstream do not linger.
    mkdir -p "$(dirname "$EXT_DIR")"
    STAGE="$(dirname "$EXT_DIR")/.glanceagent.new"; rm -rf "$STAGE"
    cp -r "$ROOT/extension/$UUID" "$STAGE"
    rm -f "$STAGE/lib/devcontrol.js"  # test harness only
    if command -v glib-compile-schemas >/dev/null; then glib-compile-schemas "$STAGE/schemas"; fi
    [[ "$current" == *"$UUID"* ]] || echo "previous enabled-extensions: $current" > "$STAGE/.enabled-extensions.before"
    put_in_place "$EXT_DIR"
  fi
  change_list enabled-extensions add "$UUID"
  # Switching it off in Extension Manager puts it on this list, which wins.
  change_list disabled-extensions drop "$UUID"
  if [ -z "$DRY" ]; then
    # gsettings reports success even when it could not save, so read it back.
    if [[ "$(gsettings get org.gnome.shell enabled-extensions)" == *"'$UUID'"* ]]; then echo "Installed and switched on."
    else echo "Installed, but it could not be switched on from here. Log in to GNOME and turn on GlanceAgent in Extension Manager."; fi
  fi
fi

if [ "${#CLAUDE_FILES[@]}" -gt 0 ]; then
  echo "== Claude Code"
  run mkdir -p "$DATA_DIR"
  run install -m 0755 "$ROOT/adapters/claude-code/glanceagent_hook.py" "$DATA_DIR/glanceagent_hook.py"
  for file in "${CLAUDE_FILES[@]}"; do
    run mkdir -p "$(dirname "$file")"
    if [ -n "$DRY" ]; then
      echo "[dry run] add these hooks to $file (your own hooks stay):"
      python3 "$ROOT/scripts/claude_hooks.py" install "$file" "$DATA_DIR/glanceagent_hook.py" --dry-run
      continue
    fi
    record "$file"
    python3 "$ROOT/scripts/claude_hooks.py" install "$file" "$DATA_DIR/glanceagent_hook.py"
  done
fi

if [ -n "$DO_OC" ]; then
  echo "== OpenCode"
  run mkdir -p "$OC_PLUGIN_DIR"
  run install -m 0644 "$ROOT/adapters/opencode/glanceagent.js" "$OC_PLUGIN_DIR/glanceagent.js"
  if there "$OLD_PLUGIN"; then run rm -f "$OLD_PLUGIN"; fi
  [ -n "$DRY" ] || echo "Plugin installed."
  major="$(timeout 10 opencode --version 2>/dev/null </dev/null | grep -oE '[0-9]+' | head -n 1 || true)"
  if [ -n "$major" ] && [ "$major" -lt 2 ]; then echo "Note: your OpenCode is version $major. GlanceAgent needs version 2 or newer."; fi
fi

retire_old_names

echo
if [ -n "$DRY" ]; then echo "Nothing was changed."; exit 0; fi
command="$APP_DIR/glanceagent"
if [ "$BIN_DIR/glanceagent" -ef "$command" ]; then
  command="$BIN_DIR/glanceagent"
  case ":$PATH:" in *":$BIN_DIR:"*) command="glanceagent" ;; esac
fi
echo "Done. Next:"
n=1; step() { echo "  $n. $1"; n=$((n + 1)); }
[ -n "$DO_EXT" ] && step "Log out and back in, so GNOME loads the extension."
[ "${#CLAUDE_FILES[@]}" -gt 0 ] && step "Send a message in Claude Code. If no icon appears, start a new session."
[ -n "$DO_OC" ] && step "Restart OpenCode and its background server, so it loads the plugin."
step "Check that everything works: ${command/#$HOME/\~} doctor"
