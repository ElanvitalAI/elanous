# syntax=docker/dockerfile:1
FROM elanvital80/booth-worker:v3-commercial@sha256:fa6b937ea10d3aacaf35d3308ba0a9d5910d2fd2c18937bdf3572f7b668f3d98 AS binaries
RUN <<'PREPARE_BINARIES'
set -eu
mkdir -p /candidate
cp -a /opt/venv/lib/python3.11/site-packages /candidate/
find /candidate/site-packages/nvidia -type d -name include -prune -exec rm -rf {} +
find /candidate/site-packages -name nvcc -o -name cuda_runtime.h -o -name cuda_runtime_api.h | while IFS= read -r file; do
    rm -f "$file"
done
find /candidate/site-packages/nvidia -name '*.a' -delete
PREPARE_BINARIES

FROM --platform=$BUILDPLATFORM python:3.11-slim-bookworm AS models
ENV HF_HOME=/models/huggingface HF_HUB_DISABLE_IMPLICIT_TOKEN=1 PIP_NO_CACHE_DIR=1
RUN pip install huggingface-hub==0.36.0 && mkdir -p /licenses

ENV DINOV3_REPO=facebook/dinov3-vitl16-pretrain-lvd1689m
ARG DINOV3_REVISION
RUN --mount=type=secret,id=HF_TOKEN_DINOV3,required=true <<'DOWNLOAD_DINO'
set -eu
python - <<'PY'
import os
import re
import shutil
from pathlib import Path
from huggingface_hub import snapshot_download

revision = os.environ.get("DINOV3_REVISION", "")
if not re.fullmatch(r"[0-9a-f]{40}", revision):
    raise SystemExit("DINOV3_REVISION must be the reviewed full Meta HF commit")
repo = os.environ["DINOV3_REPO"]
files = ["LICENSE.md", "config.json", "model.safetensors", "preprocessor_config.json"]
snapshot = Path(snapshot_download(
    repo, revision=revision, allow_patterns=files,
    token=Path("/run/secrets/HF_TOKEN_DINOV3").read_text().strip(),
))
for name in files:
    if not (snapshot / name).is_file():
        raise SystemExit(f"Missing official DINOv3 file: {name}")
shutil.copyfile(snapshot / "LICENSE.md", "/licenses/DINOv3-License.md")
# The unchanged handler resolves the official repo through the offline HF cache.
refs = snapshot.parent.parent / "refs"
refs.mkdir(exist_ok=True)
(refs / "main").write_text(revision)
PY
DOWNLOAD_DINO

ENV TRELLIS_REPO=microsoft/TRELLIS.2-4B TRELLIS_DECODER_REPO=microsoft/TRELLIS-image-large \
    TRIPOSR_REPO=stabilityai/TripoSR BIREFNET_REPO=ZhengPeng7/BiRefNet
RUN <<'DOWNLOAD_PUBLIC'
set -eu
python - <<'PY'
import json
import os
from pathlib import Path
from shutil import copyfile
from huggingface_hub import hf_hub_download, snapshot_download

trellis = os.environ["TRELLIS_REPO"]
# Fetch a revision once, then populate only the checkpoints selected by its pipeline.
pipeline = Path(hf_hub_download(trellis, "pipeline.json", token=False))
files = ["pipeline.json", "README.md"]
decoder = os.environ["TRELLIS_DECODER_REPO"]
decoder_files = ["README.md"]
for model in json.loads(pipeline.read_text())["args"]["models"].values():
    if model.startswith("ckpts/"):
        files.extend([model + ".json", model + ".safetensors"])
    elif model.startswith(decoder + "/ckpts/"):
        path = model.removeprefix(decoder + "/")
        decoder_files.extend([path + ".json", path + ".safetensors"])
    else:
        raise SystemExit(f"Unaudited TRELLIS model source: {model}")

for repo, patterns in [
    (trellis, files),
    (decoder, decoder_files),
    (os.environ["TRIPOSR_REPO"], ["config.yaml", "model.ckpt", "README.md"]),
    (os.environ["BIREFNET_REPO"], ["birefnet.py", "BiRefNet_config.py", "config.json", "model.safetensors", "README.md"]),
]:
    revision = pipeline.parent.name if repo == trellis else None
    snapshot = Path(snapshot_download(repo, revision=revision, allow_patterns=patterns, token=False))
    for name in patterns:
        if "*" not in name and not (snapshot / name).is_file():
            raise SystemExit(f"Missing {repo} file: {name}")
    refs = snapshot.parent.parent / "refs"
    refs.mkdir(exist_ok=True)
    (refs / "main").write_text(snapshot.name)
    copyfile(snapshot / "README.md", f"/licenses/{repo.replace('/', '-')}-model-card.md")
PY
DOWNLOAD_PUBLIC

FROM nvidia/cuda:12.4.1-runtime-ubuntu22.04@sha256:517da2300c184c9999ec203c2665244bdebd3578d12fcc7065e83667932643d9
ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1 \
    VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH PYTHONUNBUFFERED=1 \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True HF_HOME=/models/huggingface HF_HUB_OFFLINE=1 \
    DINOV3_REPO=facebook/dinov3-vitl16-pretrain-lvd1689m
# FlexGEMM uses Triton JIT with a host C compiler and CPython headers.
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    ca-certificates gcc libc6-dev python3.11-dev python3.11-venv libglib2.0-0 libgomp1 && rm -rf /var/lib/apt/lists/*
RUN python3.11 -m venv --without-pip /opt/venv
COPY --from=binaries /candidate/site-packages /opt/venv/lib/python3.11/site-packages
COPY --from=binaries /candidate/site-packages/flash_attn-2.7.4.post1.dist-info/LICENSE /licenses/FlashAttention-BSD.txt
COPY --from=binaries /src/TRELLIS.2/trellis2 /src/TRELLIS.2/trellis2
COPY --from=binaries /src/TripoSR/tsr /src/TripoSR/tsr
COPY --from=binaries /app/rembg.py /app/torchmcubes.py /app/
COPY --from=binaries /licenses/TRELLIS.2-MIT.txt /licenses/TripoSR-MIT.txt /licenses/CuMesh-MIT.txt /licenses/FlexGEMM-MIT.txt /licenses/
COPY --from=models /licenses /licenses
COPY --from=models /models/huggingface/hub /models/huggingface/hub
COPY scripts/booth-studio/runpod-image/handler.py scripts/booth-studio/runpod-image/uv_bake.py scripts/booth-studio/runpod-image/forbidden_parts.py /app/
COPY scripts/booth-studio/runpod-image/LICENSES.md /licenses/README.md
COPY scripts/booth-studio/runpod-image/NOTICE LICENSE /licenses/
ADD --checksum=sha256:92a7089e0915fc32bc40067560b398f1e6a7a5958abd7d04eda393629a5acefb https://raw.githubusercontent.com/ZhengPeng7/BiRefNet/main/LICENSE /licenses/BiRefNet-MIT.txt
COPY graphs/policies/booth-worker-parts.yaml /app/booth-worker-parts.yaml
RUN printf '%s\n' 'def stage():' '    return {"stage_s": 0, "source": "image"}' > /app/stage.py && \
    test -z "$(find /usr/local/cuda* /opt/venv -name nvcc -o -name cuda_runtime.h -o -name cuda_runtime_api.h)" && \
    PYTHONPATH=/app:/src/TripoSR:/src/TRELLIS.2 python -c "import cv2, cumesh, o_voxel, flash_attn; from tsr.system import TSR" && \
    python /app/forbidden_parts.py /app/booth-worker-parts.yaml /app/parts-receipt.json
# Upgrade the runtime interpreter without rewriting the model layer.
COPY scripts/booth-studio/runpod-image/deadsnakes-archive-key.asc /etc/apt/keyrings/deadsnakes.asc
RUN printf '%s\n' 'deb [signed-by=/etc/apt/keyrings/deadsnakes.asc] https://ppa.launchpadcontent.net/deadsnakes/ppa/ubuntu/ jammy main' > /etc/apt/sources.list.d/deadsnakes.list && \
    apt-get purge -y python3.11-dev python3.11-venv python3.11 python3.11-minimal libpython3.11-dev libpython3.11 libpython3.11-stdlib libpython3.11-minimal && \
    apt-get update -qq && apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev \
    python3.11-dev=3.11.18-1+jammy1 python3.11-venv=3.11.18-1+jammy1 libglib2.0-0 libgomp1 && \
    rm -rf /var/lib/apt/lists/*
RUN python3.11 -c 'import sys; assert sys.version_info.releaselevel == "final"'
# TripoSR loads this ViT architecture config offline. Its checkpoint holds the weights.
ARG TRIPOSR_DINO_REVISION=f205d5d8e640a89a2b8ef0369670dfc37cc07fc2
ARG TRIPOSR_DINO_CONFIG_SHA=b87c0270b97db085fd82cf114a761fd0f62ae7914fbd407c752a2260646b689c
ADD --checksum=sha256:${TRIPOSR_DINO_CONFIG_SHA} https://huggingface.co/facebook/dino-vitb16/resolve/${TRIPOSR_DINO_REVISION}/config.json /models/huggingface/hub/models--facebook--dino-vitb16/blobs/${TRIPOSR_DINO_CONFIG_SHA}
ADD --checksum=sha256:b6f423a18490fff28fa9a80fb2ba13c2e970c14dc532a63249e3cb3ce58c8c49 https://huggingface.co/facebook/dino-vitb16/resolve/${TRIPOSR_DINO_REVISION}/README.md /licenses/facebook-dino-vitb16-model-card.md
RUN repo="$HF_HOME/hub/models--facebook--dino-vitb16" && \
    mkdir -p "$repo/refs" "$repo/snapshots/$TRIPOSR_DINO_REVISION" && \
    printf '%s' "$TRIPOSR_DINO_REVISION" > "$repo/refs/main" && \
    ln -s "../../blobs/$TRIPOSR_DINO_CONFIG_SHA" "$repo/snapshots/$TRIPOSR_DINO_REVISION/config.json" && \
    python -c 'from huggingface_hub import hf_hub_download; hf_hub_download("facebook/dino-vitb16", "config.json", local_files_only=True)'
CMD ["python", "-u", "/app/handler.py"]
