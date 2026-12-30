"""The one line install script, against a pretend GitHub on this computer."""
import hashlib
import http.server
import io
import json
import os
import shutil
import signal
import subprocess
import tarfile
import tempfile
import threading
import time
import unittest

from tests.e2e import old_layout
from tests.python.helpers import ROOT, UUID, FakeComputer, changed

SCRIPT = os.path.join(ROOT, "scripts", "get.sh")
REPO = "/tsvlgd/glanceagent/releases"
INSTALLER = '#!/bin/bash\nprintf "%s\\n" "$@" > "$HOME/args"\nprintf "%s\\n" "$(dirname "$0")" > "$HOME/where"\n[ -z "${INSTALLER_WAITS:-}" ] || sleep 30\nexit "${INSTALLER_EXIT:-0}"\n'
TOOLS = "bash env id grep head cut wc sort tar gzip sha256sum mktemp mkdir rm cat dirname chmod python3".split()


def archive(version):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w:gz") as tar:
        info = tarfile.TarInfo(f"glanceagent-{version}/glanceagent")
        info.size, info.mode = len(INSTALLER), 0o755
        tar.addfile(info, io.BytesIO(INSTALLER.encode()))
    return raw.getvalue()


class Server:
    """Pages by path. A page of None hangs, a page with "cut" set ends early."""

    def __init__(self, case):
        self.pages = pages = {}
        self.cut, self.asked = set(), []
        self.release_hang = threading.Event()
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.asked.append(self.path)
                known, body = self.path in pages, pages.get(self.path)
                if known and body is None:
                    outer.release_hang.wait(30)
                    return
                self.send_response(200 if known else 404)
                self.send_header("Content-Length", str(len(body or b"")))
                self.end_headers()
                body = body or b""
                self.wfile.write(body[:len(body) // 2] if self.path in outer.cut else body)

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        case.addCleanup(server.server_close)
        case.addCleanup(server.shutdown)
        case.addCleanup(self.release_hang.set)
        self.address = f"http://127.0.0.1:{server.server_port}"


class GetTests(unittest.TestCase):
    def setUp(self):
        self.server = Server(self)
        self.pages, self.address = self.server.pages, self.server.address
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home, self.tmp = os.path.join(tmp.name, "home"), os.path.join(tmp.name, "tmp")
        self.bin = os.path.join(tmp.name, "bin")
        for folder in (self.home, self.tmp, self.bin):
            os.mkdir(folder)

    def release(self, folder, version, data=None):
        good = archive(version)
        name = f"glanceagent-{version}.tar.gz"
        sums = f"{hashlib.sha256(good).hexdigest()}  {name}\n{'0' * 64}  glanceagent@mehfooj.dev.shell-extension.zip\n"
        self.pages[f"{REPO}/{folder}/SHA256SUMS"] = sums.encode()
        self.pages[f"{REPO}/{folder}/{name}"] = good if data is None else data

    def run_script(self, *args, script=None, path=None, **env):
        if script is None:
            with open(SCRIPT, "rb") as fh:
                script = fh.read()
        r = subprocess.run(["bash", "-s", "--", *args], input=script, capture_output=True, timeout=60, env={
            "PATH": path or "/usr/bin:/bin", "HOME": self.home, "TMPDIR": self.tmp,
            "GLANCEAGENT_TEST_SERVER": self.address, **env})
        self.assertEqual(os.listdir(self.tmp), [], "the download was not removed")
        return r.returncode, r.stdout.decode(), r.stderr.decode()

    def installed(self):
        try:
            with open(os.path.join(self.home, "args")) as fh:
                return fh.read().split()
        except FileNotFoundError:
            return None

    def test_installs_the_newest_release_with_the_given_options(self):
        self.release("latest/download", "0.2.0")
        code, _out, err = self.run_script("--claude", "--dry-run")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(self.installed(), ["install", "--claude", "--dry-run"])

    def test_takes_an_early_release_when_there_is_no_finished_one(self):
        self.pages["/api/repos/tsvlgd/glanceagent/releases?per_page=1"] = b'[{"tag_name": "v0.2.0-beta.1"}]'
        self.release("download/v0.2.0-beta.1", "0.2.0-beta.1")
        self.assertEqual(self.run_script()[0], 0)
        self.assertEqual(self.installed(), ["install"])

    def test_says_so_when_there_is_no_release(self):
        self.pages["/api/repos/tsvlgd/glanceagent/releases?per_page=1"] = b"[]"
        code, _out, err = self.run_script()
        self.assertEqual(code, 1)
        self.assertIn("there is no release yet", err)

    def test_says_so_without_a_connection(self):
        code, _out, err = self.run_script(GLANCEAGENT_TEST_SERVER="http://127.0.0.1:1")
        self.assertEqual(code, 1)
        self.assertIn("connection to GitHub failed", err)

    def test_a_changed_archive_is_not_unpacked(self):
        self.release("latest/download", "0.2.0", data=archive("0.2.0") + b"x")
        code, _out, err = self.run_script()
        self.assertEqual(code, 1)
        self.assertIn("does not match its checksum", err)
        self.assertIsNone(self.installed())

    def test_a_download_that_breaks_off_stops(self):
        self.release("latest/download", "0.2.0")
        for part in ("glanceagent-0.2.0.tar.gz", "SHA256SUMS"):
            with self.subTest(part):
                self.server.cut = {f"{REPO}/latest/download/{part}"}
                code, _out, err = self.run_script()
                self.assertEqual(code, 1)
                self.assertIn("connection to GitHub failed", err)
                self.assertIsNone(self.installed())

    def test_a_page_that_is_no_list_of_checksums_stops(self):
        self.pages[f"{REPO}/latest/download/SHA256SUMS"] = b"<html>Sign in to this network</html>"
        code, _out, err = self.run_script()
        self.assertEqual(code, 1)
        self.assertIn("no usable list of checksums", err)

    def stop_when(self, reached, **env):
        """Press Ctrl+C once reached() is true; returns what the script said."""
        p = subprocess.Popen(["bash", SCRIPT], stderr=subprocess.PIPE, stdout=subprocess.DEVNULL, start_new_session=True,
                             # Tests started in the background inherit an ignored Ctrl+C.
                             preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL), env={
            "PATH": "/usr/bin:/bin", "HOME": self.home, "TMPDIR": self.tmp, "GLANCEAGENT_TEST_SERVER": self.address, **env})
        end = time.time() + 20
        while not reached() and time.time() < end:
            time.sleep(0.05)
        os.killpg(p.pid, signal.SIGINT)  # what Ctrl+C does
        err = p.communicate(timeout=20)[1].decode()
        self.assertNotEqual(p.returncode, 0)
        self.assertEqual(os.listdir(self.tmp), [])
        return err

    def test_stopped_during_the_download_leaves_nothing(self):
        self.release("latest/download", "0.2.0")
        archive_page = f"{REPO}/latest/download/glanceagent-0.2.0.tar.gz"
        self.pages[archive_page] = None  # hangs
        self.assertIn("not installed", self.stop_when(lambda: archive_page in self.server.asked))
        self.assertIsNone(self.installed())

    def test_stopped_while_installing_says_to_run_it_again(self):
        self.release("latest/download", "0.2.0")
        err = self.stop_when(lambda: os.path.exists(os.path.join(self.home, "where")), INSTALLER_WAITS="1")
        self.assertIn("Run the same command again", err)
        self.assertNotIn("not installed", err)

    def test_another_shell_is_told_to_use_bash(self):
        if not shutil.which("dash"):
            self.skipTest("no dash here")
        with open(SCRIPT, "rb") as fh:
            r = subprocess.run(["dash"], stdin=fh, capture_output=True, text=True, timeout=30, env={"PATH": "/usr/bin:/bin", "HOME": self.home})
        self.assertEqual(r.returncode, 1)
        self.assertIn("with bash, not sh", r.stderr)

    def test_a_missing_tool_is_named(self):
        self.release("latest/download", "0.2.0")
        for missing in ("python3", "tar", "gzip", "sha256sum", "mktemp", "grep"):
            with self.subTest(missing):
                path = tempfile.mkdtemp(dir=os.path.dirname(self.bin))
                for tool in [*TOOLS, "curl"]:
                    if tool != missing:
                        os.symlink(shutil.which(tool), os.path.join(path, tool))
                code, _out, err = self.run_script(path=path)
                self.assertEqual(code, 1)
                self.assertIn(f"{missing} is missing", err)
                self.assertIsNone(self.installed())

    def test_a_script_cut_short_does_nothing(self):
        self.release("latest/download", "0.2.0")
        with open(SCRIPT, "rb") as fh:
            whole = fh.read().rstrip(b"\n")
        last = whole.rindex(b"\n") + 1
        for end in [*range(0, last, 97), *range(last, len(whole))]:
            self.run_script(script=whole[:end])
            self.assertIsNone(self.installed(), f"cut at {end}")

    def test_the_result_of_the_installer_is_passed_on(self):
        self.release("latest/download", "0.2.0")
        self.assertEqual(self.run_script(INSTALLER_EXIT="3")[0], 3)

    def test_works_with_only_curl_or_only_wget(self):
        self.release("latest/download", "0.2.0")
        for tool in TOOLS:
            os.symlink(shutil.which(tool), os.path.join(self.bin, tool))
        code, _out, err = self.run_script(path=self.bin)
        self.assertEqual(code, 1)
        self.assertIn("curl or wget", err)
        for tool in ("curl", "wget"):
            if not shutil.which(tool):
                continue
            with self.subTest(tool):
                link = os.path.join(self.bin, tool)
                os.symlink(shutil.which(tool), link)
                code, _out, err = self.run_script(path=self.bin)
                self.assertEqual((code, err), (0, ""))
                self.assertEqual(self.installed(), ["install"])
                os.unlink(link)
                os.unlink(os.path.join(self.home, "args"))

    def test_refuses_root(self):
        with open(os.path.join(self.bin, "id"), "w") as fh:
            fh.write("#!/bin/bash\necho 0\n")
        os.chmod(os.path.join(self.bin, "id"), 0o755)
        code, _out, err = self.run_script(path=f"{self.bin}:/usr/bin:/bin")
        self.assertEqual(code, 1)
        self.assertIn("without sudo", err)


@unittest.skipUnless(shutil.which("glib-compile-schemas") and shutil.which("git"), "needs git and glib-compile-schemas")
class TwoWaysTests(unittest.TestCase):
    """A real release and the source folder, on one computer."""

    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.dist = os.path.join(tmp.name, "dist")
        subprocess.run(["python3", os.path.join(ROOT, "scripts", "build_release.py"), "--uncommitted", "--out", cls.dist], check=True, capture_output=True)
        # An older release: other code, and a file that is gone today.
        name = next(n for n in os.listdir(cls.dist) if n.endswith(".tar.gz"))
        with tarfile.open(os.path.join(cls.dist, name)) as tar:
            tar.extractall(tmp.name)
        top = os.path.join(tmp.name, "glanceagent-0.0.9")
        os.rename(os.path.join(tmp.name, name[:-len(".tar.gz")]), top)
        extension = os.path.join(top, "extension", UUID)
        with open(os.path.join(extension, "lib", "gone.js"), "w") as fh:
            fh.write("export default 1;\n")
        with open(os.path.join(extension, "metadata.json")) as fh:
            meta = json.load(fh)
        with open(os.path.join(extension, "metadata.json"), "w") as fh:
            json.dump({**meta, "version-name": "0.0.9"}, fh)
        with open(os.path.join(top, "adapters", "claude-code", "glanceagent_hook.py"), "a") as fh:
            fh.write("# older\n")
        cls.old = os.path.join(tmp.name, "old")
        os.mkdir(cls.old)
        archive_path = os.path.join(cls.old, "glanceagent-0.0.9.tar.gz")
        with tarfile.open(archive_path, "w:gz") as tar:
            tar.add(top, "glanceagent-0.0.9")
        with open(archive_path, "rb") as fh, open(os.path.join(cls.old, "SHA256SUMS"), "w") as sums:
            sums.write(f"{hashlib.sha256(fh.read()).hexdigest()}  glanceagent-0.0.9.tar.gz\n")

    def setUp(self):
        self.pc = FakeComputer()
        self.addCleanup(self.pc.cleanup)
        self.server = Server(self)
        self.settings = self.pc.in_home(".claude/settings.json")
        own = {"type": "command", "command": "notify-send done"}
        self.own = {"model": "opus", "hooks": {"Stop": [{"hooks": [own]}], "PreToolUse": [{"matcher": "Bash", "hooks": [own]}]}}
        self.pc.write_json(self.settings, self.own)
        os.makedirs(self.pc.in_home(".config/opencode/plugins"))
        with open(self.pc.in_home(".config/opencode/plugins/mine.js"), "w") as fh:
            fh.write("export default {};\n")
        self.pc.setting("enabled-extensions", "['other@x.org']")
        self.before = self.pc.files()

    def one_line(self, folder=None, *args):
        self.server.pages.clear()
        for name in os.listdir(folder or self.dist):
            with open(os.path.join(folder or self.dist, name), "rb") as fh:
                self.server.pages[f"{REPO}/latest/download/{name}"] = fh.read()
        with open(SCRIPT, "rb") as fh:
            r = subprocess.run(["bash", "-s", "--", *args], input=fh.read(), capture_output=True, timeout=60,
                               env={**self.pc.env, "GLANCEAGENT_TEST_SERVER": self.server.address, "TMPDIR": self.pc.path("run")})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual([n for n in os.listdir(self.pc.path("run")) if n.startswith("tmp.")], [])

    def source(self):
        r = self.pc.run("install")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def assert_whole(self, version=None):
        """One extension, one plugin, each hook entry once, the user's own things as they were."""
        self.assertEqual(os.listdir(os.path.dirname(self.pc.extension)), [UUID])
        self.assertEqual(self.pc.setting("enabled-extensions"), f"['other@x.org', '{UUID}']")
        with open(os.path.join(self.pc.extension, "metadata.json")) as fh:
            shown = json.load(fh).get("version-name")
        self.assertEqual(shown == "0.0.9", version == "0.0.9", shown)
        self.assertEqual(os.path.exists(os.path.join(self.pc.extension, "lib", "gone.js")), version == "0.0.9")
        with open(self.pc.hook) as fh:
            self.assertEqual("# older" in fh.read(), version == "0.0.9")
        with open(self.settings) as fh:
            data = json.load(fh)
        ours, rest = {}, {}
        for event, groups in data["hooks"].items():
            for group in groups:
                found = [h for h in group["hooks"] if "_hook.py" in h["command"]]
                ours[event] = ours.get(event, 0) + len(found)
                if not found:
                    rest.setdefault(event, []).append(group)
        self.assertEqual(ours, dict.fromkeys(ours, 1))
        self.assertEqual(len(ours), 11)
        self.assertEqual({**data, "hooks": rest}, self.own)
        self.assertEqual(sorted(os.listdir(self.pc.in_home(".config/opencode/plugins"))), ["glanceagent.js", "mine.js"])
        self.pc.extension_state(1, version=shown or "")
        r = self.pc.run("doctor", "--json")
        broken = [c for c in json.loads(r.stdout)["checks"] if c["status"] == "broken" and c["id"] != "reading"]  # no GNOME reads here
        self.assertEqual(broken, [])

    def assert_uninstalls(self):
        r = subprocess.run([self.pc.in_home(".local/bin/glanceagent"), "uninstall"], env=self.pc.env, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        left = {n: text for n, text in self.pc.files().items() if ".glanceagent-backup-" not in n}
        with open(self.settings) as fh:
            self.assertEqual(json.load(fh), self.own)
        self.assertEqual([n for n in changed(self.before, left) if n != ".claude/settings.json"], [])
        self.assertFalse(os.path.lexists(self.pc.in_home(".local/bin/glanceagent")))
        self.assertEqual(self.pc.setting("enabled-extensions"), "['other@x.org']")

    def test_one_line_twice(self):
        for _ in range(2):
            self.one_line()
            self.assert_whole()
        self.assert_uninstalls()

    def test_source_twice(self):
        for _ in range(2):
            self.source()
            self.assert_whole()
        self.assert_uninstalls()

    def test_one_line_updates_an_older_release(self):
        self.one_line(self.old)
        self.assert_whole("0.0.9")
        self.one_line()
        self.assert_whole()
        self.assert_uninstalls()

    def test_switching_between_the_two(self):
        self.source()
        self.one_line(self.old)
        self.assert_whole("0.0.9")
        self.source()
        self.assert_whole()
        self.one_line()
        self.assert_whole()
        self.assert_uninstalls()

    def test_one_line_moves_an_install_under_the_earlier_name(self):
        old_layout.create(self.pc.home, self.pc.path("run"), (self.settings,))
        self.pc.setting("enabled-extensions", f"['other@x.org', '{UUID}']")
        self.one_line()
        self.assert_whole()
        self.assert_uninstalls()

    def test_preview_changes_nothing(self):
        self.one_line(None, "--dry-run")
        self.assertEqual(changed(self.before, self.pc.files()), [])


if __name__ == "__main__":
    unittest.main()
