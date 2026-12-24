#!/usr/bin/env python3
"""Stand in for the hook under its earlier name, aimon_hook.py.

GlanceAgent is in ~/.local/share/glanceagent now. This file passes events on
for Claude Code sessions and settings folders that still name the earlier
place. For some of them a missing file would block every prompt, so it stays
until "glanceagent uninstall". It never prints and always succeeds.
"""
import os
import sys

try:
    import runpy
    data = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    runpy.run_path(os.path.join(data, "glanceagent", "glanceagent_hook.py"), run_name="__main__")
except BaseException:  # also the hook's own exit
    pass
sys.exit(0)
