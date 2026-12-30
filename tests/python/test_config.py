"""glanceagent config: explains itself, changes one thing, refuses what is wrong.

Runs the real gsettings on a keyfile in a throwaway HOME, so the settings of
the desktop it runs on are never read or written.
"""
import os
import re
import shutil
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET

from tests.python.helpers import ROOT, UUID

SCHEMA = "org.gnome.shell.extensions.glanceagent"
SOURCE = os.path.join(ROOT, "extension", UUID, "schemas", f"{SCHEMA}.gschema.xml")


@unittest.skipUnless(shutil.which("gsettings") and shutil.which("glib-compile-schemas"), "needs gsettings and glib-compile-schemas")
class ConfigTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = tmp.name
        # Where the installer puts it. There is no running shell to ask in here.
        self.schemas = os.path.join(self.home, ".local/share/gnome-shell/extensions", UUID, "schemas")
        os.makedirs(self.schemas)
        os.makedirs(os.path.join(self.home, "proc"))
        os.makedirs(os.path.join(self.home, "bin"))
        shutil.copy(SOURCE, self.schemas)
        self.compile()
        self.env = {"PATH": f"{self.home}/bin:/usr/bin:/bin", "HOME": self.home, "LANG": "C.UTF-8", "GSETTINGS_BACKEND": "keyfile",
                    "XDG_CONFIG_HOME": f"{self.home}/.config", "XDG_RUNTIME_DIR": self.home, "AIMON_PROC_DIR": f"{self.home}/proc"}

    def compile(self):
        subprocess.run(["glib-compile-schemas", self.schemas], check=True)

    def run_it(self, *args, action="config", **env):
        return subprocess.run([os.path.join(ROOT, "glanceagent"), action, *args], env={**self.env, **env},
                              capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)

    def ok(self, *args):
        r = self.run_it(*args)
        self.assertEqual((r.returncode, r.stderr), (0, ""), args)
        return r.stdout.strip()

    def saved(self):
        path = os.path.join(self.home, ".config/glib-2.0/settings/keyfile")
        if not os.path.exists(path):
            return ""
        with open(path) as fh:
            return fh.read()

    def test_the_list_explains_every_setting(self):
        out = self.ok()
        for key in ET.parse(SOURCE).getroot().iter("key"):
            name = key.get("name")
            if name in ("icon-size", "size-limit", "tile-positions", "panel-placement"):
                self.assertNotRegex(out, rf"(?m)^{name} = ")
                continue
            self.assertRegex(out, rf"(?m)^{name} = |also called {name}\)$")
            self.assertIn(f"    {key.findtext('summary')}. {key.findtext('description')}\n", out)
        self.assertIn("size = 0   (0 to 64, also called logo-size)", out)
        self.assertIn("edge = left   (left or right)", out)
        self.assertIn("fullscreen = on   (on or off, also called approvals-get-through)", out)

    def test_the_list_follows_the_installed_schema(self):
        path = os.path.join(self.schemas, f"{SCHEMA}.gschema.xml")
        with open(path) as fh:
            text = fh.read()
        with open(path, "w") as fh:
            fh.write(text.replace('<range min="0" max="40"/>', '<range min="0" max="41"/>'))
        self.compile()
        self.assertIn("spacing = 10   (0 to 41)", self.ok())
        self.ok("set", "spacing", "41")

    def test_set_get_and_reset(self):
        for name, key, typed, shown in (("size", "logo-size", "28", "28"), ("top-bar", "panel-indicators", "off", "off"),
                                        ("desktop-icons", "desktop-tiles", "off", "off"), ("float", "desktop-play", "off", "off"),
                                        ("fullscreen", "approvals-get-through", "No", "off"), ("notify-done", "notify-completed", "false", "off"),
                                        ("show-on", "show-on", "always", "always"), ("edge", "edge", "right", "right"),
                                        ("terminal-command", "terminal-command", r"""x 'a b' "c" \d %d""", r"""x 'a b' "c" \d %d"""),
                                        ("tile-positions", "tile-positions", '{"a": {"x": 1}}', '{"a": {"x": 1}}')):
            before = self.ok("get", name)
            self.assertEqual(self.ok("set", name, typed), f"{name} = {shown}")
            self.assertEqual((self.ok("get", name), self.ok("get", key)), (shown, shown))
            self.assertIn(f"{key}=", self.saved())
            self.ok("reset", key)
            self.assertEqual(self.ok("get", name), before)
        self.ok("set", "size", "28")
        self.ok("set", "edge", "right")
        self.ok("reset")
        self.assertEqual((self.ok("get", "size"), self.ok("get", "edge")), ("0", "left"))

    def test_a_size_that_does_not_fit_the_bar_says_what_is_used(self):
        # What the extension does when it sees the bar.
        subprocess.run(["gsettings", "--schemadir", self.schemas, "set", SCHEMA, "size-limit", "36"], env=self.env, check=True)
        note = "44 asked, 36 used: that is the largest that fits your top bar."
        self.assertEqual(self.ok("set", "size", "44"), f"size = 44\n{note}")
        out = self.ok()
        self.assertIn("size = 44   (0 to 36 on this computer, also called logo-size)", out)
        self.assertIn(note, out)
        self.assertEqual(self.ok("set", "size", "36"), "size = 36")

    def test_what_is_wrong_is_refused_and_changes_nothing(self):
        self.ok("set", "size", "28")
        before = self.saved()
        for args, says in ((("set", "size", "65"), "0 to 64"), (("set", "size", "big"), "0 to 64"), (("set", "size", "-1"), "0 to 64"),
                           (("set", "float", "maybe"), "on or off"), (("set", "edge", "top"), "left or right"),
                           (("set", "tile-positions", "[1]"), "JSON"), (("set", "tile-positions", "{"), "JSON"),
                           (("set", "terminal-command", "a\nb"), "text"),
                           (("set", "colour", "red"), "no setting called 'colour'"), (("get", "colour"), "no setting"),
                           (("reset", "colour"), "no setting"), (("set", "icon-size", "30"), "now called size"),
                           (("set", "size"), "Use:"), (("set", "size", "1", "2"), "Use:"), (("get",), "Use:"), (("size", "30"), "Use:")):
            r = self.run_it(*args)
            self.assertEqual((r.returncode, r.stdout), (2, ""), args)
            self.assertIn(says, r.stderr)
            self.assertEqual(len(r.stderr.strip().splitlines()), 1, r.stderr)
            self.assertEqual(self.saved(), before, args)

    def test_a_value_that_was_not_saved_is_not_called_saved(self):
        r = self.run_it("set", "size", "28", GSETTINGS_BACKEND="memory")
        self.assertEqual(r.returncode, 1)
        self.assertIn("could not be saved", r.stderr)

    def test_without_the_extension(self):
        shutil.rmtree(self.schemas)
        r = self.run_it()
        self.assertEqual(r.returncode, 1)
        self.assertRegex(r.stderr, r"^GlanceAgent is not installed\. Run: \S+ install\n$")

    def test_the_settings_window(self):
        for code in (0, 1):
            with open(f"{self.home}/bin/gnome-extensions", "w") as fh:
                fh.write(f'#!/bin/sh\necho "$@"\nexit {code}\n')
            os.chmod(f"{self.home}/bin/gnome-extensions", 0o755)
            r = self.run_it(action="settings")
            self.assertEqual((r.returncode, r.stdout), (code, f"prefs {UUID}\n"))

    def test_help_names_the_commands(self):
        r = self.run_it(action="--help")
        for name in ("install", "doctor", "config", "settings", "uninstall"):
            self.assertTrue(re.search(rf"^  glanceagent {name} ", r.stdout, re.M), name)
        self.assertIn("config set <name> <value>", self.ok("--help"))


if __name__ == "__main__":
    unittest.main()
