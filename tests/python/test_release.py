"""The release file: same commit, same bytes; installs and uninstalls without git."""
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import unittest
import zipfile
from datetime import datetime, timezone

from tests.python.helpers import ROOT, UUID, FakeComputer, changed

ZIP = f"{UUID}.shell-extension.zip"


def git(*args, cwd=ROOT):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


def tree(folder):
    """{relative path: content}"""
    out = {}
    for base, _dirs, names in os.walk(folder):
        for name in names:
            path = os.path.join(base, name)
            with open(path, "rb") as fh:
                out[os.path.relpath(path, folder)] = fh.read()
    return out


USER_SETTINGS = {"model": "opus", "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "notify-send done"}]}]}}


@unittest.skipUnless(shutil.which("glib-compile-schemas") and shutil.which("git"), "needs git and glib-compile-schemas")
class ReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.out = [os.path.join(cls.tmp.name, n) for n in ("a", "b")]
        for out in cls.out:
            subprocess.run(["python3", os.path.join(ROOT, "scripts", "build_release.py"), "--uncommitted", "--out", out], check=True, capture_output=True)
        cls.archive = next(n for n in os.listdir(cls.out[0]) if n.endswith(".tar.gz"))
        with tarfile.open(os.path.join(cls.out[0], cls.archive)) as tar:
            cls.names = tar.getnames()
            tar.extractall(cls.tmp.name)
        cls.release = os.path.join(cls.tmp.name, cls.archive[:-len(".tar.gz")])

    def setUp(self):
        self.pc = FakeComputer()
        self.addCleanup(self.pc.cleanup)

    def test_same_commit_same_bytes(self):
        sums = []
        for out in self.out:
            with open(os.path.join(out, "SHA256SUMS")) as fh:
                sums.append(fh.read())
        self.assertEqual(sums[0], sums[1])
        self.assertEqual(len(sums[0].splitlines()), 2)
        subprocess.run(["sha256sum", "-c", "SHA256SUMS"], cwd=self.out[0], check=True, capture_output=True)

    def test_every_time_is_the_commit_time(self):
        when = int(git("show", "-s", "--format=%ct", "HEAD"))
        path = os.path.join(self.out[0], self.archive)
        with tarfile.open(path) as tar:
            self.assertEqual({m.mtime for m in tar}, {when})
        with open(path, "rb") as fh:
            self.assertEqual(int.from_bytes(fh.read(8)[4:], "little"), when)
        date = datetime.fromtimestamp(when, timezone.utc).timetuple()[:6]
        with zipfile.ZipFile(os.path.join(self.out[0], ZIP)) as z:
            self.assertEqual({i.date_time for i in z.infolist()}, {(*date[:5], date[5] // 2 * 2)})

    def test_holds_only_what_a_user_needs(self):
        names = "\n".join(self.names)
        for wanted in ("/glanceagent", "/INSTALL.md", "/LICENSE", "/NOTICES.txt", "/glanceagent_hook.py", "/moved_hook.py", "/gschemas.compiled", "/metadata.json"):
            self.assertIn(wanted, names)
        for unwanted in ("devcontrol", "tests/", "docs/", ".git", "__pycache__"):
            self.assertNotIn(unwanted, names)

    def test_extension_zip_is_complete(self):
        with zipfile.ZipFile(os.path.join(self.out[0], ZIP)) as z:
            names = z.namelist()
            meta = json.loads(z.read("metadata.json"))
            in_zip = {n: z.read(n) for n in names}
        # The container check proves the archive's copy loads; this makes the zip the same.
        self.assertEqual(changed(tree(os.path.join(self.release, "extension", UUID)), in_zip), [])
        self.assertIn("extension.js", names)
        self.assertIn("NOTICES.txt", names)
        self.assertNotIn("lib/devcontrol.js", names)
        self.assertEqual(meta["uuid"], UUID)
        self.assertRegex(meta["version-name"], r"^[A-Za-z0-9 .]{1,16}$")

    def test_every_part_has_the_same_version(self):
        with open(os.path.join(self.release, "extension", UUID, "metadata.json")) as fh:
            version = json.load(fh)["version-name"]
        for path, line in (("claude-code/glanceagent_hook.py", f'\nVERSION = "{version}"'), ("opencode/glanceagent.js", f"\nconst VERSION = '{version}';")):
            with open(os.path.join(self.release, "adapters", path)) as fh, open(os.path.join(ROOT, "adapters", path)) as source:
                text, plain = fh.read(), source.read()
            self.assertIn(line, text)
            self.assertEqual(text.replace(line, line.replace(version, "source")), plain, "nothing else changes")
        os.makedirs(self.pc.in_home(".claude"))
        os.makedirs(self.pc.in_home(".config/opencode"))
        self.pc.run("install", root=self.release)
        checks = {c["id"]: c for c in json.loads(self.pc.run("doctor", "--json").stdout)["checks"]}
        self.assertEqual(checks["versions"]["status"], "ok", checks["versions"])

    def test_preview_changes_nothing(self):
        self.pc.write_json(self.pc.in_home(".claude/settings.json"), USER_SETTINGS)
        before = self.pc.files()
        r = self.pc.run("install", "--dry-run", root=self.release)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Nothing was changed.", r.stdout)
        self.assertEqual(changed(before, self.pc.files()), [])
        self.assertEqual(self.pc.setting("enabled-extensions"), "")

    def test_install_then_uninstall_restores_everything(self):
        self.pc.write_json(self.pc.in_home(".claude/settings.json"), USER_SETTINGS)
        os.makedirs(self.pc.in_home(".config/opencode"))
        self.pc.setting("enabled-extensions", "['other@x.org']")
        self.pc.setting("disabled-extensions", f"['{UUID}']")
        r = self.pc.run("install", root=self.release)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Found Claude Code.", r.stdout)
        self.assertIn("Found OpenCode.", r.stdout)
        self.assertIn("Log out and back in", r.stdout)
        self.assertIn("doctor", r.stdout)
        self.assertEqual(self.pc.setting("enabled-extensions"), f"['other@x.org', '{UUID}']")
        self.assertNotIn(UUID, self.pc.setting("disabled-extensions"))
        self.assertTrue(os.path.exists(os.path.join(self.pc.extension, "schemas", "gschemas.compiled")))
        self.assertFalse(os.path.exists(os.path.join(self.pc.extension, "lib", "devcontrol.js")))
        # What arrived is what the repository holds.
        shipped, repo = tree(self.pc.extension), tree(os.path.join(ROOT, "extension", UUID))
        for name in ("lib/devcontrol.js", "metadata.json", "schemas/gschemas.compiled"):
            repo.pop(name, None)
        for name in ("metadata.json", "schemas/gschemas.compiled", ".enabled-extensions.before"):
            shipped.pop(name)
        self.assertEqual(changed(repo, shipped), [])
        with open(self.pc.in_home(".config/opencode/plugins/glanceagent.js"), "rb") as a, \
                open(os.path.join(self.release, "adapters", "opencode", "glanceagent.js"), "rb") as b:
            self.assertEqual(a.read(), b.read())
        # The download can go: the installed command does the rest.
        command = self.pc.in_home(".local/bin/glanceagent")
        again = subprocess.run([command, "install"], env=self.pc.env, capture_output=True, text=True)
        self.assertEqual(again.returncode, 0, again.stderr)
        r = subprocess.run([command, "uninstall"], env=self.pc.env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        left = [f for f in self.pc.files() if ".glanceagent-backup-" not in f]
        self.assertEqual(left, [".claude/settings.json"])
        self.assertFalse(os.path.lexists(command))
        with open(self.pc.in_home(".claude/settings.json")) as fh:
            self.assertEqual(json.load(fh), USER_SETTINGS)
        self.assertEqual(self.pc.setting("enabled-extensions"), "['other@x.org']")

    def test_only_agents_that_exist_are_touched(self):
        r = self.pc.run("install", root=self.release)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Found no supported agent", r.stdout)
        self.assertFalse(os.path.exists(self.pc.in_home(".claude")))
        self.assertFalse(os.path.exists(self.pc.in_home(".config/opencode")))

    def test_unsupported_gnome_stops_before_any_change(self):
        self.pc.command("gnome-shell", '#!/bin/bash\necho "GNOME Shell 45.2"\n')
        r = self.pc.run("install", root=self.release)
        self.assertEqual(r.returncode, 1)
        self.assertIn("GNOME 45", r.stderr)
        self.assertIn("46 to 51", r.stderr)
        self.assertEqual(self.pc.files(), {})

    def test_linked_claude_settings_stay_a_link(self):
        real = self.pc.in_home("dotfiles/claude.json")
        self.pc.write_json(real, USER_SETTINGS)
        os.makedirs(self.pc.in_home(".claude"))
        os.symlink(real, self.pc.in_home(".claude/settings.json"))
        self.assertEqual(self.pc.run("install", root=self.release).returncode, 0)
        self.assertTrue(os.path.islink(self.pc.in_home(".claude/settings.json")))
        with open(real) as fh:
            self.assertIn("glanceagent_hook.py", fh.read())

    def test_broken_claude_settings_are_left_alone(self):
        path = self.pc.in_home(".claude/settings.json")
        os.makedirs(os.path.dirname(path))
        with open(path, "w") as fh:
            fh.write("{oops")
        r = self.pc.run("install", root=self.release)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("not valid JSON", r.stderr)
        with open(path) as fh:
            self.assertEqual(fh.read(), "{oops")


@unittest.skipUnless(shutil.which("glib-compile-schemas") and shutil.which("git"), "needs git and glib-compile-schemas")
class BuildTests(unittest.TestCase):
    """The builder in a small repository of its own, where tags can be set."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo, self.out = os.path.join(tmp.name, "repo"), os.path.join(tmp.name, "dist")
        for path in ("glanceagent", "LICENSE", "package.json", "extension", "adapters", "scripts", "docs/INSTALL.md"):
            target = os.path.join(self.repo, path)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            (shutil.copytree if os.path.isdir(os.path.join(ROOT, path)) else shutil.copy)(os.path.join(ROOT, path), target)
        self.git("init", "-q")
        self.git("add", "-A")
        self.git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "x")

    def git(self, *args):
        return git(*args, cwd=self.repo)

    def build(self, *args):
        r = subprocess.run(["python3", os.path.join(self.repo, "scripts", "build_release.py"), "--out", self.out, *args],
                           capture_output=True, text=True)
        names = sorted(os.listdir(self.out)) if os.path.isdir(self.out) else []
        return r, [n for n in names if n.endswith(".tar.gz")]

    def test_version_comes_from_the_tag(self):
        self.git("tag", "v0.2.0-beta.1")
        self.assertEqual(self.build()[1], ["glanceagent-0.2.0-beta.1.tar.gz"])
        self.git("tag", "v0.2.0")  # the tested beta becomes the release
        r, _ = self.build()
        self.assertEqual(r.returncode, 1)
        self.assertIn("--tag", r.stderr)
        self.assertEqual(self.build("--tag", "v0.2.0")[1], ["glanceagent-0.2.0.tar.gz"])  # and the old one is gone
        self.assertEqual(self.build("--tag", "v9.9.9")[0].returncode, 1)

    def test_line_ending_setting_does_not_reach_the_archive(self):
        self.build()
        with open(os.path.join(self.out, "SHA256SUMS")) as fh:
            before = fh.read()
        self.git("config", "core.autocrlf", "true")
        self.build()
        with open(os.path.join(self.out, "SHA256SUMS")) as fh:
            self.assertEqual(fh.read(), before)


class ContainerTestTests(unittest.TestCase):
    """Asked for a release file, the container check never tests something else."""

    def test_refuses_without_exactly_one_archive(self):
        with tempfile.TemporaryDirectory() as tmp:
            engine = os.path.join(tmp, "engine")
            with open(engine, "w") as fh:
                fh.write(f"#!/bin/bash\ntouch {tmp}/started\n")
            os.chmod(engine, 0o755)
            folder = os.path.join(tmp, "dist")
            for names in (None, [], ["glanceagent-1.tar.gz", "glanceagent-2.tar.gz"]):
                with self.subTest(names):
                    if names is not None:
                        os.makedirs(folder, exist_ok=True)
                        for name in names:
                            open(os.path.join(folder, name), "w").close()
                    r = subprocess.run([os.path.join(ROOT, "scripts", "container-test.sh"), "fedora-43"],
                                       env={**os.environ, "AIMON_RELEASE": folder, "CONTAINER_ENGINE": engine}, capture_output=True, text=True)
                    self.assertEqual(r.returncode, 2, r.stdout)
                    self.assertIn("exactly one", r.stdout)
                    self.assertFalse(os.path.exists(os.path.join(tmp, "started")))


if __name__ == "__main__":
    unittest.main()
