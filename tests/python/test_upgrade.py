"""An install under the earlier name, ai-activity-monitor, is moved to glanceagent."""
import json
import os
import shutil
import subprocess
import unittest

from tests.e2e import old_layout
from tests.python.helpers import UUID, FakeComputer, changed

OWN = {"type": "command", "command": "notify-send done"}
USER_SETTINGS = {"model": "opus", "hooks": {"Stop": [{"hooks": [OWN]}], "PreToolUse": [{"matcher": "Bash", "hooks": [OWN]}]}}
OLD_NAMES = ("ai-activity-monitor", "aimon")


class UpgradeTests(unittest.TestCase):
    def setUp(self):
        self.pc = FakeComputer()
        self.addCleanup(self.pc.cleanup)
        self.settings = self.pc.in_home(".claude/settings.json")
        self.other = self.pc.in_home("work/claude/settings.json")
        self.own_plugin = self.pc.in_home(".config/opencode/plugins/mine.js")
        self.plugin = self.pc.in_home(".config/opencode/plugins/glanceagent.js")
        self.old_plugin = self.pc.in_home(".config/opencode/plugins", old_layout.PLUGIN)
        self.old_data = self.pc.in_home(".local/share", old_layout.NAME)
        self.old_reports = self.pc.path("run", old_layout.NAME)
        self.old_hook = old_layout.hook_path(self.pc.home)
        self.stand_in = [os.path.relpath(p, self.pc.home) for p in (self.old_data, self.old_hook)]
        self.unguarded = f"python3 '{self.old_hook}'"  # as the oldest versions wrote it
        self.command = self.pc.in_home(".local/bin/glanceagent")
        self.pc.write_json(self.settings, USER_SETTINGS)
        os.makedirs(os.path.dirname(self.own_plugin))
        with open(self.own_plugin, "w") as fh:
            fh.write("export default {};\n")

    def old_install(self, *settings):
        old_layout.create(self.pc.home, self.pc.path("run"), settings or (self.settings,))
        self.pc.setting("enabled-extensions", f"['other@x.org', '{UUID}']")

    def next_login(self):
        """The runtime folder is emptied when the user logs out."""
        shutil.rmtree(self.pc.path("run"))
        os.makedirs(self.pc.path("run"))

    def install(self, *args, **env):
        r = self.pc.run("install", *args, **env)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        return r

    def write(self, path, text):
        with open(path, "w") as fh:
            fh.write(text)

    def read(self, path):
        with open(path) as fh:
            return json.load(fh)

    def commands(self, path):
        return [h["command"] for groups in self.read(path).get("hooks", {}).values() for g in groups for h in g["hooks"]]

    def hook(self, command, event="UserPromptSubmit", session="s1", **env):
        payload = json.dumps({"hook_event_name": event, "session_id": session, "cwd": "/w", "prompt": "hi"})
        return subprocess.run(["sh", "-c", command], input=payload, env={**self.pc.env, **env}, capture_output=True, text=True)

    def old_named(self):
        """Everything on disk that still has an earlier name. Backups are the user's."""
        found = []
        for base, dirs, names in os.walk(self.pc.home):
            found += [os.path.relpath(os.path.join(base, n), self.pc.home) for n in dirs + names if any(o in n for o in OLD_NAMES)]
        return sorted(found)

    def assert_moved(self, *settings):
        for path in settings or (self.settings,):
            ours = [c for c in self.commands(path) if c != OWN["command"]]
            self.assertEqual(len(ours), 11)
            self.assertEqual(len(set(ours)), 1)
            self.assertIn(self.pc.hook, ours[0])
            self.assertNotIn("aimon", ours[0])
        self.assertTrue(os.path.exists(self.pc.hook))
        self.assertTrue(os.path.exists(self.plugin))
        self.assertFalse(os.path.exists(self.old_plugin))
        self.assertTrue(os.path.exists(self.own_plugin))
        self.assertEqual(os.path.realpath(self.command), self.pc.in_home(".local/share/glanceagent/app/glanceagent"))

    # Install

    def test_fresh_install_uses_only_the_new_name(self):
        self.install()
        self.assert_moved()
        self.assertEqual(self.old_named(), [])
        self.assertEqual(self.hook(self.commands(self.settings)[-1]).returncode, 0)
        self.assertEqual(os.listdir(self.pc.path("run")), ["glanceagent"])
        self.assertIn("claude-code--s1.jsonl", os.listdir(self.pc.spool))
        backups = [n for n in os.listdir(os.path.dirname(self.settings)) if n != "settings.json"]
        self.assertEqual(len(backups), 1)
        self.assertTrue(backups[0].startswith("settings.json.glanceagent-backup-"), backups)

    def test_upgrade_moves_everything_and_keeps_the_users_own(self):
        self.old_install()
        with open(self.settings) as fh:
            before = json.load(fh)
        # A hook the user added to one of our groups.
        before["hooks"]["Stop"][-1]["hooks"].append(OWN)
        self.pc.write_json(self.settings, before)
        self.next_login()  # and no agent was started since
        self.assertIn("earlier name", self.install().stdout)
        self.assert_moved()
        self.assertEqual(self.old_named(), self.stand_in)
        data = self.read(self.settings)
        self.assertEqual(data["model"], "opus")
        self.assertEqual(data["hooks"]["Stop"][:2], [{"hooks": [OWN]}, {"hooks": [OWN]}])
        self.assertEqual(data["hooks"]["PreToolUse"][0], USER_SETTINGS["hooks"]["PreToolUse"][0])

    def test_open_sessions_stay_in_the_top_bar_until_they_end(self):
        self.old_install()
        old = [c for c in self.commands(self.settings) if "aimon" in c][0]
        self.pc.report("claude-code", folder=os.path.join(self.old_reports, "spool"))
        self.install()
        self.assert_moved()
        self.assertEqual(self.old_named(), self.stand_in)
        for command in (old, self.unguarded):
            self.assertEqual(self.hook(command, session="open").returncode, 0)
        self.assertEqual(self.hook(self.commands(self.settings)[-1], "SessionStart", session="new").returncode, 0)
        # The running extension reads the old folder, the next one the new: both see all.
        for folder in (os.path.join(self.old_reports, "spool"), self.pc.spool):
            self.assertEqual({n for n in os.listdir(folder) if n.endswith(".jsonl")},
                             {f"claude-code--{s}.jsonl" for s in ("s1", "open", "new")})
        # A new session with another runtime folder changes nothing for the open one.
        os.makedirs(self.pc.path("other"))
        self.hook(self.commands(self.settings)[-1], "SessionStart", XDG_RUNTIME_DIR=self.pc.path("other"))
        self.assertEqual(self.hook(self.unguarded, session="open").returncode, 0)
        # The link between the two report folders ends with the login.
        self.next_login()
        self.hook(self.unguarded, session="open")
        self.assertEqual(os.listdir(self.pc.path("run")), ["glanceagent"])
        self.assertFalse(os.path.islink(self.pc.path("run", "glanceagent")))
        self.assertIn("claude-code--open.jsonl", os.listdir(self.pc.spool))

    def test_no_stand_in_without_the_new_hook(self):
        self.old_install()
        self.pc.write_json(self.settings, USER_SETTINGS)  # only a folder nobody recorded may name the hook
        with open(self.old_hook) as fh:
            before = fh.read()
        for args in (("--opencode", "--dry-run"), ("--opencode",)):
            out = self.install(*args).stdout
            self.assertIn("glanceagent install --claude", out)
            self.assertNotIn("keep working", out)
            with open(self.old_hook) as fh:
                self.assertEqual(fh.read(), before)
        self.assertFalse(os.path.exists(self.pc.hook))
        self.assertEqual(self.hook(self.unguarded).returncode, 0)
        self.install("--claude")
        self.assertEqual(self.old_named(), self.stand_in)
        with open(self.old_hook) as fh:
            self.assertIn("Stand in for the hook", fh.read())

    def test_uninstall_keeps_the_users_files_in_our_folders(self):
        self.old_install()
        self.install()
        new_data = os.path.dirname(self.pc.hook)
        notes = [os.path.join(d, "my notes.txt") for d in (self.old_data, new_data)]
        for path in notes:
            self.write(path, "mine")
        self.assertIn("rm -rf", self.pc.run("uninstall", "--dry-run").stdout)
        self.assertTrue(os.path.exists(self.pc.hook))
        r = self.pc.run("uninstall")
        self.assertEqual(r.returncode, 0, r.stderr)
        for path in notes:
            self.assertEqual(os.listdir(os.path.dirname(path)), ["my notes.txt"])
            self.assertIn(f"Kept {os.path.dirname(path)}: it holds files that are not ours.", r.stdout)
            os.unlink(path)
        self.assertEqual(self.pc.run("uninstall").returncode, 0)
        self.assertFalse(os.path.exists(self.old_data) or os.path.exists(new_data))

    def test_the_stand_in_is_silent_and_never_fails(self):
        self.old_install()
        self.install()
        for broken in (lambda: None, lambda: self.write(self.pc.hook, "print('noise'"), lambda: self.write(self.pc.hook, "import sys\nsys.exit(2)\n"),
                       lambda: os.unlink(self.pc.hook), lambda: shutil.rmtree(self.pc.in_home(".local/share/glanceagent"))):
            broken()
            r = self.hook(self.unguarded)
            self.assertEqual((r.returncode, r.stdout, r.stderr), (0, "", ""))

    def test_a_settings_folder_nobody_recorded_is_not_blocked(self):
        self.pc.write_json(self.other, {"hooks": {"UserPromptSubmit": [{"hooks": [{"type": "command", "command": self.unguarded}]}]}})
        self.old_install()
        os.unlink(os.path.join(self.old_data, "claude-settings"))  # the oldest versions kept no record
        self.next_login()
        self.assertIn("CLAUDE_CONFIG_DIR=<folder> glanceagent install --claude", self.install().stdout)
        self.assertEqual(self.hook(self.unguarded, session="other").returncode, 0)
        self.assertIn("claude-code--other.jsonl", os.listdir(self.pc.spool))
        self.assertNotIn("<folder>", self.install().stdout)  # said once
        self.install("--claude", CLAUDE_CONFIG_DIR=os.path.dirname(self.other))
        self.assertEqual([c for c in self.commands(self.other) if "aimon" in c], [])

    def test_recorded_settings_that_cannot_be_read_are_not_forgotten(self):
        self.pc.write_json(self.other, USER_SETTINGS)
        for finish in ("install", "uninstall"):
            with self.subTest(finish):
                self.old_install(self.settings, self.other)
                os.chmod(self.other, 0)
                self.assertIn(f"Could not read {self.other}", self.install().stdout)
                os.chmod(self.other, 0o644)
                self.assertIn("earlier-name", self.pc.run("doctor", "--json").stdout)
                self.assertEqual(self.pc.run(finish).returncode, 0)
                self.assertEqual([c for c in self.commands(self.other) if "aimon" in c], [])
                if finish == "install":
                    self.assert_moved(self.settings, self.other)
                    self.pc.run("uninstall")
        self.assertEqual(self.read(self.other), USER_SETTINGS)

    def test_uninstall_keeps_the_stand_in_while_a_known_file_names_it(self):
        self.pc.write_json(self.other, USER_SETTINGS)
        self.old_install(self.settings, self.other)
        os.chmod(self.other, 0)
        self.install()
        self.assertEqual(self.pc.run("uninstall").returncode, 1)
        self.assertEqual(self.hook(self.unguarded).returncode, 0)
        os.chmod(self.other, 0o644)
        self.assertEqual(self.pc.run("uninstall").returncode, 0)
        self.assertEqual(self.old_named(), [])

    def test_extension_under_the_first_uuid_moves_with_any_part(self):
        first = "ai-activity-monitor@local"
        for part in ("--claude", "--opencode"):
            with self.subTest(part):
                shutil.rmtree(self.pc.home)
                self.setUp()
                self.old_install()
                os.rename(self.pc.extension, os.path.join(os.path.dirname(self.pc.extension), first))
                self.pc.setting("enabled-extensions", f"['{first}']")
                self.assertIn("earlier-name", self.pc.run("doctor", "--json").stdout)
                self.install(part)
                self.assertEqual(os.listdir(os.path.dirname(self.pc.extension)), [UUID])
                self.assertEqual(self.pc.setting("enabled-extensions"), f"['{UUID}']")

    def test_an_old_plugin_link_that_leads_nowhere_is_removed(self):
        for action in ("install", "uninstall"):
            with self.subTest(action):
                self.install()
                os.symlink(self.pc.in_home("gone.js"), self.old_plugin)
                self.assertIn("earlier-name", self.pc.run("doctor", "--json").stdout)
                self.assertEqual(self.pc.run(action).returncode, 0)
                self.assertFalse(os.path.lexists(self.old_plugin))

    def test_downgrade_and_upgrade_again(self):
        self.old_install()
        self.install()
        self.old_install()  # the old installer, over the new one
        names = {name: sum(name in c for c in self.commands(self.settings)) for name in ("aimon_hook", "glanceagent_hook")}
        self.assertEqual(names, {"aimon_hook": 11, "glanceagent_hook": 11})
        for command in set(self.commands(self.settings)) - {OWN["command"]}:
            self.assertEqual(self.hook(command).returncode, 0)
        self.assertIn("earlier-name", self.pc.run("doctor", "--json").stdout)
        self.install()
        self.assert_moved()
        self.assertEqual(self.old_named(), self.stand_in)
        self.assertEqual(self.commands(self.settings).count(OWN["command"]), 2)
        self.assertEqual(self.pc.run("uninstall").returncode, 0)
        self.assertEqual(self.read(self.settings), USER_SETTINGS)
        self.assertEqual(self.old_named(), [])

    def test_a_custom_claude_folder_is_moved_without_naming_it_again(self):
        self.pc.write_json(self.other, USER_SETTINGS)
        self.old_install(self.settings, self.other)
        self.install()
        self.assert_moved(self.settings, self.other)
        r = subprocess.run([self.command, "uninstall"], env=self.pc.env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        for path in (self.settings, self.other):
            self.assertEqual(self.read(path), USER_SETTINGS)
        self.assertEqual(self.old_named(), [])

    def test_a_claude_folder_the_old_install_did_not_touch_stays_untouched(self):
        self.pc.write_json(self.other, USER_SETTINGS)
        self.old_install(self.other)
        self.install("--extension")
        self.assert_moved(self.other)
        self.assertEqual(self.read(self.settings), USER_SETTINGS)

    def test_one_part_moves_the_whole_install(self):
        for part in ("--claude", "--opencode", "--extension"):
            with self.subTest(part):
                shutil.rmtree(self.pc.home)
                self.setUp()
                self.old_install()
                self.install(part)
                self.assert_moved()
                with open(os.path.join(self.pc.extension, "lib", "spool.js")) as fh:
                    self.assertNotIn(old_layout.NAME, fh.read())

    def test_second_run_changes_nothing(self):
        self.old_install()
        self.install()
        before = self.pc.files()
        out = self.install().stdout
        self.assertEqual(changed(before, self.pc.files()), [])
        self.assertNotIn("earlier name", out)
        self.assert_moved()

    def test_preview_changes_nothing(self):
        self.old_install()
        before = self.pc.files()
        self.assertIn("earlier name", self.install("--dry-run").stdout)
        self.assertEqual(changed(before, self.pc.files()), [])
        self.assertEqual(os.listdir(self.pc.path("run")), [old_layout.NAME])

    def test_settings_that_cannot_be_changed_stop_it_before_any_change(self):
        self.pc.write_json(self.other, USER_SETTINGS)
        self.old_install(self.settings, self.other)
        with open(self.other, "a") as fh:
            fh.write("// note\n")
        before = self.pc.files()
        r = self.pc.run("install")
        self.assertEqual(r.returncode, 1)
        self.assertIn("Nothing was changed.", r.stderr)
        self.assertIn(self.other, r.stderr)
        self.assertEqual(changed(before, self.pc.files()), [])

    def test_interrupted_at_any_step(self):
        """Killed before each command that changes something, then run again."""
        self.pc.write_json(self.other, USER_SETTINGS)
        self.old_install(self.settings, self.other)
        for tool in ("cp", "mv", "rm", "rmdir", "ln", "install", "mkdir"):
            self.pc.command(tool, f'#!/bin/bash\nn=$(cat "$STEPS" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$STEPS"\n'
                                  f'[ "$n" != "$STOP_AT" ] || {{ kill -9 $PPID; exit 1; }}\nexec /usr/bin/{tool} "$@"\n')
        python = shutil.which("python3", path="/usr/bin:/bin")
        self.pc.command("python3", f'#!/bin/bash\nif [[ "$*" == *claude_hooks.py\\ install* ]]; then\n'
                                   f'  n=$(cat "$STEPS" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$STEPS"\n'
                                   f'  [ "$n" != "$STOP_AT" ] || {{ kill -9 $PPID; exit 1; }}\nfi\nexec {python} "$@"\n')
        self.pc.save()
        seen = []
        for stop in range(1, 200):
            self.pc.restore()
            steps = self.pc.path("bin", "steps")
            r = self.pc.run("install", STEPS=steps, STOP_AT=str(stop))
            if r.returncode == 0:
                break
            state = (self.pc.files(), os.path.realpath(self.command), sorted(os.listdir(self.pc.path("run"))))
            if state in seen:
                continue
            seen.append(state)
            with self.subTest(stop):
                for path in (self.settings, self.other):
                    commands = self.commands(path)
                    self.assertEqual(commands.count(OWN["command"]), 2)
                    for command in set(commands) - {OWN["command"]}:
                        self.assertEqual(self.hook(command, session=f"at{stop}").returncode, 0)
                        self.assertTrue(any(f"at{stop}" in n for _b, _d, names in os.walk(self.pc.path("run")) for n in names), command)
                self.assertEqual(self.pc.run("install", STEPS=steps, STOP_AT="0").returncode, 0)
                self.assert_moved(self.settings, self.other)
                self.assertEqual(self.old_named(), self.stand_in)
        self.assertGreater(len(seen), 8)
        self.assertEqual(r.returncode, 0, r.stderr)

    # Uninstall

    def test_uninstall_cleans_an_install_under_the_earlier_name(self):
        self.pc.write_json(self.other, USER_SETTINGS)
        self.old_install(self.settings, self.other)
        r = self.pc.run("uninstall")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.old_named(), [])
        self.assertEqual(os.listdir(self.pc.path("run")), [])
        self.assertFalse(os.path.lexists(self.command))
        self.assertFalse(os.path.exists(self.pc.extension))
        self.assertTrue(os.path.exists(self.own_plugin))
        for path in (self.settings, self.other):
            self.assertEqual(self.read(path), USER_SETTINGS)

    def test_uninstall_right_after_the_upgrade(self):
        self.old_install()
        self.install()
        self.assertEqual(self.pc.run("uninstall").returncode, 0)
        self.assertEqual(self.old_named(), [])
        self.assertEqual(os.listdir(self.pc.path("run")), [])
        self.assertEqual(self.read(self.settings), USER_SETTINGS)

    # Doctor

    def test_doctor_names_the_earlier_install_and_the_way_out(self):
        self.old_install()
        r = self.pc.run("doctor", "--json")
        self.assertEqual(r.returncode, 1)
        broken = [c for c in json.loads(r.stdout)["checks"] if c["status"] == "broken"]
        self.assertEqual([c["id"] for c in broken], ["earlier-name"])
        self.assertRegex(broken[0]["fix"], r"glanceagent install$")
        self.install()
        checks = {c["id"]: c["status"] for c in json.loads(self.pc.run("doctor", "--json").stdout)["checks"]}
        self.assertNotIn("earlier-name", checks)
        self.assertEqual((checks["claude"], checks["opencode"]), ("ok", "ok"))

    def test_doctor_notices_any_part_that_was_left_behind(self):
        self.old_install()
        self.install()
        for path in (self.old_plugin, os.path.join(self.old_data, "claude-settings")):
            with self.subTest(path):
                with open(path, "w") as fh:
                    fh.write("")
                self.assertIn("earlier-name", self.pc.run("doctor", "--json").stdout)
                os.unlink(path)


if __name__ == "__main__":
    unittest.main()
