# Worker license and notice index

| Component | License | Notice in image |
| --- | --- | --- |
| Worker code | Apache-2.0 | /licenses/LICENSE and /licenses/NOTICE |
| TRELLIS.2 and its o-voxel component | MIT | /licenses/TRELLIS.2-MIT.txt |
| CuMesh | MIT | /licenses/CuMesh-MIT.txt |
| FlexGEMM | MIT | /licenses/FlexGEMM-MIT.txt |
| TripoSR | MIT | /licenses/TripoSR-MIT.txt |
| BiRefNet | MIT | /licenses/BiRefNet-MIT.txt |
| v3 torchmcubes compatibility module | Attribution pending | LICENSE-AUDIT.md |
| DINOv3 checkpoint | Meta DINOv3 License | Downloaded at runtime by the user; contract accompanies the user's snapshot |
| FlashAttention and remaining wheels | Per distribution | /licenses/FlashAttention-BSD.txt and installed distribution metadata |
| NVIDIA CUDA runtime and GPU wheel libraries | Per NVIDIA agreement | /licenses/NOTICE and installed upstream notices |
| Ubuntu packages | Per package | /usr/share/doc/<package>/copyright |

The audit tracks outstanding source attribution for binaries inherited from v3.
Exact model revisions and file hashes come from the built image SBOM. DINOv3
weights and contract come from the same official Meta snapshot. The build
requires gated access using the BuildKit secret `HF_TOKEN_DINOV3`.

Before distribution, attach the corresponding source for any applicable MPL,
GPL or LGPL obligations and verify all compiled-in third-party notices,
including Eigen and extensions. The public release checklist is in
[LICENSE-AUDIT.md](LICENSE-AUDIT.md).

The PyTorch UV rasterizer uses tensor operations. Python distribution notices
remain in their upstream metadata locations. The legacy v3 worker retained its
RunPod base-image notices and sourced the DINOv3 checkpoint from the evaluation
mirror. The v4 candidate uses the official snapshot documented above and keeps
the upstream NVIDIA CUDA runtime notices.
