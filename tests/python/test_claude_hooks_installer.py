"""Tests for scripts/claude_hooks.py: idempotent, reversible, preserves user hooks."""

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
spec = importlib.util.spec_from_file_location("claude_hooks", os.path.join(ROOT, "scripts", "claude_hooks.py"))
ch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ch)

USER = {
    "model": "opus",
    "hooks": {
        "Stop": [{"hooks": [{"type": "command", "command": "notify-send done"}]}],
        "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "guard.sh"}]}],
    },
}


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.claude(None)
        self.path = os.path.join(self.dir.name, "settings.json")
        with open(self.path, "w") as fh:
            json.dump(USER, fh)

    def tearDown(self):
        self.dir.cleanup()

    def claude(self, version):
        """Pretend this version of Claude Code is installed."""
        patch = unittest.mock.patch.object(ch, "claude_version", return_value=version)
        patch.start()
        self.addCleanup(unittest.mock.patch.stopall)

    def test_reads_the_version_whatever_else_is_printed(self):
        unittest.mock.patch.stopall()
        with tempfile.TemporaryDirectory() as folder, unittest.mock.patch.dict(os.environ, PATH=f"{folder}:/usr/bin:/bin"):
            for printed, version in ((r"2.1.358 (Claude Code)", (2, 1, 358)), (r"v2.1.358", (2, 1, 358)),
                                     (r"Warning: Node 18.0.1 is old\n2.1.358 (Claude Code)", (2, 1, 358)),
                                     (r"\377\376 2.1", None), (r"\377\n2.1.334", (2, 1, 334))):
                with open(os.path.join(folder, "claude"), "w") as fh:
                    fh.write(f"#!/bin/sh\nprintf '{printed}\\n'\n")
                os.chmod(fh.name, 0o755)
                self.assertEqual(ch.claude_version(), version, printed)

    def test_newer_events_only_where_claude_code_knows_them(self):
        for version, newer in ((None, []), ((2, 1, 310), []), ((2, 1, 311), ["SubagentStop"]), ((2, 1, 334), ["SubagentStop"]),
                               ((2, 1, 335), ["SubagentStop", "Interrupt"]), (None, ["SubagentStop", "Interrupt"]), ((2, 1, 310), [])):
            self.claude(version)
            self.run_cli("install", self.path, "/x/glanceagent_hook.py")
            found = ch.registered(json.load(open(self.path)))
            self.assertEqual([e for e in ch.NEWER_EVENTS if e in found], newer, version)
            self.assertTrue(set(ch.EVENTS) <= set(found))
        self.run_cli("uninstall", self.path)
        self.assertEqual(json.load(open(self.path)), USER)

    def run_cli(self, *args):
        return ch.main(["claude_hooks.py", *args])

    def test_install_twice_is_idempotent_and_preserves_user_hooks(self):
        self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        data = json.load(open(self.path))
        ours = [c for commands in ch.registered(data).values() for c in commands]
        self.assertEqual(len(ours), len(ch.EVENTS))
        self.assertIn(USER["hooks"]["Stop"][0], data["hooks"]["Stop"])
        self.assertIn(USER["hooks"]["PreToolUse"][0], data["hooks"]["PreToolUse"])
        self.assertEqual(data["model"], "opus")

    def test_uninstall_restores_original(self):
        self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        self.run_cli("uninstall", self.path)
        self.assertEqual(json.load(open(self.path)), USER)

    def test_every_write_keeps_a_distinct_backup(self):
        for n in range(3):
            self.run_cli("install", self.path, f"/x{n}/glanceagent_hook.py")
        backups = [f for f in os.listdir(self.dir.name) if ".glanceagent-backup-" in f]
        self.assertEqual(len(backups), 3)
        first = sorted(backups, key=lambda f: os.path.getmtime(os.path.join(self.dir.name, f)))[0]
        oldest = [json.load(open(os.path.join(self.dir.name, f))) for f in backups]
        self.assertIn(USER, oldest, f"original content must survive in a backup ({first})")

    def test_dry_run_shows_only_our_entries(self):
        def dry(*args):
            r = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "claude_hooks.py"), *args, "--dry-run"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            for theirs in ("notify-send", "guard.sh", "opus"):
                self.assertNotIn(theirs, r.stdout)
            return r.stdout
        install = ("install", self.path, "/x/glanceagent_hook.py")
        out = dry(*install)
        self.assertIn("Only these entries are added. Everything else in the file stays as it is.", out)
        self.assertLessEqual(set(ch.EVENTS), set(json.loads(out[out.index("{"):])))  # more with a newer Claude Code
        self.assertIn("Nothing would change", dry("uninstall", self.path))
        with open(self.path, "w") as fh:
            json.dump(ch.add(json.loads(json.dumps(USER)), "/x/glanceagent_hook.py"), fh)
        out = dry("uninstall", self.path)
        self.assertIn("Only these entries are removed.", out)
        self.assertEqual(set(json.loads(out[out.index("{"):])), set(ch.EVENTS))

    def test_dry_run_says_when_nothing_would_change(self):
        with open(self.path, "w") as fh:
            json.dump(ch.add({}, "/x/glanceagent_hook.py"), fh)
        with unittest.mock.patch("builtins.print") as said:
            self.assertEqual(ch.main(["", "install", self.path, "/x/glanceagent_hook.py", "--dry-run"]), 0)
        said.assert_called_once_with(f"Nothing would change in {self.path}.")

    def test_dry_run_writes_nothing(self):
        before = open(self.path).read()
        self.run_cli("install", self.path, "/x/glanceagent_hook.py", "--dry-run")
        self.assertEqual(open(self.path).read(), before)

    def test_no_change_writes_nothing(self):
        self.run_cli("uninstall", self.path)  # never installed
        self.assertEqual(os.listdir(self.dir.name), ["settings.json"])
        self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        before = sorted(os.listdir(self.dir.name))
        self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        self.assertEqual(sorted(os.listdir(self.dir.name)), before)

    def test_the_command_is_harmless_once_the_hook_file_is_gone(self):
        # Exit status 2 tells Claude Code to block the prompt or tool call.
        self.run_cli("install", self.path, "/nowhere/it's here/glanceagent_hook.py")
        for commands in ch.registered(json.load(open(self.path))).values():
            for command in commands:
                r = subprocess.run(["sh", "-c", command], input="{}", capture_output=True, text=True)
                self.assertEqual((r.returncode, r.stdout, r.stderr), (0, "", ""), command)

    def test_the_command_runs_the_hook_when_it_is_there(self):
        hook = os.path.join(self.dir.name, "it's here", "glanceagent_hook.py")
        os.makedirs(os.path.dirname(hook))
        with open(hook, "w") as fh:
            fh.write("print('ran')\n")
        self.run_cli("install", self.path, hook)
        command = ch.registered(json.load(open(self.path)))["Stop"][0]
        self.assertEqual(subprocess.run(["sh", "-c", command], capture_output=True, text=True).stdout, "ran\n")

    def test_install_upgrades_unguarded_entries(self):
        old = {"hooks": {e: [{"hooks": [{"type": "command", "command": "python3 /x/aimon_hook.py"}]}] for e in ch.EVENTS}}
        with open(self.path, "w") as fh:
            json.dump(old, fh)
        self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        for commands in ch.registered(json.load(open(self.path))).values():
            self.assertEqual(commands, [ch.command_for("/x/glanceagent_hook.py")])

    def test_a_users_hook_in_our_group_survives(self):
        guard = {"type": "command", "command": "my-guard.sh"}
        for last in ("install", "uninstall"):
            with self.subTest(last):
                self.run_cli("install", self.path, "/x/glanceagent_hook.py")
                data = json.load(open(self.path))
                next(g for g in data["hooks"]["PreToolUse"] if ch.is_ours(g["hooks"][0]))["hooks"].append(guard)
                with open(self.path, "w") as fh:
                    json.dump(data, fh)
                self.run_cli(*([last, self.path, "/y/glanceagent_hook.py"] if last == "install" else [last, self.path]))
                groups = json.load(open(self.path))["hooks"]["PreToolUse"]
                self.assertIn({"matcher": "*", "hooks": [guard]}, groups)
                self.run_cli("uninstall", self.path)

    def test_a_users_hook_with_a_similar_name_is_not_ours(self):
        theirs = ["~/bin/my_glanceagent_hook.py.sh", "python3 /x/my_aimon_hook.py", "sh '/x/glanceagent_hook.py.sh'"]
        with open(self.path, "w") as fh:
            json.dump({"hooks": {"Stop": [{"hooks": [{"type": "command", "command": c} for c in theirs]}]}}, fh)
        self.assertFalse(ch.outdated(self.path))
        self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        self.run_cli("uninstall", self.path)
        groups = json.load(open(self.path))["hooks"]["Stop"]
        self.assertEqual([h["command"] for g in groups for h in g["hooks"]], theirs)
        # One of ours that the user changed goes: without its file it could refuse every prompt.
        for command in ("/usr/bin/python3 ~/.local/share/glanceagent/glanceagent_hook.py", 'python3 "/x/aimon_hook.py"; true'):
            self.assertTrue(ch.is_ours({"command": command}), command)

    def test_unusual_settings_get_one_plain_sentence(self):
        for text in ('{"a": 1} // note', "[]", '{"hooks": []}', '{"hooks": {"Stop": null}}', '{"hooks": {"Stop": [{"hooks": null}]}}'):
            for action in ("check", "install", "uninstall"):
                with self.subTest(text=text, action=action):
                    with open(self.path, "w") as fh:
                        fh.write(text)
                    r = subprocess.run([sys.executable, ch.__file__, action, self.path, "/x/glanceagent_hook.py"], capture_output=True, text=True)
                    self.assertEqual(r.returncode, 1)
                    self.assertEqual(len(r.stderr.splitlines()), 1, r.stderr)
                    self.assertIn("cannot be changed", r.stderr)
                    self.assertEqual(open(self.path).read(), text)

    def test_outdated_names_only_files_that_register_the_earlier_hook(self):
        ours = {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "python3 /x/aimon_hook.py"}]}]}}
        cases = {json.dumps(ours): True, json.dumps(ours) + "// note": True, json.dumps(USER): False, "{} // note": False, "": False,
                 json.dumps({"permissions": {"allow": ["Bash(cat /x/aimon_hook.py)"]}}): False,
                 json.dumps(ours).replace("aimon", "glanceagent"): False}
        for text, want in cases.items():
            with self.subTest(text):
                with open(self.path, "w") as fh:
                    fh.write(text)
                r = subprocess.run([sys.executable, ch.__file__, "outdated"], input=f"{self.path}\n/not/there\n", capture_output=True, text=True)
                self.assertEqual((r.returncode, r.stdout), (0, f"{self.path}\n" if want else ""))

    def test_empty_hooks_entry_is_fine(self):
        with open(self.path, "w") as fh:
            fh.write('{"hooks": null, "note": "日本"}')
        self.assertEqual(self.run_cli("install", self.path, "/x/glanceagent_hook.py"), 0)
        self.assertIn("日本", open(self.path, encoding="utf-8").read())

    def test_private_settings_are_never_readable_by_others(self):
        os.chmod(self.path, 0o600)
        modes, real = [], os.fdopen
        def spy(fd, *args, **kwargs):
            modes.append(os.fstat(fd).st_mode & 0o777)
            return real(fd, *args, **kwargs)
        old_umask = os.umask(0o022)
        try:
            with unittest.mock.patch("os.fdopen", spy):
                self.run_cli("install", self.path, "/x/glanceagent_hook.py")
        finally:
            os.umask(old_umask)
        self.assertEqual(modes, [0o600, 0o600])  # the backup and the new file
        for name in os.listdir(self.dir.name):
            self.assertEqual(os.stat(os.path.join(self.dir.name, name)).st_mode & 0o777, 0o600, name)


if __name__ == "__main__":
    unittest.main()
