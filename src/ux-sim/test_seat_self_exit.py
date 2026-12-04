"""Expose the seat self-exit simulation to the cell's pytest selector."""

import subprocess
from pathlib import Path


def test_seat_self_exit():
    root = Path(__file__).resolve().parents[2]
    result = subprocess.run(
        ["bun", "test", "src/ux-sim/seat-self-exit.sim.test.ts"],
        cwd=root,
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    output = result.stdout + result.stderr
    assert result.returncode == 0, output
    assert "6 pass" in output, output
    assert "0 fail" in output, output
