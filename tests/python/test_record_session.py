"""The recorder must leave nothing private in the texts it keeps."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "scripts"))

import record_session  # noqa: E402


class ScrubberTests(unittest.TestCase):
    def test_texts_that_are_kept_lose_paths_addresses_and_ids(self):
        scrubber = record_session.Scrubber("claude-code", "/tmp/rec/demo")
        for text, left in {
            "cat /home/ann/notes.txt": "cat /PRIVATE",
            "cat '/etc/hosts' ~/x": "cat '/PRIVATE' /PRIVATE",
            "ls --dir=/srv/ann": "ls --dir=/PRIVATE",
            "mail ann@example.org now": "mail PRIVATE now",
            "cat /tmp/rec/demo/trip.md /tmp/rec/log": "cat /work/demo/trip.md /PRIVATE",
            "see toolu_01CZRDce63vYScd7vrcLwfLZ": "see PRIVATE",
            "echo one > one.txt": "echo one > one.txt",
        }.items():
            self.assertEqual(scrubber.clean({"command": text}), {"command": left})


class ClaudeTests(unittest.TestCase):
    def test_interrupting_a_subagent_settles_only_its_approval(self):
        truth = record_session.Claude()
        for event in ({"hook_event_name": "UserPromptSubmit"},
                      {"hook_event_name": "PermissionRequest", "agent_id": "a", "tool_name": "Bash", "tool_input": {"command": "ls"}},
                      {"hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "pwd"}},
                      {"hook_event_name": "Interrupt", "agent_id": "a"}):
            truth.see({"session_id": "s", **event})
        self.assertEqual((truth.state, truth.waits), ("working", {"": "pwd"}))


if __name__ == "__main__":
    unittest.main()
