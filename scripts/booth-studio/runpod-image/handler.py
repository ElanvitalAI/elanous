# Booth Studio provider "runpod-trellis" — RunPod serverless handler (v2-slim: weights on a RunPod global volume)
# input : {"image_b64": <png/jpg base64>, "model": "trellis2"|"triposr" (default trellis2),
#          "texture_size": 1024, "decimation": 200000, "seed": 42, "upload_url": <optional presigned PUT url>}
# output: {"glb_gz_b64" | "uploaded": url, "glb_bytes", "timings_s", "vram_peak_gb", "gpu", "cold": bool}
import os, sys, io, gzip, time, base64, traceback
T_BOOT = time.time()
sys.path.insert(0, "/app"); sys.path.insert(0, "/src/TRELLIS.2"); sys.path.insert(0, "/src/TripoSR")
import stage; STAGE = stage.stage()   # v2-slim: weights from volume (or HF once) before any HF import
PHASE = {}
os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
import numpy as np, torch, runpod
from PIL import Image

PHASE["imports_s"] = round(time.time() - T_BOOT - STAGE["stage_s"], 1)
DEV = "cuda"
GPU = torch.cuda.get_device_name(0)

# --- background removal: BiRefNet (MIT) on GPU ---------------------------------------
from transformers import AutoModelForImageSegmentation
from torchvision import transforms
_bir = AutoModelForImageSegmentation.from_pretrained("ZhengPeng7/BiRefNet", trust_remote_code=True).to(DEV).eval().half()
_bir_tf = transforms.Compose([transforms.Resize((1024, 1024)), transforms.ToTensor(),
                              transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])])

def cutout(img: Image.Image) -> Image.Image:
    if img.mode == "RGBA" and np.array(img)[:, :, 3].min() < 250:
        rgba = img
    else:
        rgb = img.convert("RGB")
        with torch.no_grad():
            m = _bir(_bir_tf(rgb).unsqueeze(0).to(DEV).half())[-1].sigmoid().float().cpu()[0, 0]
        mask = transforms.functional.to_pil_image(m).resize(rgb.size)
        rgba = rgb.copy(); rgba.putalpha(mask)
    a = np.array(rgba)[:, :, 3]
    ys, xs = np.where(a > 128)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    side = int(max(x1 - x0, y1 - y0) * 1.2); cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    can = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    can.paste(rgba.crop((x0, y0, x1 + 1, y1 + 1)), (side // 2 - (cx - x0), side // 2 - (cy - y0)))
    return can.resize((1024, 1024), Image.LANCZOS)

# --- TRELLIS.2 ------------------------------------------------------------------------
import trellis2.pipelines.rembg as _R
class _NoRembg:  # never load RMBG-2.0 (CC BY-NC); input is already an RGBA cutout
    def __init__(self, **k): pass
    def to(self, *a, **k): return self
    def cpu(self): return self
    def __call__(self, x): raise RuntimeError("rembg disabled")
_R.BiRefNet = _NoRembg
import trellis2.modules.image_feature_extractor as _F
_orig = _F.DinoV3FeatureExtractor.__init__
_F.DinoV3FeatureExtractor.__init__ = lambda self, model_name, *a, **k: _orig(self, os.environ.get("DINOV3_REPO", model_name), *a, **k)
# Import directly so the lazy package exports cannot mask a native startup exception.
import trellis2.representations.mesh
from trellis2.pipelines import Trellis2ImageTo3DPipeline
from uv_bake import bake_glb
_t = time.time(); T2 = Trellis2ImageTo3DPipeline.from_pretrained("microsoft/TRELLIS.2-4B"); T2.cuda(); PHASE["trellis2_load_s"] = round(time.time() - _t, 1)

# --- TripoSR (fast preview) -----------------------------------------------------------
from tsr.system import TSR
from tsr.utils import resize_foreground
TSRM = TSR.from_pretrained("stabilityai/TripoSR", config_name="config.yaml", weight_name="model.ckpt")
TSRM.renderer.set_chunk_size(8192); TSRM.to(DEV)
WORKER = os.environ.get("RUNPOD_POD_ID", "?"); DC = os.environ.get("RUNPOD_DC_ID", "?")

LOAD_S = round(time.time() - T_BOOT, 1)
print(f"[boot] models loaded in {LOAD_S}s on {GPU} stage={STAGE} phase={PHASE}", flush=True)
_first = True

def run_trellis(img, inp):
    torch.manual_seed(int(inp.get("seed", 42)))
    mesh = T2.run(img)[0]
    mesh.simplify(16777216)
    return bake_glb(mesh, decimation=int(inp.get("decimation", 200000)),
                    size=int(inp.get("texture_size", 1024)))


def run_triposr(img, inp):
    img = resize_foreground(img, 0.85)
    a = np.asarray(img).astype(np.float32) / 255.0
    img = Image.fromarray(((a[:, :, :3] * a[:, :, 3:4] + (1 - a[:, :, 3:4]) * 0.5) * 255).astype(np.uint8))
    with torch.no_grad():
        codes = TSRM([img], device=DEV)
    mesh = TSRM.extract_mesh(codes, True, resolution=int(inp.get("mc_resolution", 256)))[0]
    import trimesh
    mesh.apply_transform(trimesh.transformations.rotation_matrix(-np.pi / 2, [1, 0, 0]))  # z-up -> glTF y-up
    return mesh.export(file_type="glb")

def handler(job):
    global _first
    inp = job["input"]; t0 = time.time(); torch.cuda.reset_peak_memory_stats()
    try:
        img = Image.open(io.BytesIO(base64.b64decode(inp["image_b64"])))
        img = cutout(img); t1 = time.time()
        model = inp.get("model", "trellis2")
        glb = run_triposr(img, inp) if model == "triposr" else run_trellis(img, inp)
        t2 = time.time()
        out = {"model": model, "glb_bytes": len(glb), "gpu": GPU, "model_load_s": LOAD_S, "cold": _first, "stage": STAGE, "phase": PHASE, "worker": WORKER, "dc": DC, "boot_epoch": T_BOOT,
               "timings_s": {"cutout": round(t1 - t0, 2), "generate_and_export": round(t2 - t1, 2), "total": round(t2 - t0, 2)},
               "vram_peak_gb": round(torch.cuda.max_memory_allocated() / 1e9, 2)}
        if inp.get("upload_url"):
            import urllib.request
            req = urllib.request.Request(inp["upload_url"], data=glb, method="PUT", headers={"Content-Type": "model/gltf-binary"})
            urllib.request.urlopen(req, timeout=120); out["uploaded"] = True
        else:
            z = gzip.compress(glb)
            if len(z) > 14_000_000:
                return {"error": f"GLB too large for inline return ({len(z)} B gz); pass upload_url", **out}
            out["glb_gz_b64"] = base64.b64encode(z).decode()
        _first = False
        return out
    except Exception as e:
        traceback.print_exc()
        return {"error": repr(e)[:500]}
    finally:
        torch.cuda.empty_cache()

if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
