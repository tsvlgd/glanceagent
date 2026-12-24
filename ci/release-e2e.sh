#!/usr/bin/env bash
# Install a release file the way a user does, into an empty home folder, and
# prove it in a real GNOME Shell with no screen:
#
#   preview, install, doctor, switch off and on, the installed Claude hook
#   reaching the top bar, the end to end check, uninstall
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
  BOX="$(mktemp -d)"
  # GNOME's virtual file systems mount below the runtime folder and can outlive
  # the session for a moment: detach them, or the folder cannot be removed.
  clean() {
    local m
    for m in "$BOX"/run/*; do
      if mountpoint -q "$m" 2>/dev/null; then fusermount3 -uz "$m" 2>/dev/null || true; fi
    done
    # Services that are still shutting down may write once more.
    rm -rf "$BOX" 2>/dev/null || true
    [ ! -e "$BOX" ] || { sleep 2; rm -rf "$BOX" || true; }
  }
  trap clean EXIT
  mkdir -p "$BOX/home" && mkdir -m 700 "$BOX/run"
  env -i PATH="/usr/bin:/bin" LANG=C.UTF-8 HOME="$BOX/home" XDG_RUNTIME_DIR="$BOX/run" \
    XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME AIMON_RELEASE_INNER=1 AIMON_E2E_IN_CONTAINER=1 \
    dbus-run-session -- "$REPO/ci/release-e2e.sh" "$ARCHIVE" ${OUT:+"$OUT"} 2> "$BOX/session.log"
  exit
fi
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

cd "$HOME"
mkdir -p download .claude .config/opencode
# A user who already has settings and a hook of their own.
echo '{"model": "opus", "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "true"}]}]}}' > .claude/settings.json
cp .claude/settings.json ../settings.before
tar -xzf "$ARCHIVE" -C download
REL="$(echo download/glanceagent-*)"
echo "== $(. /etc/os-release && echo "$PRETTY_NAME"), $(gnome-shell --version), $(basename "$REL")"

"$REL/glanceagent" install --dry-run > ../preview.txt
[ "$(cat .claude/settings.json)" = "$(cat ../settings.before)" ] && [ ! -e .local ] || fail "the preview changed something"
say "preview changes nothing"
"$REL/glanceagent" install
rm -rf download  # the user deletes the download
GA="$HOME/.local/bin/glanceagent"
say "installed from the release file"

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
  kill "$SHELL_PID" 2>/dev/null || true
  wait "$SHELL_PID" 2>/dev/null || true
  [ -n "$OUT" ] && cp "$DEV/shell.log" "$OUT/release-shell.log" 2>/dev/null || true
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
doctor_says reports-claude-code "waiting|broken"  # nothing reported yet
doctor_says reading "ok|unknown"
say "doctor: running and connected"

# The same switch Extension Manager uses.
gnome-extensions disable "$UUID"; sleep 1
doctor_says enabled broken
gnome-extensions enable "$UUID"; sleep 2
doctor_says enabled ok; doctor_says running ok
say "doctor notices the extension being switched off and on"

# The hook exactly as Claude Code would start it, from the settings file.
HOOK="$(python3 -c 'import json; print(json.load(open(".claude/settings.json"))["hooks"]["UserPromptSubmit"][-1]["hooks"][0]["command"])')"
echo '{"hook_event_name":"UserPromptSubmit","session_id":"release-check","cwd":"/tmp","prompt":"hello"}' | sh -c "$HOOK"
seen=""
for _ in $(seq 1 50); do
  if "$REPO/scripts/devctl.sh" state | grep -q release-check; then seen=1; break; fi
  sleep 0.2
done
[ -n "$seen" ] || fail "a report from the installed hook never reached the extension"
say "a prompt in Claude Code reaches the top bar"
# A settings file can outlive the hook. Claude Code reads a failing hook as
# "block this prompt", so the registered command has to end well without it.
echo '{}' | env HOME=/nonexistent sh -c "${HOOK//$HOME//nowhere}" || fail "a missing hook file would block Claude Code"
say "a missing hook file does not block Claude Code"
doctor_says reports-claude-code ok
"$GA" doctor || fail "doctor finds a problem in a working install"
echo '{"hook_event_name":"SessionEnd","session_id":"release-check","cwd":"/tmp"}' | sh -c "$HOOK"
sleep 4

DISPLAY_NAME="$(grep -o "Using Wayland display name '[^']*'" "$DEV/shell.log" | head -1 | cut -d"'" -f2)"
mkdir -p "$DEV/e2e"
AIMON_E2E_DIR="$DEV/e2e" AIMON_SPOOL_DIR="$XDG_RUNTIME_DIR/ai-activity-monitor/spool" \
  python3 -I "$REPO/tests/e2e/presence_e2e.py" "$DISPLAY_NAME"
[ -n "$OUT" ] && cp "$DEV/e2e/final.png" "$OUT/release-final.png" 2>/dev/null || true

"$GA" uninstall
left="$(find "$HOME" \( -path '*glanceagent*' -o -path '*ai-activity-monitor*' \) -not -path '*/.cache/*' | head)"
[ -z "$left" ] || { echo "$left"; fail "uninstall left files behind"; }
python3 -c 'import json; a,b=[json.load(open(p)) for p in (".claude/settings.json","../settings.before")]; assert a == b, a' || fail "uninstall changed the user's own settings"
say "uninstall leaves nothing and keeps the user's own hooks"
echo "RELEASE PASS"
