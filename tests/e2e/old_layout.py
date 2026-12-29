#!/usr/bin/env python3
"""Put an install under the earlier name into a home folder, to test moving it.

  old_layout.py <home> <runtime folder> <settings.json>...

Everything was called ai-activity-monitor then. The files are today's with
those names put back, so the old hook, plugin and extension really work. Like
the old installer it knows nothing of the new names, so on top of a new install
it makes a downgrade.
"""
import json
import os
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import claude_hooks  # noqa: E402

UUID = "glanceagent@mehfooj.dev"
NAME, HOOK, PLUGIN = "ai-activity-monitor", "aimon_hook.py", "ai-activity-monitor.js"


def copy(source, target, *changes):
    with open(os.path.join(ROOT, source), encoding="utf-8") as fh:
        text = fh.read()
    for now, then in changes:
        if now not in text:
            raise SystemExit(f"{source} does not hold {now}: update tests/e2e/old_layout.py")
        text = text.replace(now, then)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "w", encoding="utf-8") as fh:
        fh.write(text)


def hook_path(home):
    return os.path.join(home, ".local", "share", NAME, HOOK)


def create(home, runtime, settings_files):
    data = os.path.join(home, ".local", "share", NAME)
    app = os.path.join(data, "app")
    hook = hook_path(home)
    copy("adapters/claude-code/glanceagent_hook.py", hook, ('"glanceagent", "spool"', f'"{NAME}", "spool"'))
    copy("adapters/opencode/glanceagent.js", os.path.join(home, ".config", "opencode", "plugins", PLUGIN),
         ("'glanceagent', 'spool'", f"'{NAME}', 'spool'"), ("id: 'glanceagent'", f"id: '{NAME}'"),
         ("        registry.write = write ??= createWriter();\n", ""))
    extension = os.path.join(home, ".local", "share", "gnome-shell", "extensions", UUID)
    shutil.copytree(os.path.join(ROOT, "extension", UUID), extension, dirs_exist_ok=True)
    copy(f"extension/{UUID}/lib/spool.js", os.path.join(extension, "lib", "spool.js"), ("'glanceagent', 'spool'", f"'{NAME}', 'spool'"))
    os.makedirs(os.path.join(app, "scripts"), exist_ok=True)
    shutil.copy(os.path.join(ROOT, "glanceagent"), app)
    os.makedirs(os.path.join(home, ".local", "bin"), exist_ok=True)
    command = os.path.join(home, ".local", "bin", "glanceagent")
    if not os.path.lexists(command):
        os.symlink(os.path.join(app, "glanceagent"), command)
    for path in settings_files:
        settings = claude_hooks.load(path)
        for event, groups in claude_hooks.add({}, hook)["hooks"].items():
            if event in claude_hooks.EVENTS:  # it knew no newer ones
                settings.setdefault("hooks", {}).setdefault(event, []).extend(groups)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(settings, indent=2) + "\n")
    with open(os.path.join(data, "claude-settings"), "w", encoding="utf-8") as fh:
        fh.writelines(f"{path}\n" for path in settings_files)
    os.makedirs(os.path.join(runtime, NAME, "spool"), mode=0o700, exist_ok=True)


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    create(sys.argv[1], sys.argv[2], sys.argv[3:])
