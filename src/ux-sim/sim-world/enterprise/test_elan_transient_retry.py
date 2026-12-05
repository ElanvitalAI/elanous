from pathlib import Path
import subprocess


def test_transient_retry():
    root = Path(__file__).resolve().parents[4]
    result = subprocess.run(
        ["bun", "bin/elanous.mjs", "--test", "sim", "run", "enterprise/ELAN-TRANSIENT-RETRY", "--cell", "ELAN-TRANSIENT-RETRY"],
        cwd=root, text=True, capture_output=True, timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "GREEN enterprise:enterprise/ELAN-TRANSIENT-RETRY" in result.stdout
    assert "pass 5/5" in result.stdout
