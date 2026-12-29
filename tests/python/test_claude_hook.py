"""Unit tests for the Claude Code hook adapter (stdlib unittest)."""

import ast
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HOOK = os.path.join(ROOT, "adapters", "claude-code", "glanceagent_hook.py")
spec = importlib.util.spec_from_file_location("glanceagent_hook", HOOK)
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)


def p(name, **kw):
    return {"session_id": "s-1", "cwd": "/w/proj", "hook_event_name": name, **kw}


class MapEventTests(unittest.TestCase):
    def kind(self, payload):
        ev = hook.build_event(payload, now=100.0)
        return ev and ev["kind"]

    def test_lifecycle_mapping(self):
        self.assertEqual(self.kind(p("SessionStart", source="startup")), "session_start")
        self.assertEqual(self.kind(p("UserPromptSubmit", prompt="hi")), "prompt")
        self.assertEqual(self.kind(p("PreToolUse", tool_name="Bash", tool_input={"command": "ls"})), "tool_start")
        self.assertEqual(self.kind(p("PostToolUse", tool_name="Bash")), "tool_end")
        self.assertEqual(self.kind(p("PermissionRequest", tool_name="Bash", tool_input={"command": "rm x"})), "permission")
        self.assertEqual(self.kind(p("Stop")), "turn_complete")
        self.assertEqual(self.kind(p("StopFailure", error="rate_limit")), "turn_error")
        self.assertEqual(self.kind(p("SessionEnd", reason="prompt_input_exit")), "session_end")

    def test_notifications(self):
        self.assertEqual(self.kind(p("Notification", notification_type="permission_prompt", message="Claude needs permission")), "permission")
        self.assertEqual(self.kind(p("Notification", notification_type="idle_prompt")), "idle_hint")
        self.assertEqual(self.kind(p("Notification", notification_type="auth_success")), None)

    def test_subagent_stop_does_not_complete_parent(self):
        self.assertIsNone(hook.build_event(p("Stop", agent_id="a1")))
        self.assertIsNone(hook.build_event(p("SubagentStop")))
        ended = hook.build_event(p("SubagentStop", agent_id="a1"))
        self.assertEqual((ended["kind"], ended["agent"]), ("permission_resolved", "a1"))

    def test_interrupting_a_tool_of_a_subagent_says_nothing_about_the_main_agent(self):
        failed = hook.build_event(p("PostToolUseFailure", tool_name="Bash", error="x", is_interrupt=True, agent_id="a1"))
        self.assertEqual((failed["kind"], failed["agent"]), ("permission_resolved", "a1"))

    def test_a_finished_turn_names_the_subagents_that_still_run(self):
        def running(**kw):
            return hook.build_event(p("Stop", **kw)).get("running")
        task = {"id": "a1", "type": "subagent", "status": "running"}
        self.assertEqual(running(background_tasks=[task, {"id": "b2", "type": "shell"}]), ["a1"])
        self.assertEqual(running(background_tasks=[{"id": "w1", "type": "workflow"}]), ["w1"], "its agents may have other ids")
        self.assertEqual(running(background_tasks=[]), [])
        self.assertEqual(hook.build_event(p("StopFailure", error="overloaded", background_tasks=[task]))["running"], ["a1"])
        for unknown in ({}, {"background_tasks": None}, {"background_tasks": ["x"]}):
            self.assertIsNone(running(**unknown))

    def test_interrupt_and_tool_failure(self):
        self.assertEqual(self.kind(p("PostToolUseFailure", tool_name="Bash", error="x", is_interrupt=True)), "turn_interrupted")
        self.assertEqual(self.kind(p("Interrupt", source="user", reason="stop")), "turn_interrupted")
        self.assertEqual(self.kind(p("PostToolUseFailure", tool_name="Bash", error="exit 1")), "tool_error")

    def test_unknown_and_invalid(self):
        self.assertIsNone(hook.build_event(p("InstructionsLoaded")))
        self.assertIsNone(hook.build_event({"hook_event_name": "Stop"}))

    def test_secrets_redacted_and_text_bounded(self):
        ev = hook.build_event(p("PreToolUse", tool_name="Bash", tool_input={"command": "curl -H 'Authorization: Bearer abc123' https://x"}))
        self.assertNotIn("abc123", ev["detail"])
        ev = hook.build_event(p("UserPromptSubmit", prompt="export API_KEY=supersecretvalue now\nline2"))
        self.assertNotIn("supersecretvalue", ev["detail"])
        self.assertNotIn("line2", ev["detail"])
        ev = hook.build_event(p("PreToolUse", tool_name="Bash", tool_input={"command": "x" * 500}))
        self.assertLessEqual(len(ev["detail"]), 120)

    def test_file_tools_show_basename_only(self):
        ev = hook.build_event(p("PreToolUse", tool_name="Edit", tool_input={"file_path": "/home/u/secret/dir/app.py", "old_string": "a"}))
        self.assertEqual(ev["detail"], "Editing app.py")


class QuestionAndHomeTests(unittest.TestCase):
    def test_ask_user_question_is_input_needed(self):
        ev = hook.build_event(p("PreToolUse", tool_name="AskUserQuestion", tool_input={"questions": [{"question": "Which DB?"}]}))
        self.assertEqual(ev["kind"], "input_needed")
        self.assertEqual(ev["detail"], "Which DB?")

    def test_home_is_shortened(self):
        home = os.path.expanduser("~")
        ev = hook.build_event(p("PreToolUse", tool_name="Bash", tool_input={"command": f"ls {home}/Dev"}))
        self.assertEqual(ev["detail"], "Running ls ~/Dev")


def _race_writer(args):
    path, n = args
    hook.append_line(path, json.dumps({"n": n, "pad": "x" * 250}) + "\n")


class ConcurrencyTests(unittest.TestCase):
    def test_no_lines_lost_when_compaction_races_with_writers(self):
        """16 writers across a compaction must lose nothing."""
        import multiprocessing as mp
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "f.jsonl")
            with open(path, "w") as fh:
                while fh.tell() < hook.MAX_SPOOL_BYTES - 3000:
                    fh.write(json.dumps({"n": -1, "pad": "x" * 250}) + "\n")
            with mp.get_context("fork").Pool(16) as pool:
                pool.map(_race_writer, [(path, n) for n in range(100)])
            seen = set()
            for line in open(path):
                seen.add(json.loads(line)["n"])
            self.assertEqual([n for n in range(100) if n not in seen], [])


class EndToEndProcessTests(unittest.TestCase):
    def run_hook(self, payload, spool):
        env = dict(os.environ, AIMON_SPOOL_DIR=spool)
        r = subprocess.run([sys.executable, HOOK], input=json.dumps(payload), capture_output=True, text=True, env=env, timeout=10)
        return r

    def test_writes_spool_silently_and_exits_zero(self):
        with tempfile.TemporaryDirectory() as d:
            spool = os.path.join(d, "spool")
            r = self.run_hook(p("SessionStart", source="startup"), spool)
            self.assertEqual(r.returncode, 0)
            self.assertEqual(r.stdout, "")
            files = sorted(os.listdir(spool))
            self.assertEqual(files, ["claude-code--s-1.jsonl", "claude-code--s-1.jsonl.lock"])
            self.assertEqual(oct(os.stat(os.path.join(spool, files[1])).st_mode & 0o777), "0o600")
            self.assertEqual(oct(os.stat(spool).st_mode & 0o777), "0o700")
            self.assertEqual(oct(os.stat(os.path.join(spool, files[0])).st_mode & 0o777), "0o600")
            line = json.loads(open(os.path.join(spool, files[0])).read().strip())
            self.assertEqual(line["kind"], "session_start")
            self.assertEqual(line["v"], 1)
            self.assertEqual(line["adapter"], "source")
            self.run_hook(p("UserPromptSubmit", prompt="x"), spool)
            with open(os.path.join(spool, files[0])) as fh:
                self.assertNotIn("adapter", json.loads(fh.readlines()[-1]))  # once per session is enough

    def test_a_stuck_lock_cannot_hold_up_the_agent(self):
        with tempfile.TemporaryDirectory() as d:
            lock = os.path.join(d, "claude-code--s-1.jsonl.lock")
            holder = subprocess.Popen([sys.executable, "-c",
                "import fcntl,sys,time; f=open(sys.argv[1],'w'); fcntl.flock(f,fcntl.LOCK_EX); print('held',flush=True); time.sleep(60)", lock],
                stdout=subprocess.PIPE, text=True)
            try:
                self.assertEqual(holder.stdout.readline().strip(), "held")
                started = time.monotonic()
                r = self.run_hook(p("Stop"), d)
                self.assertLess(time.monotonic() - started, 3)
                self.assertEqual((r.returncode, r.stdout), (0, ""))
                with open(lock[:-5]) as fh:
                    self.assertEqual(json.loads(fh.read())["kind"], "turn_complete")
            finally:
                holder.kill()
                holder.communicate()

    def test_garbage_input_never_fails(self):
        with tempfile.TemporaryDirectory() as d:
            env = dict(os.environ, AIMON_SPOOL_DIR=d)
            r = subprocess.run([sys.executable, HOOK], input="{not json", capture_output=True, text=True, env=env, timeout=10)
            self.assertEqual(r.returncode, 0)
            self.assertEqual(r.stdout, "")

    def test_compaction_keeps_file_bounded(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "f.jsonl")
            for i in range(4000):
                hook.append_line(path, json.dumps({"i": i, "pad": "x" * 80}) + "\n")
            size = os.path.getsize(path)
            self.assertLess(size, hook.MAX_SPOOL_BYTES + 200)
            lines = open(path).read().splitlines()
            self.assertEqual(json.loads(lines[0])["i"], 0)
            self.assertEqual(json.loads(lines[-1])["i"], 3999)


if __name__ == "__main__":
    unittest.main()


class RedactionVectorTests(unittest.TestCase):
    """Shared vectors with the OpenCode adapter (tests/redaction_vectors.json)."""

    def test_shared_vectors(self):
        vectors = json.load(open(os.path.join(ROOT, "tests", "redaction_vectors.json")))
        for text, secret in vectors["leaks"]:
            self.assertNotIn(secret, hook.redact(text), text)
        self.assertEqual(hook.redact("mkdir -p build/out"), "mkdir -p build/out")


class CardLogTests(unittest.TestCase):
    """The activity log names what happened, not the plumbing around it."""

    def detail(self, name, **kw):
        return hook.build_event(p(name, **kw), now=100.0).get("detail")

    def test_shared_command_vectors(self):
        vectors = json.load(open(os.path.join(ROOT, "tests", "command_vectors.json")))
        for command, shown in vectors["shown"]:
            self.assertEqual(hook.command_line(command), shown, command)

    def test_commands_in_one_folder_read_differently(self):
        seen = {self.detail("PreToolUse", tool_name="Bash", tool_input={"command": f"cd /home/u/Dev/{'long-name/' * 12} && {c}"})
                for c in ("npm test", "git status", "ls")}
        self.assertEqual(seen, {"Running npm test", "Running git status", "Running ls"})

    def tool(self, name, **tool_input):
        return self.detail("PreToolUse", tool_name=name, tool_input=tool_input)

    def test_a_command_reads_as_the_sentence_claude_code_shows(self):
        self.assertEqual(self.tool("Bash", command="cd /w && x 2>&1 | cut -c1-140; y", description="Delete the stuck session"), "Delete the stuck session")
        self.assertEqual(self.tool("Bash", command="make all | tail", description=""), "Running make all …")
        self.assertEqual(self.tool("Bash"), "Running a command")
        self.assertNotIn("abc123", self.tool("Bash", command="x", description="Call with token=abc123"))

    def test_an_approval_shows_the_sentence_and_the_command_as_written(self):
        ask = lambda **ti: self.detail("PermissionRequest", tool_name="Bash", tool_input=ti)
        self.assertEqual(ask(command="cd / && rm -rf build"), "Approve: Running cd / && rm -rf build")
        self.assertEqual(ask(command="cd / && rm -rf build", description="Remove the build"), "Approve: Remove the build · cd / && rm -rf build")
        self.assertLessEqual(len(ask(command="c" * 300, description="d" * 300)), 160)

    def test_other_tools_read_as_plain_words(self):
        for name, ti, want in [
            ("ToolSearch", {"query": "select:X"}, "Looking up tools"),
            ("WebSearch", {"query": "gnome 51"}, "Searching the web for gnome 51"),
            ("WebFetch", {"url": "https://user:pw@gjs.guide:443/a?b=c"}, "Reading gjs.guide"),
            ("WebFetch", {}, "Reading a web page"),
            ("Grep", {}, "Searching"),
            ("Grep", {"pattern": "wait for "}, "Searching for wait for"),
            ("Skill", {"skill": "code-review"}, "Using the skill code-review"),
            ("SendMessage", {"summary": "Check the tests", "message": "long"}, "Message to an agent: Check the tests"),
            ("mcp__claude-in-chrome__browser_batch", {}, "claude in chrome: browser batch"),
        ]:
            self.assertEqual(self.tool(name, **ti), want)

    def test_messages_the_user_did_not_type_are_named(self):
        self.assertEqual(self.detail("UserPromptSubmit", prompt='<agent-message from="a1">\nreport\n</agent-message>\nThat is an agent.'),
                         "Message from another agent")
        self.assertEqual(self.detail("UserPromptSubmit", prompt="<task-notification>\n<task-id>x</task-id></task-notification>"),
                         "Background task update")

    def test_context_blocks_do_not_hide_the_typed_prompt(self):
        block = "<browser_instruction># Tools\nlong text</browser_instruction>"
        self.assertEqual(self.detail("UserPromptSubmit", prompt=block + "fix the login page"), "fix the login page")
        self.assertEqual(self.detail("UserPromptSubmit", prompt="\n<system-reminder>a</system-reminder>\n" + block + " hi"), "hi")
        self.assertIsNone(self.detail("UserPromptSubmit", prompt=block))

    def test_typed_markup_is_left_alone(self):
        self.assertEqual(self.detail("UserPromptSubmit", prompt="<div>why is this centred</div>"), "<div>why is this centred</div>")


class SessionTitleTests(unittest.TestCase):
    """The tab title lets the extension stay quiet while the user watches the tab."""

    def transcript(self, lines):
        fd, path = tempfile.mkstemp(suffix=".jsonl")
        with os.fdopen(fd, "w") as fh:
            fh.write("".join(lines))
        self.addCleanup(os.unlink, path)
        return path

    def test_latest_ai_title_wins(self):
        path = self.transcript([
            json.dumps({"type": "ai-title", "aiTitle": "Old name"}) + "\n",
            json.dumps({"type": "user", "message": "hi"}) + "\n",
            json.dumps({"type": "ai-title", "aiTitle": "Add dark mode"}) + "\n",
            json.dumps({"type": "assistant", "message": "ok"}) + "\n",
        ])
        self.assertEqual(hook.session_title(path), "Add dark mode")

    def test_only_the_tail_is_read(self):
        # A title older than the tail window is not found, so a huge
        # transcript never costs more than one small read.
        filler = json.dumps({"type": "assistant", "message": "x" * 1000}) + "\n"
        path = self.transcript([json.dumps({"type": "ai-title", "aiTitle": "Too old"}) + "\n"]
                               + [filler] * 80)
        self.assertEqual(hook.session_title(path), "")

    def test_missing_or_bad_transcript_is_empty(self):
        self.assertEqual(hook.session_title(None), "")
        self.assertEqual(hook.session_title("/nonexistent/x.jsonl"), "")
        path = self.transcript(['{"type":"ai-title","aiTitle":\n', "not json\n"])
        self.assertEqual(hook.session_title(path), "")

    def test_title_sent_on_attention_events_only(self):
        path = self.transcript([json.dumps({"type": "ai-title", "aiTitle": "My task"}) + "\n"])
        stop = hook.build_event(p("Stop", transcript_path=path), now=1.0)
        self.assertEqual(stop["title"], "My task")
        perm = hook.build_event(p("PermissionRequest", tool_name="Bash", tool_input={"command": "ls"},
                                  transcript_path=path), now=1.0)
        self.assertEqual(perm["title"], "My task")
        # Tool events fire constantly and need no title.
        tool = hook.build_event(p("PreToolUse", tool_name="Bash", tool_input={"command": "ls"},
                                  transcript_path=path), now=1.0)
        self.assertNotIn("title", tool)
        # Subagents share the session; their transcript is not the tab's.
        sub = hook.build_event(p("PermissionRequest", tool_name="Bash", tool_input={},
                                 agent_id="a1", transcript_path=path), now=1.0)
        self.assertNotIn("title", sub)


class AgentProcessTests(unittest.TestCase):
    """Which process stands for the session, on computers set up differently."""

    def agent(self, *names):
        """names: the hook's parent first, then its parents. Returns the one chosen."""
        with tempfile.TemporaryDirectory() as proc:
            for i, name in enumerate(names):
                pid, parent = 100 + i, 101 + i if i + 1 < len(names) else 1
                os.mkdir(os.path.join(proc, str(pid)))
                with open(os.path.join(proc, str(pid), "stat"), "w") as fh:
                    fh.write(f"{pid} ({name}) S {parent} 0 0\n")
            with mock.patch.object(hook, "PROC", proc), mock.patch("os.getppid", return_value=100):
                pid = hook.find_agent_pid()
        return pid and names[pid - 100]

    def test_started_directly_or_through_a_shell(self):
        self.assertEqual(self.agent("claude", "bash", "gnome-terminal-"), "claude")
        self.assertEqual(self.agent("sh", "claude", "zsh", "kitty"), "claude")
        self.assertEqual(self.agent("fish", "claude", "fish", "kitty"), "claude")

    def test_under_node_or_named_after_its_version(self):
        for name in ("node", "MainThread", "node-MainThread", "bun", "2.1.358"):
            self.assertEqual(self.agent("sh", name, "bash", "ptyxis-agent"), name)

    def test_npx_and_wrapper_scripts_are_not_the_agent(self):
        self.assertEqual(self.agent("sh", "claude", "sh", "npm exec claude", "bash"), "claude")
        self.assertEqual(self.agent("sh", "node", "claude-work", "bash", "kitty"), "node")
        self.assertEqual(self.agent("sh", "node", "claude", "bash", "kitty"), "node")

    def test_in_tmux_the_agent_and_not_the_tmux_server(self):
        self.assertEqual(self.agent("sh", "claude", "zsh", "tmux: server", "systemd"), "claude")

    def test_an_unknown_name_is_better_than_none(self):
        self.assertEqual(self.agent("sh", "my agent (x)", "bash", "kitty"), "my agent (x)")
        self.assertIsNone(self.agent("sh", "bash"))

    def test_a_program_that_starts_a_renamed_agent_is_not_the_agent(self):
        self.assertEqual(self.agent("sh", ".claude-wrapped", "bash", "node"), ".claude-wrapped")
        self.assertEqual(self.agent("sh", "cc", "bash", "bun"), "cc")

    def pids_count(self, namespace, *names, own=None):
        with tempfile.TemporaryDirectory() as proc:
            os.symlink(str(own or os.getpid()), os.path.join(proc, "self"))
            for i, name in enumerate(names):
                os.mkdir(os.path.join(proc, str(i + 1)))
                with open(os.path.join(proc, str(i + 1), "comm"), "w") as fh:
                    fh.write(name + "\n")
            with mock.patch.object(hook, "PROC", proc), mock.patch("os.stat", return_value=mock.Mock(st_ino=namespace)):
                return hook.desktop_sees_our_pids()

    def test_process_numbers_of_a_container_are_not_reported(self):
        self.assertTrue(self.pids_count(0xEFFFFFFC, "systemd", "claude"))
        self.assertFalse(self.pids_count(4026532922, "bash", "claude"))
        self.assertTrue(self.pids_count(4026532922, "bash", "gnome-shell", "claude"))
        # Own numbers, but the computer's /proc: its gnome-shell proves nothing.
        self.assertFalse(self.pids_count(4026532922, "bash", "gnome-shell", "claude", own=1))

    def test_in_a_real_container(self):
        box = ["unshare", "--user", "--map-root-user", "--pid", "--fork", "--mount-proc"]
        try:
            allowed = subprocess.run([*box, "true"], capture_output=True).returncode == 0
        except OSError:
            allowed = False
        if not allowed:
            self.skipTest("this computer does not allow it")
        for prefix, reported in (([], True), (box, False)):
            with tempfile.TemporaryDirectory() as tmp:
                agent = os.path.join(tmp, "claude")
                shutil.copy(shutil.which("bash"), agent)
                subprocess.run([*prefix, agent, "-c", '"$0" "$1"; true', sys.executable, HOOK], input=json.dumps(p("UserPromptSubmit", prompt="hi")),
                               text=True, env={**os.environ, "AIMON_SPOOL_DIR": tmp}, timeout=10, check=True)
                with open(os.path.join(tmp, "claude-code--s-1.jsonl")) as fh:
                    self.assertEqual("pid" in json.loads(fh.readline()), reported)


class PythonTests(unittest.TestCase):
    def test_the_oldest_supported_python_can_read_the_hook(self):
        with open(HOOK, encoding="utf-8") as fh:
            ast.parse(fh.read(), feature_version=(3, 9))

    def test_without_python_the_prompt_is_not_blocked(self):
        # Claude Code reads exit status 2 as "block this prompt".
        sys.path.insert(0, os.path.join(ROOT, "scripts"))
        try:
            from claude_hooks import command_for
        finally:
            sys.path.pop(0)
        with tempfile.TemporaryDirectory() as empty:
            r = subprocess.run(["/bin/sh", "-c", command_for(HOOK)], env={"PATH": empty}, input="{}",
                               capture_output=True, text=True, timeout=10)
        self.assertEqual((r.returncode, r.stdout), (127, ""))
