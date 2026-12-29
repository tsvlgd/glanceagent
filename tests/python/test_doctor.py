"""glanceagent doctor names each broken link. Each test breaks one thing."""
import json
import os
import shutil
import subprocess
import unittest

from tests.python.helpers import ROOT, UUID, FakeComputer, changed


class DoctorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pc = FakeComputer()
        cls.addClassCleanup(cls.pc.cleanup)
        os.makedirs(cls.pc.in_home(".claude"))
        assert cls.pc.run("install").returncode == 0
        cls.pc.save()
        cls.env = dict(cls.pc.env)

    def setUp(self):
        self.pc.restore()
        self.pc.env = dict(self.env)
        self.pc.process(200, "claude")
        self.pc.report(text='{"detail": "my secret prompt"}\n')
        self.pc.shell_watches(self.pc.spool)

    def doctor(self):
        r = self.pc.run("doctor", "--json")
        data = json.loads(r.stdout)
        self.assertEqual(r.returncode, 0 if data["ok"] else 1)
        self.assertEqual(r.stderr, "")
        return {c["id"]: c for c in data["checks"]}, data

    def assert_broken(self, check, text):
        checks, data = self.doctor()
        self.assertFalse(data["ok"])
        self.assertEqual(checks[check]["status"], "broken", checks)
        self.assertIn(text, checks[check]["text"])
        self.assertTrue(checks[check]["fix"], "a broken check says how to fix it")
        self.assertEqual([c for c, v in checks.items() if v["status"] == "broken"], [check])

    def test_working_setup(self):
        checks, data = self.doctor()
        self.assertTrue(data["ok"])
        self.assertEqual({c: v["status"] for c, v in checks.items()}, {
            "gnome": "ok", "installed": "ok", "enabled": "ok", "running": "ok", "claude": "ok",
            "opencode": "skipped", "reports-claude-code": "ok", "reading": "ok"})

    def test_never_shows_what_the_user_typed(self):
        for args in ((), ("--json",)):
            r = self.pc.run("doctor", *args)
            self.assertNotIn("secret prompt", r.stdout + r.stderr)
            self.assertNotIn(self.pc.home, r.stdout)  # no user name either

    def test_leaves_nothing_behind(self):
        before = self.pc.files()
        self.pc.run("doctor")
        self.assertEqual(changed(before, self.pc.files()), [])
        self.assertEqual(os.listdir(self.pc.spool), ["claude-code--s1.jsonl"])

    def test_unsupported_gnome(self):
        self.pc.command("gnome-shell", '#!/bin/bash\necho "GNOME Shell 45.2"\n')
        self.assert_broken("gnome", "45.2")

    def test_extension_missing(self):
        shutil.rmtree(self.pc.extension)
        self.assert_broken("installed", "not installed")

    def test_extension_switched_off(self):
        self.pc.setting("enabled-extensions", "['other@x.org']")
        self.assert_broken("enabled", "switched off")

    def test_extension_on_the_disabled_list(self):
        self.pc.setting("disabled-extensions", f"['{UUID}']")
        self.assert_broken("enabled", "switched off")

    def test_all_extensions_switched_off(self):
        self.pc.setting("disable-user-extensions", "true")
        self.assert_broken("enabled", "All extensions")

    def test_not_loaded_before_the_next_login(self):
        self.pc.extension_state(None)
        self.assert_broken("running", "not loaded")

    def test_extension_error(self):
        self.pc.extension_state(3, "TypeError: boom")
        self.assert_broken("running", "boom")

    def test_hook_file_missing(self):
        os.unlink(self.pc.hook)
        self.assert_broken("claude", "hook file that is missing")

    def test_hook_not_in_settings(self):
        self.pc.write_json(self.pc.in_home(".claude/settings.json"), {"model": "opus"})
        self.assert_broken("claude", "do not mention the hook")

    def test_hook_partly_in_settings(self):
        path = self.pc.in_home(".claude/settings.json")
        with open(path) as fh:
            settings = json.load(fh)
        del settings["hooks"]["Stop"]
        self.pc.write_json(path, settings)
        self.assert_broken("claude", "10 of 11")

    def claude(self, version):
        self.pc.command("claude", f"#!/bin/bash\necho '{version} (Claude Code)'\n")

    def test_claude_code_updated_since_the_install(self):
        self.claude("2.1.358")
        checks, data = self.doctor()
        self.assertTrue(data["ok"], "not a fault")
        self.assertEqual(checks["claude"]["status"], "waiting")
        self.assertIn("install --claude", checks["claude"]["fix"])
        self.assertEqual(self.pc.run("install", "--claude").returncode, 0)
        self.assertEqual(self.doctor()[0]["claude"]["status"], "ok")

    def test_claude_code_older_than_its_entries(self):
        self.claude("2.1.358")
        self.assertEqual(self.pc.run("install", "--claude").returncode, 0)
        self.claude("2.1.334")
        self.assert_broken("claude", "older than its GlanceAgent entries")
        self.assertEqual(self.pc.run("install", "--claude").returncode, 0)
        self.assertEqual(self.doctor()[0]["claude"]["status"], "ok")

    def test_settings_not_json(self):
        with open(self.pc.in_home(".claude/settings.json"), "w") as fh:
            fh.write("{oops")
        self.assert_broken("claude", "cannot be read")

    def test_hook_crashes(self):
        with open(self.pc.hook, "w") as fh:
            fh.write("import not_a_module\n")
        self.assert_broken("claude", "does not run")

    def test_agent_runs_but_nothing_is_written(self):
        os.unlink(os.path.join(self.pc.spool, "claude-code--s1.jsonl"))
        self.assert_broken("reports-claude-code", "has not reported")

    def test_no_session_open_is_not_a_fault(self):
        os.unlink(os.path.join(self.pc.spool, "claude-code--s1.jsonl"))
        shutil.rmtree(os.path.join(self.pc.proc, "200"))
        checks, data = self.doctor()
        self.assertTrue(data["ok"])
        self.assertEqual(checks["reports-claude-code"]["status"], "waiting")

    def test_extension_not_reading(self):
        self.pc.shell_watches(None)
        self.assert_broken("reading", "not reading")

    def test_says_so_when_it_cannot_see_the_shell(self):
        shutil.rmtree(os.path.join(self.pc.proc, "100"))
        checks, data = self.doctor()
        self.assertTrue(data["ok"])
        self.assertEqual(checks["reading"]["status"], "unknown")

    def test_opencode_plugin_missing(self):
        os.makedirs(self.pc.in_home(".config/opencode"))
        self.assert_broken("opencode", "plugin file is missing")

    def settings(self, change=None):
        path = self.pc.in_home(".claude/settings.json")
        with open(path) as fh:
            text = fh.read()
        if change:
            with open(path, "w") as fh:
                fh.write(change(text))
        return text

    def test_settings_name_a_hook_that_is_not_there(self):
        # Synced from another computer: the installed hook itself is fine.
        self.settings(lambda t: t.replace(self.pc.home, "/home/oldname"))
        self.assert_broken("claude", "hook file that is missing")

    def test_runs_the_registered_command_not_its_own_idea_of_it(self):
        self.settings(lambda t: t.replace("|| python3 ", "|| not-a-command "))
        self.assert_broken("claude", "does not run")

    def test_not_in_gnome(self):
        self.pc.env["XDG_CURRENT_DESKTOP"] = "KDE"
        self.assert_broken("desktop", "KDE")
        self.pc.env["XDG_CURRENT_DESKTOP"] = "ubuntu:GNOME"
        self.assertTrue(self.doctor()[1]["ok"])

    def test_never_says_no_problem_when_something_is_unknown(self):
        self.pc.command("gdbus", "#!/bin/bash\nexit 1\n")
        checks, data = self.doctor()
        self.assertEqual(checks["running"]["status"], "unknown")
        self.assertFalse(data["complete"])
        out = self.pc.run("doctor").stdout
        self.assertNotIn("No problem found", out)
        self.assertIn("not everything could be checked", out)

    def test_upgrade_waits_for_the_next_login(self):
        self.pc.extension_state(1, version="0.0.9")
        self.assert_broken("running", "previous version")

    def test_source_copy_installed_again_after_login(self):
        self.pc.shell_watches(self.pc.spool, age=3600)
        checks, data = self.doctor()
        self.assertTrue(data["ok"])
        self.assertEqual(checks["running"]["status"], "waiting")
        self.assertIn("Log out and back in", checks["running"]["fix"])
        self.assertEqual(checks["reading"]["status"], "ok")
        self.assertIn("Log out and back in to be sure", self.pc.run("doctor").stdout)

    def test_gnome_looks_in_another_folder(self):
        self.pc.environment(100, XDG_DATA_HOME=self.pc.in_home("data"))
        self.assert_broken("installed", "GNOME looks in")
        self.assertEqual(self.pc.run("install").returncode, 0)
        self.assertEqual(self.doctor()[0]["installed"]["status"], "ok")

    def test_a_terminal_with_its_own_data_folder_does_not_matter(self):
        self.pc.environment(100)
        self.pc.env["XDG_DATA_HOME"] = "/snap/editor/data"
        self.assertTrue(self.doctor()[1]["ok"])

    def test_old_report_does_not_hide_a_silent_session(self):
        self.pc.report(age=3 * 86400)
        checks, data = self.doctor()
        self.assertTrue(data["ok"])
        self.assertEqual(checks["reports-claude-code"]["status"], "waiting")
        self.assertIn("3 days ago", checks["reports-claude-code"]["text"])

    def test_claude_session_older_than_the_hook_is_only_waiting(self):
        os.unlink(os.path.join(self.pc.spool, "claude-code--s1.jsonl"))
        self.pc.process(200, "claude", age=3600)
        checks, data = self.doctor()
        self.assertTrue(data["ok"])
        self.assertEqual(checks["reports-claude-code"]["status"], "waiting")

    def opencode(self, version="2.3.0"):
        self.pc.command("opencode", f"#!/bin/bash\necho {version}\n")
        self.assertEqual(self.pc.run("install", "--opencode").returncode, 0)

    def test_opencode_started_before_or_after_the_plugin(self):
        self.opencode()
        for name in ("opencode", "opencode.exe"):
            with self.subTest(name):
                self.pc.process(300, name, age=3600)
                self.assert_broken("reports-opencode", "has not reported")
                self.pc.process(300, name, age=-5)
                checks, data = self.doctor()
                self.assertTrue(data["ok"])
                self.assertEqual(checks["reports-opencode"]["status"], "waiting")

    def test_processes_of_another_home_do_not_count(self):
        self.opencode()
        self.pc.process(300, "opencode", age=3600)
        self.pc.environment(300, HOME="/somewhere/else")
        checks, data = self.doctor()
        self.assertTrue(data["ok"])
        self.assertIn("no open session", checks["reports-opencode"]["text"])

    def test_opencode_too_old(self):
        self.opencode("1.2.15")
        self.assert_broken("opencode", "1.2.15 is too old")
        self.assertIn("needs version 2", self.pc.run("install").stdout)

    def test_without_python(self):
        r = self.pc.run("doctor", PATH=self.pc.without("python3"))
        self.assertEqual((r.returncode, r.stdout), (1, ""))
        self.assertEqual(r.stderr, "python3 is missing. Install it with your package manager, then run this again.\n")

    def test_fix_can_be_pasted_from_a_folder_with_a_space(self):
        folder = self.pc.in_home("My Downloads")
        os.makedirs(folder)
        for name in ("glanceagent", "scripts", "extension", "adapters"):
            os.symlink(os.path.join(ROOT, name), os.path.join(folder, name))
        os.unlink(self.pc.in_home(".local/bin/glanceagent"))
        os.unlink(self.pc.hook)
        r = subprocess.run([os.path.join(folder, "glanceagent"), "doctor"], env=self.pc.env, capture_output=True, text=True)
        self.assertIn("~/'My Downloads/glanceagent' install --claude", r.stdout)

    def test_plain_text_names_the_fix(self):
        os.unlink(self.pc.hook)
        r = self.pc.run("doctor")
        self.assertEqual(r.returncode, 1)
        self.assertRegex(r.stdout, r"BROKEN +Claude Code is not connected")
        self.assertIn("glanceagent install --claude", r.stdout)


if __name__ == "__main__":
    unittest.main()
