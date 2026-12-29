"""A pretend GNOME computer in a temporary folder, for installer and doctor tests.

Stand in gnome-shell, gsettings and gdbus commands come first on PATH, so the
tests run anywhere, GNOME or not, and never reach the real desktop.
"""
import json
import os
import shutil
import subprocess
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
UUID = "glanceagent@mehfooj.dev"

BASIC_TOOLS = ("bash sh env readlink dirname basename sed grep cat sort id cp rm rmdir mv ln mkdir install tr head "
               "timeout touch chmod python3").split()

GSETTINGS = r"""#!/bin/bash
[ "$1" = --schemadir ] && shift 2
file="$GSETTINGS_STATE/$3"
case "$1" in
  get) cat "$file" 2>/dev/null || echo "@as []" ;;
  set) printf '%s\n' "$4" > "$file" ;;
  *) exit 0 ;;
esac
"""


def changed(before, after):
    """Names that were added, removed or changed. Short, unlike a diff of their contents."""
    return sorted(n for n in before.keys() | after.keys() if before.get(n) != after.get(n))


class FakeComputer:
    def __init__(self, gnome="46.0"):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self._tmp.name)
        self.home = self.path("home")
        self.spool = self.path("run", "glanceagent", "spool")
        self.proc = self.path("proc")
        for d in (self.home, self.path("bin"), self.path("settings"), self.path("run"), self.proc):
            os.makedirs(d, exist_ok=True)
        self.command("gnome-shell", f'#!/bin/bash\necho "GNOME Shell {gnome}"\n')
        self.command("gsettings", GSETTINGS)
        self.command("dconf", "#!/bin/bash\nexit 0\n")
        self.command("glib-compile-schemas", '#!/bin/bash\ntouch "${!#}/gschemas.compiled"\n')
        self.extension_state(1)
        self.env = {
            "PATH": f"{self.path('bin')}:/usr/bin:/bin", "HOME": self.home, "LANG": "C.UTF-8",
            "XDG_RUNTIME_DIR": self.path("run"), "XDG_SESSION_TYPE": "wayland",
            "GSETTINGS_STATE": self.path("settings"), "AIMON_PROC_DIR": self.proc,
        }

    def path(self, *parts):
        return os.path.join(self.root, *parts)

    def in_home(self, *parts):
        return os.path.join(self.home, *parts)

    @property
    def extension(self):
        return self.in_home(".local/share/gnome-shell/extensions", UUID)

    @property
    def hook(self):
        return self.in_home(".local/share/glanceagent/glanceagent_hook.py")

    def command(self, name, text):
        with open(self.path("bin", name), "w") as fh:
            fh.write(text)
        os.chmod(self.path("bin", name), 0o755)

    def extension_state(self, state, error="", version=""):
        """What GNOME answers about the extension; None: it does not know it."""
        extra = f", 'version-name': <'{version}'>" if version else ""
        answer = "(@a{sv} {},)" if state is None else f"({{'uuid': <'{UUID}'>, 'state': <{float(state)}>, 'error': <'{error}'>{extra}}},)"
        self.command("gdbus", f"#!/bin/bash\ncat <<'ANSWER'\n{answer}\nANSWER\n")

    def setting(self, key, value=None):
        path = self.path("settings", key)
        if value is not None:
            with open(path, "w") as fh:
                fh.write(value + "\n")
        if not os.path.exists(path):
            return ""
        with open(path) as fh:
            return fh.read().strip()

    def process(self, pid, name, age=0):
        """A running process, started age seconds ago."""
        os.makedirs(os.path.join(self.proc, str(pid), "fdinfo"), exist_ok=True)
        with open(os.path.join(self.proc, str(pid), "comm"), "w") as fh:
            fh.write(name + "\n")
        boot = int(time.time()) - 100000
        with open(os.path.join(self.proc, "stat"), "w") as fh:
            fh.write(f"cpu 0\nbtime {boot}\n")
        ticks = int((time.time() - age - boot) * os.sysconf("SC_CLK_TCK"))
        with open(os.path.join(self.proc, str(pid), "stat"), "w") as fh:
            fh.write(f"{pid} ({name}) S " + "0 " * 18 + f"{ticks} 0 0\n")

    def environment(self, pid, **env):
        """What a running process has in its environment."""
        with open(os.path.join(self.proc, str(pid), "environ"), "wb") as fh:
            fh.write("\0".join(f"{k}={v}" for k, v in {"HOME": self.home, **env}.items()).encode())

    def without(self, *names):
        """PATH for a computer that has the basic tools but lacks these."""
        path = tempfile.mkdtemp(dir=self.root)
        for tool in BASIC_TOOLS:
            if tool not in names:
                os.symlink(os.path.join("/usr/bin", tool), os.path.join(path, tool))
        for tool in os.listdir(self.path("bin")):
            if tool not in names:
                os.symlink(self.path("bin", tool), os.path.join(path, tool))
        return path

    def shell_watches(self, folder, age=0):
        """A running gnome-shell; folder is what it watches, or None."""
        self.process(100, "gnome-shell", age)
        text = "pos:\t0\nflags:\t00\n"
        if folder:
            st = os.stat(folder)
            device = (os.major(st.st_dev) << 20) | os.minor(st.st_dev)
            text += f"inotify wd:1 ino:{st.st_ino:x} sdev:{device:x} mask:fce ignored_mask:0 \n"
        with open(os.path.join(self.proc, "100", "fdinfo", "7"), "w") as fh:
            fh.write(text)

    def report(self, provider="claude-code", text="{}\n", age=0, folder=None):
        folder = folder or self.spool
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, f"{provider}--s1.jsonl")
        with open(path, "w") as fh:
            fh.write(text)
        os.utime(path, (time.time() - age,) * 2)

    def write_json(self, path, data):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as fh:
            json.dump(data, fh)

    def files(self):
        out = {}
        for base, _dirs, names in os.walk(self.home):
            for name in names:
                path = os.path.join(base, name)
                with open(path, "rb") as fh:
                    out[os.path.relpath(path, self.home)] = fh.read()
        return out

    def run(self, *args, root=ROOT, **env):
        return subprocess.run([os.path.join(root, "glanceagent"), *args], env={**self.env, **env},
                              capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)

    def save(self):
        """Remember everything, to come back to it with restore()."""
        self._saved = self.root + ".saved"
        shutil.copytree(self.root, self._saved, symlinks=True)

    def restore(self):
        for name in os.listdir(self.root):
            path = self.path(name)
            shutil.rmtree(path)
        shutil.copytree(self._saved, self.root, symlinks=True, dirs_exist_ok=True)

    def cleanup(self):
        if getattr(self, "_saved", None):
            shutil.rmtree(self._saved)
        self._tmp.cleanup()
