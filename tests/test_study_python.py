import json
import subprocess
import sys
from pathlib import Path

import pytest


PROGRAM = Path("web/src-tauri/src/study_python.py").read_text(encoding="utf-8")


def trace(source, *inputs):
    result = subprocess.run(
        [sys.executable, "-I", "-S", "-B", "-X", "utf8", "-c", PROGRAM],
        input=json.dumps({"source": source, "inputs": inputs}).encode(),
        capture_output=True, timeout=3, check=True,
    )
    assert len(result.stdout) <= 2 * 1024 * 1024
    return json.loads(result.stdout)


def test_selected_interpreter_traces_input_loops_and_moving_array_entries():
    frames = trace(
        "a = [input[1], int(input())]\na[0], a[1] = a[1], a[0]\n"
        "s = 0\nfor i in range(len(a)):\n    if a[i] > 0:\n        s += a[i]\nprint(s)",
        3, 5,
    )["frames"]
    assert frames[0]["array_slots"]["a"] == ["5", "3"]
    assert frames[1]["array_slots"]["a"] == ["3", "5"]
    assert frames[-1]["stdout"] == "8\n"
    assert frames[-1]["line"] == 7
    assert [f["step"] for f in frames] == list(range(1, len(frames) + 1))


@pytest.mark.parametrize(("source", "code", "line"), [
    ("a = 1\nimport os", "unsupported", 2),
    ("print(open('test'))", "unsupported", 1),
    ("a = [2]\nprint(a[1])", "index", 2),
    ("v = int(input())", "input", 1),
    ("print(1 // 0)", "arithmetic", 1),
    ("while 1:\n    a = 1", "limit", 1),
    ("# comment", "syntax", 1),
])
def test_selected_interpreter_only_runs_bounded_teaching_operations(source, code, line):
    assert trace(source) == {"error": code, "line": line}
