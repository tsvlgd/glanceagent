"""Installing and removing never harms what the user already has."""
import json
import os
import subprocess
import unittest

from tests.python.helpers import UUID, FakeComputer, changed

USER_SETTINGS = {"model": "opus", "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "notify-send done"}]}]}}


class InstallSafetyTests(unittest.TestCase):
    def setUp(self):
        self.pc = FakeComputer()
        self.addCleanup(self.pc.cleanup)
        self.settings = self.pc.in_home(".claude/settings.json")
        self.pc.write_json(self.settings, USER_SETTINGS)
        os.makedirs(self.pc.in_home(".config/opencode"))
        self.command = self.pc.in_home(".local/bin/glanceagent")
        self.plugin = self.pc.in_home(".config/opencode/plugins/glanceagent.js")

    def install(self, *args, **env):
        r = self.pc.run("install", *args, **env)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r

    def installed(self, *args, **env):
        return subprocess.run([self.command, *args], env={**self.pc.env, **env}, capture_output=True, text=True)

    def read(self, path):
        with open(path) as fh:
            return json.load(fh)

    # Uninstall

    def test_uninstall_with_any_other_argument_changes_nothing(self):
        self.install()
        before = self.pc.files()
        for args, status in ((["--help"], 0), (["-h"], 0), (["-n"], 2), (["--dryrun"], 2), (["--claude", "--dry-run"], 2), (["--dry-run", "--help"], 0)):
            with self.subTest(args):
                r = self.installed("uninstall", *args)
                self.assertEqual(r.returncode, status, r.stdout + r.stderr)
                self.assertEqual(changed(before, self.pc.files()), [])
                self.assertIn(UUID, self.pc.setting("enabled-extensions"))

    def test_uninstall_cleans_the_settings_file_install_changed(self):
        other = self.pc.in_home("work/claude")
        self.pc.write_json(os.path.join(other, "settings.json"), USER_SETTINGS)
        self.install(CLAUDE_CONFIG_DIR=other)
        self.install()  # and the usual one
        self.assertEqual(self.installed("uninstall").returncode, 0)
        self.assertEqual(self.read(os.path.join(other, "settings.json")), USER_SETTINGS)
        self.assertEqual(self.read(self.settings), USER_SETTINGS)

    def test_uninstall_without_gnome_still_removes_the_hooks(self):
        self.install()
        for missing in ("gsettings", "dconf"), ():
            with self.subTest(missing):
                self.install()
                if not missing:
                    self.pc.command("gsettings", '#!/bin/bash\necho "No such schema" >&2\nexit 1\n')
                r = self.installed("uninstall", PATH=self.pc.without(*missing))
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertEqual(self.read(self.settings), USER_SETTINGS)
                self.assertFalse(os.path.exists(self.plugin))
                self.assertFalse(os.path.exists(self.pc.extension))
                self.assertFalse(os.path.lexists(self.command))

    def test_uninstall_without_python_says_so_and_changes_nothing(self):
        self.install()
        before = self.pc.files()
        r = self.installed("uninstall", PATH=self.pc.without("python3"))
        self.assertEqual(r.returncode, 1)
        self.assertIn("python3 is missing", r.stderr)
        self.assertEqual(changed(before, self.pc.files()), [])

    def test_uninstall_keeps_the_hook_file_while_entries_need_it(self):
        self.install()
        with open(self.settings) as fh:
            text = fh.read()
        with open(self.settings, "w") as fh:
            fh.write(text + "// a note\n")
        r = self.installed("uninstall")
        self.assertEqual(r.returncode, 1)
        self.assertIn("Still there:", r.stderr)
        self.assertTrue(os.path.exists(self.pc.hook))
        self.assertFalse(os.path.exists(self.plugin))  # the rest is gone
        self.assertFalse(os.path.exists(self.pc.extension))
        with open(self.settings, "w") as fh:
            fh.write(text)
        self.assertEqual(self.installed("uninstall").returncode, 0)  # and it can be finished
        self.assertFalse(os.path.exists(self.pc.hook))

    def test_unreadable_settings_without_our_hooks_do_not_matter(self):
        self.install("--opencode")
        with open(self.settings, "w") as fh:
            fh.write("{} // mine\n")
        self.assertEqual(self.installed("uninstall").returncode, 0)
        with open(self.settings) as fh:
            self.assertEqual(fh.read(), "{} // mine\n")

    def test_uninstall_also_forgets_that_it_was_switched_off(self):
        self.install()
        self.pc.setting("disabled-extensions", f"['{UUID}', 'other@x.org']")
        self.installed("uninstall")
        self.assertEqual(self.pc.setting("disabled-extensions"), "['other@x.org']")

    # Install

    def test_unfit_settings_stop_the_install_before_any_change(self):
        readonly = self.pc.in_home("store")
        self.pc.write_json(os.path.join(readonly, "settings.json"), USER_SETTINGS)
        os.chmod(readonly, 0o500)
        self.addCleanup(os.chmod, readonly, 0o700)
        cases = {"note": lambda: self.write("{} // note"), "hooks list": lambda: self.write('{"hooks": []}'),
                 "read only file": lambda: (self.write("{}"), os.chmod(self.settings, 0o444)),
                 "read only folder": lambda: (os.unlink(self.settings), os.symlink(os.path.join(readonly, "settings.json"), self.settings))}
        for name, prepare in cases.items():
            with self.subTest(name):
                prepare()
                before = self.pc.files()
                r = self.pc.run("install")
                self.assertEqual(r.returncode, 1)
                self.assertNotIn("Traceback", r.stderr)
                self.assertIn("Nothing was changed.", r.stderr)
                self.assertEqual(changed(before, self.pc.files()), [])
                self.assertEqual(self.pc.setting("enabled-extensions"), "")
        self.install("--extension", "--opencode")  # the way out it names

    def test_uninstall_leaves_a_read_only_settings_file_alone(self):
        self.install()
        with open(self.settings, "rb") as fh:
            before = fh.read()
        os.chmod(self.settings, 0o444)
        r = self.installed("uninstall")
        self.assertIn("the file is read only", r.stderr)
        self.assertNotIn("Traceback", r.stderr)
        with open(self.settings, "rb") as fh:
            self.assertEqual(fh.read(), before)
        self.assertEqual(os.stat(self.settings).st_mode & 0o777, 0o444)

    def write(self, text):
        with open(self.settings, "w") as fh:
            fh.write(text)

    def test_reinstall_through_a_linked_home_keeps_the_tools(self):
        link = self.pc.path("linked-home")
        os.symlink(self.pc.home, link)
        self.install(HOME=link)
        r = subprocess.run([os.path.join(link, ".local/bin/glanceagent"), "install"], env={**self.pc.env, "HOME": link}, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.installed("--help").returncode, 0)
        self.assertTrue(os.path.exists(self.pc.in_home(".local/share/glanceagent/app/scripts/install.sh")))

    def test_failed_copy_keeps_the_working_version(self):
        self.install()
        before = self.pc.files()
        self.pc.command("cp", f'#!/bin/bash\n[[ "${{!#}}" == *extensions/.glanceagent.new ]] && exit 1\nexec /bin/cp "$@"\n')
        self.assertNotEqual(self.pc.run("install").returncode, 0)
        self.assertEqual(changed(before, self.pc.files()), [])

    def test_says_when_it_could_not_switch_it_on(self):
        self.pc.command("gsettings", '#!/bin/bash\n[ "$1" = get ] && echo "@as []"\nexit 0\n')
        out = self.install().stdout
        self.assertNotIn("Installed and switched on", out)
        self.assertIn("could not be switched on from here", out)
        self.assertIn(f"gnome-extensions enable {UUID}", out)  # comes with GNOME, unlike Extension Manager

    def test_a_users_own_command_link_is_kept(self):
        mine = self.pc.in_home("bin/mine")
        os.makedirs(os.path.dirname(mine))
        with open(mine, "w") as fh:
            fh.write("mine\n")
        os.makedirs(os.path.dirname(self.command))
        os.symlink(mine, self.command)
        self.assertIn("Kept your own", self.install().stdout)
        self.assertEqual(os.readlink(self.command), mine)
        self.pc.run("uninstall")
        self.assertEqual(os.readlink(self.command), mine)

    def test_tells_a_kde_user(self):
        self.assertIn("only works in GNOME", self.install(XDG_CURRENT_DESKTOP="KDE").stdout)
        self.assertNotIn("only works in GNOME", self.install(XDG_CURRENT_DESKTOP="ubuntu:GNOME").stdout)

    def test_unreadable_gnome_version_is_explained(self):
        self.pc.command("gnome-shell", "#!/bin/bash\nexit 1\n")
        r = self.pc.run("install")
        self.assertEqual(r.returncode, 1)
        self.assertIn("could not read the GNOME version", r.stderr)

    def test_help_and_typos_install_nothing(self):
        before = self.pc.files()
        for args, status in ((["--help"], 0), (["--dryrun"], 2)):
            self.assertEqual(self.pc.run("install", *args).returncode, status)
            self.assertEqual(changed(before, self.pc.files()), [])


if __name__ == "__main__":
    unittest.main()
