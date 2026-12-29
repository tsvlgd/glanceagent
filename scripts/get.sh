#!/usr/bin/env bash
# Download the newest GlanceAgent release, check it, and install it for you.
#
#   curl -fsSL https://tsvlgd.github.io/glanceagent/get.sh | bash
#   curl -fsSL https://tsvlgd.github.io/glanceagent/get.sh | bash -s -- --dry-run
#
# Options go to "glanceagent install". No root. The download is removed at the end.
#
# Everything is in functions and the last line starts it: when the download of
# this script is cut short, nothing runs. The braces keep half a last line from
# running without your options.
(set -o pipefail) 2>/dev/null || { echo "GlanceAgent was not installed: run this with bash, not sh." >&2; exit 1; }
set -euo pipefail

stop() { echo "GlanceAgent was not installed: $1" >&2; exit 1; }

# fetch <address> <file>: 0 done, 1 the server says no, 2 connection failed, 3 could not be saved
fetch() {
  local rc=0
  if command -v curl >/dev/null; then
    curl -fsSL --proto "=$SCHEME" --proto-redir "=$SCHEME" --connect-timeout 15 --speed-limit 100 --speed-time 30 --retry 2 -o "$2" "$1" 2>/dev/null || rc=$?
    case "$rc" in 0) return 0 ;; 22) return 1 ;; 23) return 3 ;; *) return 2 ;; esac
  fi
  wget -q --timeout=15 --tries=3 -O "$2" "$1" 2>/dev/null || rc=$?
  case "$rc" in 0) return 0 ;; 8) return 1 ;; 3) return 3 ;; *) return 2 ;; esac
}

lost() {  # lost <result of fetch>
  [ "$1" != 3 ] || stop "the download could not be saved in $WORK. Is the disk full?"
  stop "the connection to GitHub failed. Check your network and try again."
}

need() {  # need <address> <file> <what it is>
  local rc=0
  fetch "$1" "$2" || rc=$?
  case "$rc" in
    0) ;;
    1) stop "$3 could not be downloaded. Try again in a few minutes." ;;
    *) lost "$rc" ;;
  esac
}

main() {
  local site="https://github.com" api="https://api.github.com" repo="tsvlgd/glanceagent"
  local from tag rc=0 line name command
  SCHEME=https
  # For the tests: a server on this computer, and only that.
  if [[ "${GLANCEAGENT_TEST_SERVER:-}" =~ ^http://127[.]0[.]0[.]1:[0-9]+$ ]]; then
    site="$GLANCEAGENT_TEST_SERVER"; api="$site/api"; SCHEME=http
  fi

  [ "$(id -u)" != 0 ] || stop "run this as your normal user, without sudo."
  command -v curl >/dev/null || command -v wget >/dev/null || stop "curl or wget is needed. Install one with your package manager."
  for line in python3 tar gzip sha256sum mktemp grep; do
    command -v "$line" >/dev/null || stop "$line is missing. Install it with your package manager."
  done

  WORK="$(mktemp -d)" || stop "no temporary folder could be made. Is the disk full?"
  trap 'rm -rf "$WORK"' EXIT
  trap 'echo "GlanceAgent was not installed: stopped." >&2; exit 130' INT TERM HUP

  echo "Looking for the newest release."
  from="$site/$repo/releases/latest/download"
  fetch "$from/SHA256SUMS" "$WORK/SHA256SUMS" || rc=$?
  if [ "$rc" = 1 ]; then  # no finished release: take the newest early one
    need "$api/repos/$repo/releases?per_page=1" "$WORK/releases" "The list of releases"
    tag="$(grep -oE '"tag_name": *"v[0-9A-Za-z.-]+"' "$WORK/releases" | head -n 1 | cut -d'"' -f4 || true)"
    [ -n "$tag" ] || stop "there is no release yet. See https://github.com/$repo for other ways to install it."
    from="$site/$repo/releases/download/$tag"
    need "$from/SHA256SUMS" "$WORK/SHA256SUMS" "The list of checksums"
  elif [ "$rc" != 0 ]; then
    lost "$rc"
  fi

  line="$(grep -E '^[0-9a-f]{64}  glanceagent-[0-9][0-9A-Za-z.-]*\.tar\.gz$' "$WORK/SHA256SUMS" || true)"
  [ -n "$line" ] && [ "$(printf '%s\n' "$line" | wc -l)" = 1 ] || stop "the release has no usable list of checksums."
  name="${line#*  }"
  echo "Downloading $name."
  need "$from/$name" "$WORK/$name" "$name"
  (cd "$WORK" && printf '%s\n' "$line" | sha256sum -c - >/dev/null 2>&1) \
    || stop "the download does not match its checksum. Nothing was unpacked. Try again."
  mkdir "$WORK/files"
  tar -xzf "$WORK/$name" -C "$WORK/files" --no-same-owner || stop "$name could not be unpacked."
  command="$WORK/files/${name%.tar.gz}/glanceagent"
  [ -f "$command" ] || stop "$name does not hold the installer."
  [ -x "$command" ] || stop "this computer starts no programs from ${WORK%/*}. Set TMPDIR to a folder in your home and try again."
  # From here on the installer may have put files in place already.
  trap 'echo "Stopped while installing. Run the same command again to finish." >&2; exit 130' INT TERM HUP
  rc=0
  "$command" install "$@" </dev/null || rc=$?
  return "$rc"
}

{ main "$@"; }
