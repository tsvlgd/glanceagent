"""glanceagent doctor names each broken link. Each test breaks one thing."""
import json
import os
import shutil
import subprocess
import time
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
        self.assertNotIn("Traceback", r.stderr)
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

    def test_never_shows_what_the_user_typed_in_opencode(self):
        self.opencode()
        self.plugin_is("0.2.0")
        self.pc.process(300, "opencode", age=60)
        now = time.time()
        rows = [{"v": 1, "ts": now, "kind": "session_start", "pid": 300, "adapter": "0.1.0", "title": "secret title", "cwd": "/secret/folder"},
                {"v": 1, "ts": now, "kind": "prompt", "pid": 300, "detail": "my \"session_start\" secret prompt"}]
        self.pc.report("opencode", "".join(json.dumps(r) + "\n" for r in rows))
        for args in ((), ("--json",)):
            r = self.pc.run("doctor", *args)
            self.assertIn("another copy of the plugin", r.stdout, "the report was read")
            self.assertNotIn("secret", r.stdout + r.stderr)
            self.assertNotIn(self.pc.home, r.stdout + r.stderr)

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

    # Versions. A source copy has none, so these tests write them in.
    def replace(self, path, old, new):
        with open(path) as fh:
            text = fh.read()
        self.assertEqual(text.count(old), 1, old)
        with open(path, "w") as fh:
            fh.write(text.replace(old, new))

    def hook_is(self, version="source", schema=1):
        self.replace(self.pc.hook, 'VERSION = "source"', f'VERSION = "{version}"')
        self.replace(self.pc.hook, "SCHEMA_VERSION = 1\n", f"SCHEMA_VERSION = {schema}\n")

    def plugin_is(self, version="source", schema=1):
        path = self.pc.in_home(".config/opencode/plugins/glanceagent.js")
        self.replace(path, "const VERSION = 'source'", f"const VERSION = '{version}'")
        self.replace(path, "const SCHEMA_VERSION = 1;", f"const SCHEMA_VERSION = {schema};")

    def extension_is(self, version=None, schema=1, folder=None):
        folder = folder or self.pc.extension
        if version:
            path = os.path.join(folder, "metadata.json")
            with open(path) as fh:
                meta = json.load(fh)
            self.pc.write_json(path, {**meta, "version-name": version})
            if folder == self.pc.extension:
                self.pc.extension_state(1, version=version)
        self.replace(os.path.join(folder, "lib", "core", "model.js"), "SCHEMA_VERSION = 1;", f"SCHEMA_VERSION = {schema};")

    def tools_are(self, version, schema=1):
        self.extension_is(version, schema, self.pc.in_home(".local/share/glanceagent/app/extension", UUID))

    def installed_doctor(self):
        """The kept copy: it knows which version it can install."""
        r = subprocess.run([self.pc.in_home(".local/bin/glanceagent"), "doctor", "--json"], env=self.pc.env, capture_output=True, text=True)
        self.assertEqual(r.stderr, "")
        data = json.loads(r.stdout)
        return {c["id"]: c for c in data["checks"]}, data

    def test_source_copies_are_not_compared(self):
        self.opencode()
        self.assertNotIn("versions", self.doctor()[0])
        self.extension_is("0.2.0")
        self.assertNotIn("versions", self.doctor()[0])

    def test_names_the_older_part(self):
        for extension, hook, text in (
                ("0.10.0", "0.9.0", "The Claude Code hook (0.9.0) is older than the extension (0.10.0)."),
                ("0.2.0 beta.2", "0.2.0", "The extension (0.2.0 beta.2) is older than the Claude Code hook (0.2.0)."),
                ("0.2.0 beta.10", "0.2.0 beta.9", "The Claude Code hook (0.2.0 beta.9) is older than the extension (0.2.0 beta.10)."),
                ("0.2.0 rc10", "0.2.0 rc2", "The Claude Code hook (0.2.0 rc2) is older than the extension (0.2.0 rc10)."),
                ("0.1.0 dev.aaaaaa", "0.2.0", "The extension (0.1.0 dev.aaaaaa) and the Claude Code hook (0.2.0) come from different builds.")):
            with self.subTest(text):
                self.setUp()
                self.extension_is(extension)
                self.hook_is(hook)
                checks, data = self.doctor()
                self.assertTrue(data["ok"], "it still works")
                self.assertEqual((checks["versions"]["status"], checks["versions"]["text"]), ("update", text))
                self.assertNotIn("No problem found", self.pc.run("doctor").stdout)

    def test_same_version_is_fine(self):
        self.opencode()
        self.extension_is("0.2.0")
        self.hook_is("0.2.0")
        self.plugin_is("0.2.0")
        self.assertEqual(self.doctor()[0]["versions"]["status"], "ok")

    def test_two_older_parts_are_one_line(self):
        self.opencode()
        self.extension_is("0.2.0")
        self.hook_is("0.1.0")
        self.plugin_is("0.1.0")
        checks, data = self.doctor()
        self.assertEqual([c["id"] for c in data["checks"]].count("versions"), 1)
        self.assertIn("The Claude Code hook (0.1.0) and the OpenCode plugin (0.1.0) are older", checks["versions"]["text"])

    def test_says_when_reports_cannot_be_read(self):
        self.hook_is(schema=2)
        self.assert_broken("versions", "The extension is older than the Claude Code hook and cannot read its reports.")
        self.setUp()
        self.extension_is(schema=2)
        self.assert_broken("versions", "The Claude Code hook is older than the extension, which cannot read its reports.")

    def test_the_fix_is_one_that_helps(self):
        # The kept tools are the older ones, as after an update of the extension alone.
        self.extension_is("0.3.0", schema=2)
        self.hook_is("0.2.0")
        self.tools_are("0.2.0")
        self.assertIn("Download the newest", self.installed_doctor()[0]["versions"]["fix"])
        self.setUp()
        self.extension_is("0.3.0", schema=2)
        self.hook_is("0.2.0")
        self.tools_are("0.3.0", schema=2)
        self.assertIn("glanceagent install", self.installed_doctor()[0]["versions"]["fix"])
        self.assertNotIn("Download", self.installed_doctor()[0]["versions"]["fix"])

    def test_the_installer_is_not_suggested_when_it_has_an_older_extension(self):
        for extension in ("0.4.0", "0.4.0 dev.aaaaaa"):
            for schema in (1, 2):
                with self.subTest((extension, schema)):
                    self.setUp()
                    self.extension_is(extension, schema)
                    self.hook_is("0.2.0")
                    self.tools_are("0.3.0", schema)
                    self.assertIn("Download the newest", self.installed_doctor()[0]["versions"]["fix"])

    def test_three_different_builds_are_a_list(self):
        self.opencode()
        self.extension_is("0.1.0 dev.aaaaaa")
        self.hook_is("0.1.0 dev.bbbbbb")
        self.plugin_is("0.1.0 dev.cccccc")
        self.assertEqual(self.doctor()[0]["versions"]["text"], "The extension (0.1.0 dev.aaaaaa), the Claude Code hook (0.1.0 dev.bbbbbb) "
                         "and the OpenCode plugin (0.1.0 dev.cccccc) come from different builds.")

    def test_a_version_that_is_not_text(self):
        path = os.path.join(self.pc.extension, "metadata.json")
        with open(path) as fh:
            meta = json.load(fh)
        self.hook_is("0.2.0")
        for value in (3, ["0.2.0"], {"a": 1}, True):
            with self.subTest(value):
                self.pc.write_json(path, {**meta, "version-name": value})
                self.assertNotIn("versions", self.doctor()[0])

    def test_shows_only_versions_that_look_like_one(self):
        path = os.path.join(self.pc.extension, "metadata.json")
        with open(path) as fh:
            meta = json.load(fh)
        for bad in ("9" * 20000, "0.2.0\x1b[31m", "0.2.0\nBROKEN   forged"):
            with self.subTest(bad[:20]):
                self.setUp()
                self.opencode()
                self.extension_is("0.3.0")
                self.replace(self.pc.hook, 'VERSION = "source"', f"VERSION = {bad!r}")
                self.replace(self.pc.in_home(".config/opencode/plugins/glanceagent.js"), "const VERSION = 'source'", f"const VERSION = '{bad}'")
                in_adapters = self.pc.run("doctor").stdout
                self.setUp()
                self.hook_is("0.3.0")
                self.pc.write_json(path, {**meta, "version-name": bad})
                for out in (in_adapters, self.pc.run("doctor").stdout):
                    self.assertLess(len(out), 3000)
                    self.assertNotIn("\x1b", out)
                    self.assertNotIn("forged", out)

    def test_odd_files_among_the_reports(self):
        self.opencode()
        self.plugin_is("0.2.0")
        first = json.dumps({"v": 1, "ts": time.time(), "kind": "session_start", "pid": 300, "adapter": "0.1.0"}) + "\n"
        self.pc.report("opencode", first + '{"kind":"session_start","x":' + "[" * 100000 + "\n")
        os.mkfifo(os.path.join(self.pc.spool, "opencode--pipe.jsonl"))
        os.symlink("/dev/zero", os.path.join(self.pc.spool, "opencode--zero.jsonl"))
        with open(os.path.join(self.pc.spool, "opencode--big.jsonl"), "w") as fh:
            fh.truncate(2 * 1024 ** 3)  # takes no space, but reading it all would
        limit = f"ulimit -v {1024 * 1024}; exec timeout 20 {self.pc.in_home('.local/bin/glanceagent')} doctor --json"

        def doctor():
            r = subprocess.run(["bash", "-c", limit], env=self.pc.env, capture_output=True, text=True)
            self.assertEqual(r.stderr, "")
            return {c["id"] for c in json.loads(r.stdout)["checks"]}

        self.assertNotIn("opencode-running", doctor(), "no OpenCode runs")
        self.pc.process(300, "opencode", age=60)
        self.assertIn("opencode-running", doctor(), "the good report is still found")

    def test_many_full_report_files_do_not_take_long(self):
        self.opencode()
        self.plugin_is("0.2.0")
        self.pc.process(300, "opencode", age=60)
        row = json.dumps({"v": 1, "ts": time.time(), "kind": "session_start", "pid": 300, "adapter": "0.1.0"}) + "\n"
        full = os.path.join(self.pc.spool, "opencode--0.jsonl")
        with open(full, "w") as fh:
            fh.write(row * (512 * 1024 // len(row)))
        for i in range(1, 200):
            os.link(full, os.path.join(self.pc.spool, f"opencode--{i}.jsonl"))
        started = time.monotonic()
        self.assertIn("opencode-running", self.doctor()[0])
        self.assertLess(time.monotonic() - started, 5)

    def test_odd_metadata(self):
        path = os.path.join(self.pc.extension, "metadata.json")
        with open(path) as fh:
            meta = json.load(fh)
        for value in (46, [["46", "x\x1b[31m"], {"a": 1}], "46", [46]):
            with self.subTest(value):
                self.pc.write_json(path, {**meta, "shell-version": value})
                self.pc.command("gnome-shell", '#!/bin/bash\necho "GNOME Shell 45.2"\n')
                self.assertIn("GNOME 46 to 51", self.doctor()[0]["gnome"]["fix"])
        os.unlink(path)
        os.mkfifo(path)
        r = subprocess.run(["timeout", "20", self.pc.in_home(".local/bin/glanceagent"), "doctor", "--json"], env=self.pc.env, capture_output=True, text=True)
        self.assertEqual(r.stderr, "")
        checks = {c["id"]: c for c in json.loads(r.stdout)["checks"]}
        self.assertIn("incomplete", checks["installed"]["text"])

    def test_an_old_plugin_in_one_of_two_servers(self):
        self.opencode()
        self.plugin_is("0.2.0")
        for pid, version, ts in ((300, "0.1.0", time.time() - 30), (301, "0.2.0", time.time())):
            self.pc.process(pid, "opencode", age=60)
            with open(os.path.join(self.pc.spool, f"opencode--of-{pid}.jsonl"), "w") as fh:
                fh.write(json.dumps({"v": 1, "ts": ts, "kind": "session_start", "pid": pid, "adapter": version}) + "\n")
        self.assertEqual(self.doctor()[0]["opencode-running"]["status"], "update")

    def test_opencode_still_runs_the_plugin_from_before_an_update(self):
        self.opencode()
        self.extension_is("0.2.0")
        self.hook_is("0.2.0")
        self.plugin_is("0.2.0")
        self.pc.process(300, "opencode", age=60)

        def reported(**row):
            self.pc.report("opencode", json.dumps({"v": 1, "ts": time.time(), "kind": "session_start", "pid": 300, **row}) + "\n")
            return self.doctor()[0].get("opencode-running")

        self.assertIsNone(reported(adapter="0.2.0"))
        self.assertIsNone(reported(adapter="0.1.0", pid=301), "its writer is gone")
        self.assertIsNone(reported(adapter="0.1.0", ts=time.time() - 3600), "written before this process started")
        for row in ({"adapter": "0.1.0"}, {}):
            found = reported(**row)
            self.assertEqual(found["status"], "update")
            self.assertIn("Restart OpenCode", found["fix"])
        found = reported(adapter="0.1.0", v=0)
        self.assertEqual(found["status"], "broken")
        self.assertIn("cannot read its reports", found["text"])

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
