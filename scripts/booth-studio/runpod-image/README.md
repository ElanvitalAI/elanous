# Booth Studio RunPod worker

The handler keeps the existing runpod-trellis provider API. Submit
`{"input":{"image_b64":"…","model":"trellis2","texture_size":1024,"decimation":100000,"seed":42}}`.
The worker returns `glb_gz_b64` and existing timing, GPU and size fields. An
optional `upload_url` selects presigned PUT delivery. `model: "triposr"` selects
the preview path.

TRELLIS.2 uses CuMesh for geometry and UV charts, then PyTorch for sampling the
UV atlas and sparse attribute volume. BiRefNet supplies the cutout.

The legacy v3 worker stages weights from the `booth-weights` global volume
using the `/runpod-volume/booth-weights-v2` snapshot layout. The v4 candidate
loads the models from the offline Hugging Face cache baked into the image.

Build with the repository-relative Docker context after authenticating to the
private registry. After Meta grants access, HQ injects `HF_TOKEN_DINOV3` from
`eln secret` into the build process environment without printing the value.
Set `DINOV3_REVISION` to the reviewed full commit SHA.

```sh
docker buildx build --secret id=HF_TOKEN_DINOV3,env=HF_TOKEN_DINOV3 --platform linux/amd64 \
  --build-arg DINOV3_REVISION="$DINOV3_REVISION" \
  -f scripts/booth-studio/runpod-image/Dockerfile \
  -t elanvital80/booth-worker:v4-candidate --load .
```

The build inventories the worker in `/app/parts-receipt.json` and
refuses an image if a distribution or path matches the shared release policy.
The TypeScript judge consumes that same receipt schema.

See [BUILD-PROOF.md](BUILD-PROOF.md) for the tested image and runtime results.
