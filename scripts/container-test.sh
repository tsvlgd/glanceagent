#!/usr/bin/env bash
# Build one distro test image and run the end to end check inside it.
#
#   scripts/container-test.sh fedora-43        (images live in ci/containers/)
#   AIMON_RELEASE=dist scripts/container-test.sh fedora-43
#
# With AIMON_RELEASE, the folder scripts/build_release.py wrote to, the check
# installs the release file like a user does (ci/release-e2e.sh) instead of
# running the source tree.
#
# Exit status is the test result (3: stopped by the disk guard). The shell log
# and final screenshot land in ci/out/<distro>/. Nothing touches the desktop
# this runs on.
#
# Disk use stays bounded: the disk guard runs before the build, the build
# cache is trimmed to 3 GB after it, and the image (1 to 4 GB) is removed when
# the run ends, pass or fail. AIMON_KEEP_IMAGES=1 keeps it, for debugging.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DISTRO="${1:?usage: scripts/container-test.sh <distro> (one of: $(ls "$ROOT/ci/containers" | tr '\n' ' '))}"
[ -f "$ROOT/ci/containers/$DISTRO/Dockerfile" ] || { echo "no image definition ci/containers/$DISTRO"; exit 2; }
ENGINE="${CONTAINER_ENGINE:-docker}"
IMAGE="glanceagent-test:$DISTRO"
OUT="$ROOT/ci/out/$DISTRO"

# Asked to test a release file: refuse to test anything else.
RELEASE=(); WHAT="source tree"
if [ -n "${AIMON_RELEASE:-}" ]; then
  mapfile -t archives < <(compgen -G "$AIMON_RELEASE/glanceagent-*.tar.gz" || true)
  [ "${#archives[@]}" = 1 ] || { echo "AIMON_RELEASE must be a folder with exactly one glanceagent-*.tar.gz; $AIMON_RELEASE has ${#archives[@]}. Run scripts/build_release.py first."; exit 2; }
  RELEASE=(-e AIMON_EXPECT_RELEASE=1 -v "$(realpath "$AIMON_RELEASE"):/release:ro"); WHAT="$(basename "${archives[0]}")"
fi

# AIMON_LONG_RUN=<minutes>: hours of use instead of the end to end check.
[ -z "${AIMON_LONG_RUN:-}" ] || RELEASE+=(-e "AIMON_LONG_RUN=$AIMON_LONG_RUN")

"$ROOT/scripts/cleanup-ci.sh" --guard

# Remove the image however the run ends, Ctrl+C included: an interrupted run
# used to leave its 1 to 4 GB image behind.
remove_image() {
  [ "${AIMON_KEEP_IMAGES:-}" = 1 ] && return 0
  # A stopped run can leave its container for a moment; only ones made from
  # our own image match this filter.
  "$ENGINE" ps -aq --filter "ancestor=$IMAGE" 2>/dev/null | xargs -r "$ENGINE" rm -f >/dev/null 2>&1 || true
  "$ENGINE" rmi "$IMAGE" >/dev/null 2>&1 || true
}
trap remove_image EXIT
trap 'exit 130' INT TERM

mkdir -p "$OUT"
chmod 777 "$OUT"  # the container's test user writes results here
# The label lets cleanup-ci.sh find our dangling layers and nobody else's.
"$ENGINE" build -q --label org.glanceagent.test=1 -t "$IMAGE" "$ROOT/ci/containers/$DISTRO" >/dev/null
if [ "$ENGINE" = docker ]; then
  docker builder prune -f --max-used-space "${AIMON_BUILD_CACHE_MAX:-3GB}" >/dev/null
fi

rc=0
"$ENGINE" run --rm ${RELEASE[@]+"${RELEASE[@]}"} -v "$ROOT:/src:ro" -v "$OUT:/out" "$IMAGE" bash /src/ci/container-e2e.sh || rc=$?

remove_image
free="$(df --output=avail -B1G "$("$ENGINE" info --format '{{.DockerRootDir}}' 2>/dev/null || echo /home)" | tail -n 1 | tr -d ' ')"
echo "== $DISTRO: $([ "$rc" = 0 ] && echo PASS || echo FAIL) ($WHAT), ${free} GB free"
exit "$rc"
