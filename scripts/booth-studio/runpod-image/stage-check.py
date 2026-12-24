"""Exercise the real staging entrypoint with a fake external model service."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

source = Path(__file__).with_name('stage.py')
FAKE = '''from pathlib import Path
import os, time

def snapshot_download(repo, revision, allow_patterns, token):
    assert repo == "facebook/dinov3-vitl16-pretrain-lvd1689m"
    assert revision == "ea8dc2863c51be0a264bab82070e3e8836b02d51"
    assert token == os.environ["EXPECTED_TOKEN"]
    assert os.environ["HF_HUB_OFFLINE"] == "0"
    if os.environ.get("CUT_DOWNLOAD"):
        Path(os.environ["CUT_MARKER"]).write_text(str(os.getpid()))
        time.sleep(2)
    else:
        time.sleep(0.1)
    root = Path(os.environ["HF_HOME"]) / "hub" / "models--facebook--dinov3-vitl16-pretrain-lvd1689m"
    snap = root / "snapshots" / revision
    snap.mkdir(parents=True, exist_ok=True)
    for name in allow_patterns:
        (snap / name).write_text("contents")
    if os.environ.get("BREAK_DOWNLOAD"):
        (snap / "model.safetensors").unlink()
    return str(snap)
'''


def main(root):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    (root / 'huggingface_hub.py').write_text(FAKE)
    runner = root / 'runner.py'
    runner.write_text('import importlib.util, sys\ns=importlib.util.spec_from_file_location("stage",sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.stage()\n')
    env = dict(os.environ, PYTHONPATH=str(root), HF_HOME=str(root / 'cache'), HF_HUB_OFFLINE='1', HF_TOKEN_DINOV3='user-token', EXPECTED_TOKEN='user-token')
    command = [sys.executable, str(runner), str(source)]
    def run(e):
        return subprocess.run(command, env=e, capture_output=True, text=True)
    assert run({**env, 'HF_TOKEN_DINOV3': '  '}).returncode != 0
    assert run({**env, 'BREAK_DOWNLOAD': '1'}).returncode != 0
    ref = root / 'cache/hub/models--facebook--dinov3-vitl16-pretrain-lvd1689m/refs/main'
    assert not ref.exists()
    assert run(env).returncode == 0
    assert run(env).returncode == 0
    assert ref.read_text() == 'ea8dc2863c51be0a264bab82070e3e8836b02d51'
    workers = [subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(2)]
    assert all(p.wait(timeout=20) == 0 for p in workers)
    assert ref.read_text() == 'ea8dc2863c51be0a264bab82070e3e8836b02d51'

    # Two accounts use separate volumes and their own tokens.
    second = {**env, 'HF_HOME': str(root / 'other-account'), 'HF_TOKEN_DINOV3': 'other-token', 'EXPECTED_TOKEN': 'other-token'}
    assert run(second).returncode == 0
    assert (root / 'other-account/hub/models--facebook--dinov3-vitl16-pretrain-lvd1689m/refs/main').read_text() == 'ea8dc2863c51be0a264bab82070e3e8836b02d51'

    # Kill the staging parent in the middle of an external download. The orphaned
    # downloader must retain the lock until it finishes, so the retry cannot race.
    marker = root / 'download-started'
    cut_env = {**env, 'HF_HOME': str(root / 'cut'), 'CUT_DOWNLOAD': '1', 'CUT_MARKER': str(marker)}
    cut = subprocess.Popen(command, env=cut_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.monotonic() + 10
    while not marker.exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert marker.exists(), 'download did not start'
    cut.kill()
    cut.wait(timeout=5)
    started = time.monotonic()
    assert run({**env, 'HF_HOME': str(root / 'cut')}).returncode == 0
    assert time.monotonic() - started > 1, 'retry raced the orphaned downloader'
    assert (root / 'cut/hub/models--facebook--dinov3-vitl16-pretrain-lvd1689m/refs/main').read_text() == 'ea8dc2863c51be0a264bab82070e3e8836b02d51'
    return True


if __name__ == '__main__':
    if len(sys.argv) == 2:
        main(sys.argv[1])
    else:
        with tempfile.TemporaryDirectory() as root:
            main(root)
