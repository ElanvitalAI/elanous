#!/usr/bin/env python3
"""
Blender headless booth prop inspection & 3-angle render demo script.

Usage:
  blender -b --python scripts/blender/booth-glb-demo.py -- <prop.glb> <real_dims> [--out-dir <dir>] [--report <path>]

Examples:
  blender -b --python scripts/blender/booth-glb-demo.py -- prop.glb 0.8x0.5x1.0
  blender -b --python scripts/blender/booth-glb-demo.py -- prop.glb 800x500x1000mm --out-dir /tmp/booth-renders

Responsibilities:
  1. Import any GLB file (visibly report error and exit 2 if unreadable/invalid).
  2. Report bounding-box dimensions, axis orientation, and textures/materials.
  3. Scale and place the prop at the specified real dimensions inside a simple 3m x 3m exhibition booth scene at z=0.
  4. Render 3 camera angles (front, quarter, top) to PNG files (visibly report error and exit 3 if write fails).
"""

from __future__ import annotations

import json
import math
import os
import re
import sys
from pathlib import Path
from typing import Any


DIMS_PATTERN = re.compile(
    r"^\s*([0-9]+(?:\.[0-9]+)?)\s*[xX,]\s*([0-9]+(?:\.[0-9]+)?)\s*[xX,]\s*([0-9]+(?:\.[0-9]+)?)\s*(mm|cm|m)?\s*$"
)


def parse_real_dims(spec: str) -> dict[str, float]:
    match = DIMS_PATTERN.match(spec)
    if not match:
        raise ValueError(
            f"Invalid real dimensions '{spec}'. Expected WxDxH such as '0.8x0.5x1.0' or '800x500x1000mm'."
        )
    w, d, h = float(match.group(1)), float(match.group(2)), float(match.group(3))
    unit = (match.group(4) or "m").lower()
    factor = 1.0 if unit == "m" else (0.01 if unit == "cm" else 0.001)
    width_m = round(w * factor, 6)
    depth_m = round(d * factor, 6)
    height_m = round(h * factor, 6)
    if width_m <= 0 or depth_m <= 0 or height_m <= 0:
        raise ValueError(f"Real dimensions must be strictly positive, got: {spec}")
    return {"widthM": width_m, "depthM": depth_m, "heightM": height_m}


def parse_cli_args(argv: list[str]) -> dict[str, Any]:
    if "--" in argv:
        user_args = argv[argv.index("--") + 1 :]
    else:
        user_args = argv[1:]

    positional: list[str] = []
    out_dir: str | None = None
    report_path: str | None = None
    idx = 0
    while idx < len(user_args):
        token = user_args[idx]
        if token == "--out-dir" and idx + 1 < len(user_args):
            out_dir = user_args[idx + 1]
            idx += 2
            continue
        if token == "--report" and idx + 1 < len(user_args):
            report_path = user_args[idx + 1]
            idx += 2
            continue
        positional.append(token)
        idx += 1

    if len(positional) < 2:
        raise ValueError("Usage: blender -b --python booth-glb-demo.py -- <prop.glb> <real_dims> [--out-dir <dir>]")

    glb_path = positional[0]
    real_dims = parse_real_dims(positional[1])
    resolved_out = out_dir or str(Path(glb_path).resolve().parent / "booth-renders")
    resolved_report = report_path or str(Path(resolved_out) / "blender-report.json")
    return {
        "glbPath": glb_path,
        "realDims": real_dims,
        "outDir": resolved_out,
        "reportPath": resolved_report,
    }


def fail(code: int, message: str) -> None:
    sys.stderr.write(f"ERROR: {message}\n")
    sys.stderr.flush()
    sys.exit(code)


def run_blender_demo(opts: dict[str, Any]) -> dict[str, Any]:
    glb_path = Path(opts["glbPath"])
    if not glb_path.exists() or not glb_path.is_file():
        fail(2, f"glb-read failed: file not found: {glb_path}")
    try:
        with glb_path.open("rb") as fh:
            header = fh.read(12)
    except OSError as exc:
        fail(2, f"glb-read failed: cannot open {glb_path}: {exc}")

    if len(header) < 12 or header[:4] != b"glTF":
        fail(2, f"glb-read failed: invalid GLB magic header in {glb_path}")

    try:
        import bpy  # type: ignore
        from mathutils import Vector  # type: ignore
    except ImportError as exc:
        fail(2, f"Blender bpy runtime unavailable: {exc}")

    bpy.ops.wm.read_factory_settings(use_empty=True)

    try:
        bpy.ops.import_scene.gltf(filepath=str(glb_path))
    except Exception as exc:
        fail(2, f"glb-read failed: import_scene.gltf error: {exc}")

    mesh_objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not mesh_objects:
        fail(2, f"glb-read failed: no mesh objects found in {glb_path}")

    bpy.context.view_layer.update()

    min_v = Vector((float("inf"), float("inf"), float("inf")))
    max_v = Vector((float("-inf"), float("-inf"), float("-inf")))
    for obj in mesh_objects:
        for corner in obj.bound_box:
            world_corner = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, world_corner.x)
            min_v.y = min(min_v.y, world_corner.y)
            min_v.z = min(min_v.z, world_corner.z)
            max_v.x = max(max_v.x, world_corner.x)
            max_v.y = max(max_v.y, world_corner.y)
            max_v.z = max(max_v.z, world_corner.z)

    raw_dims = {
        "x": round(float(max_v.x - min_v.x), 6),
        "y": round(float(max_v.y - min_v.y), 6),
        "z": round(float(max_v.z - min_v.z), 6),
    }

    textures: list[dict[str, Any]] = []
    seen_images: set[str] = set()
    for img in bpy.data.images:
        if img.name in seen_images:
            continue
        seen_images.add(img.name)
        textures.append(
            {
                "name": img.name,
                "width": int(img.size[0]) if len(img.size) >= 2 else 0,
                "height": int(img.size[1]) if len(img.size) >= 2 else 0,
                "channels": int(getattr(img, "channels", 4)),
                "filepath": img.filepath or "",
                "packed": bool(img.packed_file is not None),
            }
        )

    # Create a parent empty to scale & ground the prop cleanly inside the booth
    prop_root = bpy.data.objects.new("BoothPropRoot", None)
    bpy.context.scene.collection.objects.link(prop_root)
    for obj in mesh_objects:
        if obj.parent is None:
            obj.parent = prop_root

    target = opts["realDims"]
    sx = target["widthM"] / raw_dims["x"] if raw_dims["x"] > 1e-6 else 1.0
    sy = target["depthM"] / raw_dims["y"] if raw_dims["y"] > 1e-6 else 1.0
    sz = target["heightM"] / raw_dims["z"] if raw_dims["z"] > 1e-6 else 1.0
    prop_root.scale = (sx, sy, sz)

    center_x = (min_v.x + max_v.x) * 0.5 * sx
    center_y = (min_v.y + max_v.y) * 0.5 * sy
    bottom_z = min_v.z * sz
    prop_root.location = (-center_x, -center_y, -bottom_z)
    bpy.context.view_layer.update()

    # Build simple 3m x 3m x 2.6m exhibition booth scene
    bpy.ops.mesh.primitive_plane_add(size=3.0, location=(0.0, 0.0, 0.0))
    floor = bpy.context.active_object
    floor.name = "BoothFloor"

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 1.5, 1.3))
    back_wall = bpy.context.active_object
    back_wall.name = "BoothBackWall"
    back_wall.scale = (3.0, 0.08, 2.6)

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(-1.5, 0.0, 1.3))
    side_wall = bpy.context.active_object
    side_wall.name = "BoothSideWall"
    side_wall.scale = (0.08, 3.0, 2.6)

    bpy.ops.object.light_add(type="AREA", location=(1.2, -1.6, 2.5))
    key_light = bpy.context.active_object
    key_light.data.energy = 250.0
    key_light.data.size = 1.5

    bpy.ops.object.light_add(type="SUN", location=(-2.0, -2.0, 3.5))
    fill_light = bpy.context.active_object
    fill_light.data.energy = 1.8

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in [e.identifier for e in scene.render.bl_rna.properties["engine"].enum_items] else "BLENDER_EEVEE"
    scene.render.resolution_x = 640
    scene.render.resolution_y = 480
    scene.render.image_settings.file_format = "PNG"

    out_dir = Path(opts["outDir"])
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        fail(3, f"render-write failed: cannot create output directory {out_dir}: {exc}")

    target_z = target["heightM"] * 0.5
    camera_specs = [
        ("front", (0.0, -2.4, max(0.9, target_z + 0.1)), Vector((0.0, 0.0, target_z))),
        ("quarter", (1.9, -2.0, max(1.3, target_z + 0.5)), Vector((0.0, 0.0, target_z))),
        ("top", (0.0, -0.35, 3.0), Vector((0.0, 0.0, 0.0))),
    ]

    renders: list[dict[str, Any]] = []
    for index, (angle_name, cam_loc, look_at) in enumerate(camera_specs, start=1):
        cam_data = bpy.data.cameras.new(f"Cam_{angle_name}")
        cam_obj = bpy.data.objects.new(f"Cam_{angle_name}", cam_data)
        scene.collection.objects.link(cam_obj)
        cam_obj.location = Vector(cam_loc)
        direction = look_at - cam_obj.location
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.camera = cam_obj

        out_file = out_dir / f"render-angle-{index}-{angle_name}.png"
        scene.render.filepath = str(out_file)
        try:
            bpy.ops.render.render(write_still=True)
        except Exception as exc:
            fail(3, f"render-write failed: Blender render error for {angle_name}: {exc}")

        if not out_file.exists() or out_file.stat().st_size <= 0:
            fail(3, f"render-write failed: render output missing or empty: {out_file}")

        renders.append(
            {
                "angle": angle_name,
                "path": str(out_file),
                "bytes": int(out_file.stat().st_size),
            }
        )

    report = {
        "schema": 1,
        "glbPath": str(glb_path),
        "bboxDims": raw_dims,
        "axes": {
            "forward": "-Y",
            "up": "+Z",
            "sourceUp": "+Y",
            "rawMin": [round(float(min_v.x), 6), round(float(min_v.y), 6), round(float(min_v.z), 6)],
            "rawMax": [round(float(max_v.x), 6), round(float(max_v.y), 6), round(float(max_v.z), 6)],
        },
        "textures": [t["name"] for t in textures],
        "textureDetails": textures,
        "boothPlacement": {
            "boothDimsM": {"width": 3.0, "depth": 3.0, "height": 2.6},
            "requestedRealDimsM": target,
            "placedDimsM": target,
            "groundedAtZ": 0,
            "scaleApplied": {"x": round(sx, 6), "y": round(sy, 6), "z": round(sz, 6)},
        },
        "renders": renders,
    }

    report_file = Path(opts["reportPath"])
    try:
        report_file.parent.mkdir(parents=True, exist_ok=True)
        report_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    except OSError as exc:
        fail(3, f"render-write failed: cannot write report {report_file}: {exc}")

    print(f"[BLENDER-DEMO-REPORT] {json.dumps(report)}")
    return report


def main() -> None:
    try:
        opts = parse_cli_args(sys.argv)
    except ValueError as exc:
        fail(2, str(exc))
    run_blender_demo(opts)


if __name__ == "__main__":
    main()
