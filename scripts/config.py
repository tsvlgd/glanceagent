#!/usr/bin/env python3
"""See and change the settings of GlanceAgent. A change shows at once.

  glanceagent config                       every setting: its value, what it can be, what it does
  glanceagent config get <name>            the value of one setting
  glanceagent config set <name> <value>    change one setting
  glanceagent config reset [<name>]        back to the default, one setting or all of them
  glanceagent settings                     open the settings window

Names, limits and descriptions come from the installed extension, so this list
always fits it and says the same as the settings window. A wrong name or value changes nothing and exits with status 2.
Stdlib only. AIMON_SCHEMA_DIR replaces the folder of the installed settings in tests.
"""
import ast
import json
import os
import subprocess
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import session  # noqa: E402

UUID = "glanceagent@mehfooj.dev"
SCHEMA = "org.gnome.shell.extensions.glanceagent"
COMMAND = os.path.basename(os.environ.get("GLANCEAGENT_CMD", "glanceagent"))
# Short names for what people change most, in the order they are listed.
SHORT = {
    "size": "logo-size", "top-bar": "panel-indicators", "desktop-icons": "desktop-tiles", "float": "desktop-play",
    "show-on": "show-on", "edge": "edge", "hide-idle": "hide-idle", "fullscreen": "approvals-get-through",
    "notify-done": "notify-completed", "notify-error": "notify-error",
}
RENAMED = {"icon-size": "logo-size"}  # still in the schema, only to carry its value over
LIMIT = "size-limit"  # the extension writes here what fits the top bar
SMALLEST = 16
# Saved when an icon is dropped. They can be read and reset, but are not for the list.
PLACES = ("tile-positions", "panel-placement")
ON, OFF = ("on", "true", "yes"), ("off", "false", "no")


class Wrong(Exception):
    """What was typed cannot be used."""


class Failed(Exception):
    """The computer cannot do it."""


class Setting:
    def __init__(self, element):
        self.key = element.get("name")
        self.type = element.get("type")
        self.title, self.about = (" ".join(element.findtext(tag, "").split()) for tag in ("summary", "description"))
        limits = element.find("range")
        self.limits = (int(limits.get("min")), int(limits.get("max"))) if limits is not None else None
        self.choices = [c.get("value") for c in element.iterfind("choices/choice")]
        self.is_json = self.type == "s" and element.findtext("default").strip() == "'{}'"

    @property
    def name(self):
        return next((short for short, key in SHORT.items() if key == self.key), self.key)

    @property
    def allowed(self):
        if self.type == "b":
            return "on or off"
        if self.limits:
            return "{} to {}".format(*self.limits)
        if self.choices:
            return " or ".join(self.choices)
        return "a JSON object" if self.is_json else "text"

    def parse(self, text):
        """What was typed, the way gsettings reads it."""
        wrong = Wrong(f"{self.name} cannot be {text!r}. It can be: {self.allowed}.")
        if self.type == "b":
            if text.lower() not in ON + OFF:
                raise wrong
            return "true" if text.lower() in ON else "false"
        if self.type == "i":
            try:
                number = int(text)
            except ValueError:
                raise wrong from None
            if self.limits and not self.limits[0] <= number <= self.limits[1]:
                raise wrong
            return str(number)
        if self.choices and text not in self.choices:
            raise wrong
        if self.is_json:
            try:
                if not isinstance(json.loads(text), dict):
                    raise wrong
            except ValueError:
                raise wrong from None
        if not text.isprintable():
            raise wrong
        return "'" + text.replace("\\", "\\\\").replace("'", "\\'") + "'"

    def show(self, value):
        """A value from gsettings, the way a person types it."""
        if self.type == "b":
            return "on" if value == "true" else "off"
        return ast.literal_eval(value) if self.type == "s" else value


def schema_dir():
    folder = os.environ.get("AIMON_SCHEMA_DIR") or os.path.join(session.extensions_dir(), UUID, "schemas")
    if not os.path.exists(os.path.join(folder, "gschemas.compiled")):
        raise Failed(f"GlanceAgent is not installed. Run: {COMMAND} install")
    return folder


def load(folder):
    """{key: Setting} of the installed extension, the ones with a short name first."""
    try:
        root = ET.parse(os.path.join(folder, f"{SCHEMA}.gschema.xml")).getroot()
    except (OSError, ET.ParseError) as e:
        raise Failed(f"Cannot read the settings of the extension: {e}. Run: {COMMAND} install") from None
    found = {s.key: s for s in map(Setting, root.iter("key")) if s.key not in RENAMED and s.key != LIMIT}
    first = [key for key in SHORT.values() if key in found]
    return {key: found[key] for key in [*first, *(k for k in found if k not in first)]}


def gsettings(folder, *args):
    try:
        r = subprocess.run(["gsettings", "--schemadir", folder, *args], capture_output=True, text=True, timeout=20)
    except FileNotFoundError:
        raise Failed("gsettings is missing. It is part of GLib (Debian and Ubuntu: libglib2.0-bin, others: glib2).") from None
    except subprocess.TimeoutExpired:
        raise Failed("gsettings does not answer.") from None
    if r.returncode:
        raise Failed(r.stderr.strip() or "gsettings failed.")
    return r.stdout.strip()


def size_note(asked, limit):
    """The same words as sizeNote() in lib/core/barsize.js."""
    if limit and asked > limit:
        return f"{asked} asked, {limit} used: that is the largest that fits your top bar."
    if 0 < asked < SMALLEST:
        return f"{asked} asked, {SMALLEST} used: that is the smallest."
    return ""


def note(folder, setting, value):
    return size_note(int(value), int(gsettings(folder, "get", SCHEMA, LIMIT))) if setting.key == "logo-size" else ""


def find(settings, name):
    setting = settings.get(SHORT.get(name, name))
    if setting:
        return setting
    new = settings.get(RENAMED.get(name))
    if new:
        raise Wrong(f"{name} is now called {new.name}.")
    raise Wrong(f"There is no setting called {name!r}. See them all: {COMMAND} config")


def listed(settings):
    return [s for s in settings.values() if s.key not in PLACES]


def show_all(folder, settings):
    print(f"Change one: {COMMAND} config set <name> <value>. It shows at once.\n")
    for s in listed(settings):
        also = f", also called {s.key}" if s.name != s.key else ""
        value, allowed = s.show(gsettings(folder, "get", SCHEMA, s.key)), s.allowed
        if s.key == "logo-size":
            limit = int(gsettings(folder, "get", SCHEMA, LIMIT))
            allowed = f"0 to {limit} on this computer" if limit else allowed
        print(f"{s.name} = {value}   ({allowed}{also})")
        print(f"    {s.title}. {s.about}")
        if note(folder, s, value):
            print(f"    {note(folder, s, value)}")
    print("\nIcons you moved go back with: "
          f"{COMMAND} config reset {PLACES[0]} (desktop), {COMMAND} config reset {PLACES[1]} (top bar)")


def config(args):
    if args and args[0] in ("-h", "--help", "help"):
        print(__doc__.split("\n\n")[1])
        return
    usage = Wrong(f"Use: {COMMAND} config, or config get <name>, set <name> <value>, reset [<name>]")
    action, rest = (args[0], args[1:]) if args else ("list", [])
    if len(rest) not in {"list": (0,), "get": (1,), "set": (2,), "reset": (0, 1)}.get(action, ()):
        raise usage
    folder = schema_dir()
    settings = load(folder)
    if action == "list":
        show_all(folder, settings)
        return
    if not rest:
        gsettings(folder, "reset-recursively", SCHEMA)
        print("All settings are back to their defaults.")
        return
    setting = find(settings, rest[0])
    if action == "get":
        print(setting.show(gsettings(folder, "get", SCHEMA, setting.key)))
        return
    if action == "set":
        value = setting.parse(rest[1])
        gsettings(folder, "set", SCHEMA, setting.key, value)
    else:
        gsettings(folder, "reset", SCHEMA, setting.key)
    now = setting.show(gsettings(folder, "get", SCHEMA, setting.key))
    # gsettings reports success even when it could not save.
    if action == "set" and now != setting.show(value):
        raise Failed(f"{setting.name} could not be saved. Run this in a terminal on your GNOME desktop.")
    print(f"{setting.name} = {now}")
    if note(folder, setting, now):
        print(note(folder, setting, now))


def open_window(args):
    if args:
        raise Wrong(f"Use: {COMMAND} settings")
    try:
        r = subprocess.run(["gnome-extensions", "prefs", UUID])
    except FileNotFoundError:
        raise Failed("gnome-extensions is missing. Open the settings in Extension Manager instead.") from None
    if r.returncode:
        raise Failed("The settings window did not open. Is GlanceAgent installed and are you logged in to GNOME?")


def main(argv):
    try:
        (open_window if argv[1:2] == ["settings"] else config)(argv[2:])
    except Wrong as e:
        print(e, file=sys.stderr)
        return 2
    except Failed as e:
        print(e, file=sys.stderr)
        return 1
    except BrokenPipeError:  # the list was piped into something like head
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
