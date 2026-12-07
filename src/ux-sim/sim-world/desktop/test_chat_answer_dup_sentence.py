from pathlib import Path
import subprocess


def test_chat_answer_dup_sentence():
    scene = Path(__file__).with_name("chat-answer-dup-sentence.sim.test.ts").resolve()
    result = subprocess.run(
        ["bun", "test", str(scene)],
        cwd=scene.parents[4],
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
