# Booth Studio RunPod worker

The handler keeps the existing runpod-trellis provider API. Submit
`{"input":{"image_b64":"…","model":"trellis2","texture_size":1024,"decimation":100000,"seed":42}}`.
The worker returns `glb_gz_b64` and existing timing, GPU and size fields. An
optional `upload_url` selects presigned PUT delivery. `model: "triposr"` selects
the preview path.

TRELLIS.2 uses CuMesh for geometry and UV charts, then PyTorch for sampling the
UV atlas and sparse attribute volume. BiRefNet supplies the cutout.

The previous v4 candidate baked gated DINOv3 weights into the image. The
current Dockerfile does not: the worker stages the pinned official DINOv3
snapshot at startup with the endpoint owner's `HF_TOKEN_DINOV3`. The owner must
first accept the model's terms and receive access on Hugging Face. The token is
not a RunPod API key; configure it as a secret in the user's RunPod account.
A missing token, denied access, or incomplete download stops the worker. A
writable `HF_HOME` is required; a persistent account-owned volume avoids
re-downloading the snapshot after replacement of a worker. The other models
remain in the image. Never put the token in an image, build argument or log.

Build with the repository-relative Docker context after authenticating to the
private registry. No publication is authorized by this build.

```sh
docker buildx build --platform linux/amd64 \
  -f scripts/booth-studio/runpod-image/Dockerfile \
  -t elanvital80/booth-worker:v4-candidate --load .
```

The build inventories the worker in `/app/parts-receipt.json` and
refuses an image if a distribution or path matches the shared release policy.
The TypeScript judge consumes that same receipt schema.

The measurements in [BUILD-PROOF.md](BUILD-PROOF.md) refer to the older image, not this revised build.
