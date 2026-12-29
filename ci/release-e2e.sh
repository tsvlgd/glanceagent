#!/usr/bin/env bash
# Install a release file the way a user does, into an empty home folder, and
# prove it in a real GNOME Shell with no screen:
#
#   preview, install with the one line script (scripts/get.sh, from a server
#   on this computer that stands in for GitHub), doctor, switch off and on, the
#   installed Claude hook reaching the top bar, the end to end check, uninstall
#
# Then the same for an install under the earlier name, ai-activity-monitor:
# upgrade it, see that a session that was open and a new one both reach the top
# bar, uninstall.
#
#   ci/release-e2e.sh <glanceagent-x.tar.gz> [<output folder>]
#
# Runs in a test container (ci/container-e2e.sh) or on a developer's machine:
# home, settings, runtime folder and D-Bus session are all private and thrown
# away. The one thing added to the installed copy is lib/devcontrol.js, the
# test harness's remote control, which releases leave out.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
if [ $# -lt 1 ] || [ $# -gt 2 ] || [ ! -f "$1" ] || { [ $# = 2 ] && [ ! -d "$2" ]; }; then
  echo "usage: ci/release-e2e.sh <one glanceagent-x.tar.gz> [<existing output folder>]" >&2
  exit 2
fi
ARCHIVE="$(realpath "$1")"
OUT="${2:+$(realpath "$2")}"
UUID="glanceagent@mehfooj.dev"
if [ -z "${AIMON_RELEASE_INNER:-}" ]; then
  BOX=""
  # GNOME's virtual file systems mount below the runtime folder and can outlive
  # the session for a moment: detach them, or the folder cannot be removed.
  clean() {
    local m
    [ -n "$BOX" ] || return 0
    for m in "$BOX"/run/*; do
      if mountpoint -q "$m" 2>/dev/null; then fusermount3 -uz "$m" 2>/dev/null || true; fi
    done
    # Services that are still shutting down may write once more.
    rm -rf "$BOX" 2>/dev/null || true
    [ ! -e "$BOX" ] || { sleep 2; rm -rf "$BOX" || true; }
  }
  trap clean EXIT
  for part in fresh upgrade; do
    BOX="$(mktemp -d)"
    mkdir -p "$BOX/home" && mkdir -m 700 "$BOX/run"
    env -i PATH="/usr/bin:/bin" LANG=C.UTF-8 HOME="$BOX/home" XDG_RUNTIME_DIR="$BOX/run" \
      XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME AIMON_RELEASE_INNER="$part" AIMON_E2E_IN_CONTAINER=1 \
      dbus-run-session -- "$REPO/ci/release-e2e.sh" "$ARCHIVE" ${OUT:+"$OUT"} 2> "$BOX/session.log"
    clean
  done
  exit
fi
UPGRADE=""; [ "$AIMON_RELEASE_INNER" = upgrade ] && UPGRADE=1
# Desktop services started on this bus write to the session log; our own
# messages stay readable.
exec 2>&1

say() { echo "PASS $1"; }
fail() { echo "FAILED: $1"; exit 1; }
# One check of the doctor report: doctor_says <check id> <status>
doctor_says() {
  "$GA" doctor --json > "$HOME/../doctor.json" || true
  python3 - "$HOME/../doctor.json" "$1" "$2" <<'PY'
import json, sys
checks = {c["id"]: c for c in json.load(open(sys.argv[1]))["checks"]}
got = checks.get(sys.argv[2], {}).get("status")
if got not in sys.argv[3].split("|"):
    print(json.dumps(list(checks.values()), indent=1))
    sys.exit(f"doctor: {sys.argv[2]} is {got}, expected {sys.argv[3]}")
PY
}

# The hook exactly as Claude Code would start it: registered_hook <claude folder>
registered_hook() {
  python3 -c 'import json, sys; print(json.load(open(sys.argv[1] + "/settings.json"))["hooks"]["UserPromptSubmit"][-1]["hooks"][0]["command"])' "$1"
}
prompt() {  # prompt <session> <hook command>
  echo '{"hook_event_name":"UserPromptSubmit","session_id":"'"$1"'","cwd":"/tmp","prompt":"hello"}' | sh -c "$2"
}
shown() {  # shown <session>: wait until the extension knows it
  for _ in $(seq 1 50); do
    if "$REPO/scripts/devctl.sh" state | grep -q "$1"; then return 0; fi
    sleep 0.2
  done
  return 1
}

cd "$HOME"
mkdir -p download .claude .config/opencode
# A user who already has settings and a hook of their own.
echo '{"model": "opus", "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "true"}]}]}}' > .claude/settings.json
cp .claude/settings.json ../settings.before
if [ -n "$UPGRADE" ]; then
  mkdir -p work/claude && cp .claude/settings.json work/claude/
  python3 -B "$REPO/tests/e2e/old_layout.py" "$HOME" "$XDG_RUNTIME_DIR" "$HOME/.claude/settings.json" "$HOME/work/claude/settings.json"
  gsettings set org.gnome.shell enabled-extensions "['$UUID']"
  OLD_HOOK="$(registered_hook .claude)"
  prompt before-upgrade "$OLD_HOOK"
fi
tar -xzf "$ARCHIVE" -C download
REL="$(echo download/glanceagent-*)"
echo "== $(. /etc/os-release && echo "$PRETTY_NAME"), $(gnome-shell --version), $(basename "$REL")"

everything() { find . -type f -not -path './.cache/*' -not -path './.config/dconf/*' -exec sha256sum {} + | sort; }
everything > ../before.txt
"$REL/glanceagent" install --dry-run > ../preview.txt
[ "$(everything)" = "$(cat ../before.txt)" ] || fail "the preview changed something"
say "preview changes nothing"
if [ -n "$UPGRADE" ]; then
  "$REL/glanceagent" install
  say "installed from the release file"
else
  SITE="$HOME/../site"
  mkdir -p "$SITE/tsvlgd/glanceagent/releases/latest"
  ln -s "$(dirname "$ARCHIVE")" "$SITE/tsvlgd/glanceagent/releases/latest/download"
  python3 -u -m http.server --bind 127.0.0.1 --directory "$SITE" 0 > ../server.log 2>&1 &
  SERVER=$!
  for _ in $(seq 1 50); do grep -q "port [0-9]" ../server.log && break; sleep 0.1; done
  one_line=0
  GLANCEAGENT_TEST_SERVER="http://127.0.0.1:$(sed -n 's/.*port \([0-9]*\).*/\1/p' ../server.log | head -n 1)" \
    bash < "$REPO/scripts/get.sh" || one_line=$?
  kill "$SERVER"
  [ "$one_line" = 0 ] || { cat ../server.log; fail "the one line install"; }
  grep -q "GET .*$(basename "$ARCHIVE")" ../server.log || fail "the one line install did not download this release"
  say "installed with the one line script ($(command -v curl || command -v wget))"
fi
rm -rf download  # the user deletes the download
GA="$HOME/.local/bin/glanceagent"

EXT="$HOME/.local/share/gnome-shell/extensions/$UUID"
[ ! -e "$EXT/lib/devcontrol.js" ] || fail "the release ships the test control channel"
cp "$REPO/extension/$UUID/lib/devcontrol.js" "$EXT/lib/"
gsettings set org.gnome.desktop.interface enable-animations true
gsettings set org.gnome.shell welcome-dialog-last-shown-version 99
gsettings set org.gnome.shell disabled-extensions "['ding@rastersoft.com']"
MODE=""; [ -f /usr/share/gnome-shell/modes/ubuntu.json ] && MODE="--mode=ubuntu"
DEV="$XDG_RUNTIME_DIR/aimon-dev"; mkdir -p -m 700 "$DEV"
export AIMON_DEV_CONTROL="$DEV/control"
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1600x900 $MODE > "$DEV/shell.log" 2>&1 &
SHELL_PID=$!
finish() {
  # recovery_e2e.py replaces the shell and leaves the group of the new one.
  kill "$SHELL_PID" $(cat "$DEV/e2e/shell.pid" 2>/dev/null) 2>/dev/null || true
  wait "$SHELL_PID" 2>/dev/null || true
  [ -n "$OUT" ] && cp "$DEV/shell.log" "$OUT/release-shell.log" 2>/dev/null || true
  [ -n "$OUT" ] && cp "$DEV/e2e/shell-restarted.log" "$OUT/" 2>/dev/null || true
}
trap finish EXIT
ready=""
for _ in $(seq 1 90); do
  if timeout 5 "$REPO/scripts/devctl.sh" animations-on 2>/dev/null | grep -q '"enabled"'; then ready=1; break; fi
  kill -0 "$SHELL_PID" 2>/dev/null || break
  sleep 1
done
[ -n "$ready" ] || { tail -n 40 "$DEV/shell.log"; fail "the shell or the extension did not come up"; }
say "GNOME loads the installed extension"

doctor_says running ok
doctor_says claude ok
doctor_says opencode ok
doctor_says versions ok
doctor_says reports-claude-code "$([ -n "$UPGRADE" ] && echo ok || echo "waiting|broken")"  # nothing reported yet in a new install
doctor_says reading "ok|unknown"
say "doctor: running and connected"

# The same switch Extension Manager uses.
gnome-extensions disable "$UUID"; sleep 1
doctor_says enabled broken
gnome-extensions enable "$UUID"; sleep 2
doctor_says enabled ok; doctor_says running ok
say "doctor notices the extension being switched off and on"

HOOK="$(registered_hook .claude)"
prompt release-check "$HOOK"
shown release-check || fail "a report from the installed hook never reached the extension"
say "a prompt in Claude Code reaches the top bar"
# A settings file can outlive the hook. Claude Code reads a failing hook as
# "block this prompt", so the registered command has to end well without it.
# No pipe: the command may end before it reads, and pipefail would blame the hook.
env HOME=/nonexistent sh -c "${HOOK//$HOME//nowhere}" <<<'{}' || fail "a missing hook file would block Claude Code"
say "a missing hook file does not block Claude Code"
doctor_says reports-claude-code ok
"$GA" doctor || fail "doctor finds a problem in a working install"
echo '{"hook_event_name":"SessionEnd","session_id":"release-check","cwd":"/tmp"}' | sh -c "$HOOK"
sleep 4

if [ -n "$UPGRADE" ]; then
  [ "$(registered_hook work/claude)" = "$HOOK" ] || fail "the settings in the second Claude folder were not moved"
  [ ! -e .config/opencode/plugins/ai-activity-monitor.js ] || fail "the old OpenCode plugin is still there"
  shown before-upgrade || fail "a session from before the upgrade is not in the top bar"
  prompt still-open "$OLD_HOOK" || fail "an open session was blocked"
  shown still-open || fail "a session that still runs the old hook is not in the top bar"
  say "sessions that were open during the upgrade stay in the top bar"
  # The oldest versions wrote the command without a guard: a missing file would block the prompt.
  prompt unguarded "python3 '$HOME/.local/share/ai-activity-monitor/aimon_hook.py'" || fail "an open session was blocked"
  shown unguarded || fail "the stand in does not pass events on"
  left="$(cd "$HOME" && find . -path '*ai-activity-monitor*' -type f -not -path './.cache/*')"
  [ "$left" = ./.local/share/ai-activity-monitor/aimon_hook.py ] || { echo "$left"; fail "more than the stand in has the earlier name"; }
  say "only the stand in for the old hook has the earlier name"
else
DISPLAY_NAME="$(grep -o "Using Wayland display name '[^']*'" "$DEV/shell.log" | head -1 | cut -d"'" -f2)"
mkdir -p "$DEV/e2e"
export AIMON_E2E_DIR="$DEV/e2e" AIMON_SPOOL_DIR="$XDG_RUNTIME_DIR/glanceagent/spool"
python3 -I "$REPO/tests/e2e/presence_e2e.py" "$DISPLAY_NAME"
AIMON_E2E_HOOK="$HOOK" python3 -I "$REPO/tests/e2e/recovery_e2e.py"
[ -n "$OUT" ] && cp "$DEV/e2e/final.png" "$OUT/release-final.png" 2>/dev/null || true
fi

"$GA" uninstall
left="$(find "$HOME" \( -path '*glanceagent*' -o -path '*ai-activity-monitor*' \) -not -path '*/.cache/*' -not -name 'settings.json.glanceagent-backup-*' | head)"
[ -z "$left" ] || { echo "$left"; fail "uninstall left files behind"; }
python3 -c 'import json; a,b=[json.load(open(p)) for p in (".claude/settings.json","../settings.before")]; assert a == b, a' || fail "uninstall changed the user's own settings"
say "uninstall leaves nothing and keeps the user's own hooks"
echo "RELEASE PASS${UPGRADE:+ (upgrade)}"
