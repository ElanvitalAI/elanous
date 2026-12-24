"""Download gated DINOv3 weights using the endpoint owner's account before HF loads."""
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import time

REVISION = "ea8dc2863c51be0a264bab82070e3e8836b02d51"
REPO = "facebook/dinov3-vitl16-pretrain-lvd1689m"
FILES = ("LICENSE.md", "config.json", "model.safetensors", "preprocessor_config.json")


def stage():
    start = time.monotonic()
    token = os.environ.get("HF_TOKEN_DINOV3", "").strip()
    if not token:
        raise RuntimeError("Set HF_TOKEN_DINOV3 to your Hugging Face token with DINOv3 access.")
    home = Path(os.environ["HF_HOME"])
    home.mkdir(parents=True, exist_ok=True)
    # Serialize cache mutations across workers sharing this endpoint's volume.
    with (home / ".dinov3-stage.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        env = os.environ.copy()
        env["HF_HUB_OFFLINE"] = "0"
        env["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
        # A separate interpreter keeps its online HF globals out of the offline handler.
        # Keep the lock alive in the downloader even if the parent is killed.
        result = subprocess.run([sys.executable, __file__, "download"], env=env,
                                pass_fds=(lock.fileno(),),
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, check=False)
        if result.returncode:
            raise RuntimeError("Could not download DINOv3. Check your Hugging Face access and network connection.")
    return {"stage_s": round(time.monotonic() - start, 1), "source": "user-account"}


def _download():
    from huggingface_hub import snapshot_download

    snapshot = Path(snapshot_download(REPO, revision=REVISION, allow_patterns=list(FILES),
                                      token=os.environ["HF_TOKEN_DINOV3"].strip()))
    if any(not (snapshot / name).is_file() or (snapshot / name).stat().st_size == 0 for name in FILES):
        raise RuntimeError("Incomplete DINOv3 snapshot")
    refs = snapshot.parent.parent / "refs"
    refs.mkdir(exist_ok=True)
    temporary = refs / (".main-" + str(os.getpid()))
    try:
        temporary.write_text(REVISION)
        temporary.replace(refs / "main")
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    if sys.argv[1:] != ["download"]:
        raise SystemExit(2)
    try:
        _download()
    except Exception:
        raise SystemExit(1)
