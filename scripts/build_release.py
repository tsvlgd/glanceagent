#!/usr/bin/env python3
"""Build the files a user downloads, from the current commit.

  build_release.py [--out <folder>] [--tag <tag>] [--uncommitted]    default: dist/

Writes
  glanceagent-<version>.tar.gz                   extension, agent adapters, installer
  glanceagent@mehfooj.dev.shell-extension.zip    the extension alone
  SHA256SUMS

Only committed files go in (--uncommitted adds your changes to tracked files,
for trying them out). Order, owners, modes and times are fixed, so the
same commit gives the same bytes with the same Python and GLib versions. The
version is the tag on the commit (v0.2.0 becomes 0.2.0), or the package
version plus the commit id when there is none. With several version tags on
the commit, --tag says which. Older archives in the folder are removed. Needs git and
glib-compile-schemas. Stdlib only.
"""

import argparse
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UUID = "glanceagent@mehfooj.dev"
EXT = f"extension/{UUID}"
ADAPTERS = ("adapters/claude-code/glanceagent_hook.py", "adapters/opencode/glanceagent.js")
# What ships. Everything else in the repository is for development.
PATHS = [
    "glanceagent", "LICENSE", EXT,
    *ADAPTERS, "adapters/claude-code/moved_hook.py",
    "scripts/install.sh", "scripts/uninstall.sh", "scripts/claude_hooks.py", "scripts/doctor.py",
    "scripts/config.py", "scripts/session.py",
]
RENAMED = {"docs/INSTALL.md": "INSTALL.md"}
LEFT_OUT = {f"{EXT}/lib/devcontrol.js"}  # test harness only


def git(*args, text=True):
    # A personal line ending setting must not reach the shipped bytes.
    return subprocess.run(["git", "-C", ROOT, "-c", "core.autocrlf=false", "-c", "core.eol=lf", *args], check=True, capture_output=True, text=text).stdout


def version(tag=None):
    tags = [t for t in git("tag", "--points-at", "HEAD").split() if re.fullmatch(r"v\d+\.\d+\.\d+([-.][\w.]+)?", t)]
    if tag and tag not in tags:
        sys.exit(f"{tag} is not a version tag on this commit (found: {', '.join(tags) or 'none'})")
    if len(tags) > 1 and not tag:
        sys.exit(f"several version tags on this commit: {', '.join(tags)}. Choose one with --tag.")
    if tags:
        return (tag or tags[0])[1:]
    base = json.loads(git("show", "HEAD:package.json"))["version"]
    return f"{base}-dev.{git('rev-parse', 'HEAD')[:6]}"  # 16 characters, see stamp()


def committed_files(ref):
    """{path: (bytes, executable)} of the shipped files at ref."""
    archive = git("archive", "--format=tar", ref, *PATHS, *RENAMED, text=False)
    files = {}
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        for m in tar:
            if m.isfile() and m.name not in LEFT_OUT:
                files[RENAMED.get(m.name, m.name)] = (tar.extractfile(m).read(), bool(m.mode & 0o100))
    return files


def compiled_schemas(files):
    with tempfile.TemporaryDirectory() as tmp:
        for path, (data, _) in files.items():
            if path.startswith(f"{EXT}/schemas/") and path.endswith(".xml"):
                with open(os.path.join(tmp, os.path.basename(path)), "wb") as fh:
                    fh.write(data)
        subprocess.run(["glib-compile-schemas", "--strict", tmp], check=True)
        with open(os.path.join(tmp, "gschemas.compiled"), "rb") as fh:
            return fh.read()


def stamp(files, ver):
    """Write the version into the extension, the hook and the plugin, so that doctor can compare them."""
    path = f"{EXT}/metadata.json"
    meta = json.loads(files[path][0])
    # GNOME shows version-name; the store allows letters, digits, spaces and dots, 16 at most.
    meta["version-name"] = re.sub(r"[^A-Za-z0-9.]+", " ", ver)[:16].strip()
    files[path] = (json.dumps(meta, indent=2).encode() + b"\n", False)
    for path in ADAPTERS:
        data, executable = files[path]
        data, found = re.subn(rb"""^((?:const )?VERSION = )(["'])source\2""", rb"\g<1>\g<2>" + meta["version-name"].encode() + rb"\2", data, flags=re.M)
        if found != 1:
            sys.exit(f"{path} has no line for its version")
        files[path] = (data, executable)


def write_tar(path, files, top, when):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for name in sorted(files):
            data, executable = files[name]
            info = tarfile.TarInfo(f"{top}/{name}")
            info.size, info.mtime, info.mode = len(data), when, 0o755 if executable else 0o644
            tar.addfile(info, io.BytesIO(data))
    with open(path, "wb") as fh, gzip.GzipFile(filename="", fileobj=fh, mode="wb", mtime=when) as gz:
        gz.write(raw.getvalue())


def write_zip(path, files, when):
    date = datetime.fromtimestamp(when, timezone.utc).timetuple()[:6]
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name in sorted(files):
            if name.startswith(f"{EXT}/"):
                info = zipfile.ZipInfo(name[len(EXT) + 1:], date)
                info.compress_type, info.create_system = zipfile.ZIP_DEFLATED, 3
                info.external_attr = 0o100644 << 16
                z.writestr(info, files[name][0])


def build(out, uncommitted=False, tag=None):
    # "stash create" makes a commit of the working tree without touching it.
    ref = (uncommitted and git("stash", "create").strip()) or "HEAD"
    ver, when = version(tag), int(git("show", "-s", "--format=%ct", "HEAD"))
    files = committed_files(ref)
    stamp(files, ver)
    files[f"{EXT}/schemas/gschemas.compiled"] = (compiled_schemas(files), False)
    os.makedirs(out, exist_ok=True)
    for name in os.listdir(out):  # an older archive here would be the one that gets tested
        if re.fullmatch(r"glanceagent-.*\.tar\.gz", name):
            os.unlink(os.path.join(out, name))
    top = f"glanceagent-{ver}"
    names = [f"{top}.tar.gz", f"{UUID}.shell-extension.zip"]
    write_tar(os.path.join(out, names[0]), files, top, when)
    write_zip(os.path.join(out, names[1]), files, when)
    with open(os.path.join(out, "SHA256SUMS"), "w", encoding="utf-8") as sums:
        for name in names:
            with open(os.path.join(out, name), "rb") as fh:
                sums.write(f"{hashlib.sha256(fh.read()).hexdigest()}  {name}\n")
    return [os.path.join(out, n) for n in (*names, "SHA256SUMS")]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default=os.path.join(ROOT, "dist"))
    parser.add_argument("--tag")
    parser.add_argument("--uncommitted", action="store_true")
    args = parser.parse_args()
    if not args.uncommitted and git("status", "--porcelain").strip():
        print("Note: uncommitted changes are not included.", file=sys.stderr)
    for path in build(args.out, args.uncommitted, args.tag):
        print(f"{os.path.getsize(path):>9}  {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
