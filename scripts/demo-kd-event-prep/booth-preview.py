"""Render a uniformly scaled GLB in a booth using Blender's bundled Python."""
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector


def bounds(objects):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    low, high = [math.inf] * 3, [-math.inf] * 3
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            for vertex in mesh.vertices:
                point = evaluated.matrix_world @ vertex.co
                for axis, coordinate in enumerate(point):
                    low[axis] = min(low[axis], coordinate)
                    high[axis] = max(high[axis], coordinate)
        finally:
            evaluated.to_mesh_clear()
    if not all(math.isfinite(value) for value in low + high):
        raise ValueError("GLB contains no finite mesh bounds")
    return Vector(low), Vector(high)


def write_json(path, report):
    path.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


def main():
    glb, size, output = sys.argv[sys.argv.index("--") + 1:]
    size_mm = float(size)
    if not math.isfinite(size_mm) or size_mm <= 0:
        raise ValueError("Real size must be a positive number in millimeters")
    out = Path(output)
    out.mkdir(parents=True, exist_ok=True)
    # The policy uses JSON syntax, a subset of YAML, so Blender needs no extra Python packages.
    settings = json.loads((Path(__file__).resolve().parents[2] / "graphs/policies/kd-3d-demo.yaml").read_text())["render"]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(Path(glb).resolve()))
    imported = list(bpy.context.scene.objects)
    meshes = [obj for obj in imported if obj.type == "MESH"]
    low, high = bounds(meshes)
    dims = high - low
    if max(dims) <= 0:
        raise ValueError("GLB has zero extent")
    images = [{"name": img.name, "width": img.size[0], "height": img.size[1]}
              for img in bpy.data.images if img.source != "VIEWER"]
    meters = size_mm / 1000
    scale = meters / max(dims)
    root = bpy.data.objects.new("Scaled prop", None)
    bpy.context.collection.objects.link(root)
    for obj in imported:
        if obj.parent is None:
            obj.parent = root
        if obj.type in {"LIGHT", "CAMERA"}:
            obj.hide_render = True
    root.scale = (scale,) * 3
    center = (low + high) / 2
    root.location = -scale * Vector((center.x, center.y, low.z))
    bpy.context.view_layer.update()
    scaled_low, scaled_high = bounds(meshes)
    report = {
        "bbox_m": list(dims), "source_up_axis": "+Y", "up_axis": "+Z",
        "texture_count": len(images), "textures": images, "scale": scale,
        "real_size_mm": size_mm, "scaled_bbox_mm": list((scaled_high - scaled_low) * 1000),
        "floor_z_m": scaled_low.z, "renders": [],
    }
    write_json(out / "report.json", report)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = settings["samples"]
    scene.render.resolution_x, scene.render.resolution_y = settings["resolution"]
    scene.render.image_settings.file_format = "PNG"
    scene.world = bpy.data.worlds.new("Booth ambient")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = settings["world_strength"]
    bpy.ops.mesh.primitive_plane_add(size=meters * settings["floor_size"])
    bpy.context.object.name = "Booth floor"
    height = meters * settings["wall_height"]
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, meters * settings["wall_gap"], height / 2),
                                     rotation=(math.pi / 2, 0, 0))
    bpy.context.object.name = "Booth back wall"
    bpy.context.object.scale = (meters * settings["wall_width"], height, 1)
    target = Vector((0, 0, scaled_high.z / 2))
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    scene.camera = camera
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = meters * settings["camera_frame"]
    bpy.ops.object.light_add(type="AREA", location=meters * Vector(settings["light_position"]))
    light = bpy.context.object
    light.rotation_euler = (target - light.location).to_track_quat("-Z", "Y").to_euler()
    light.data.energy = settings["light_watts_per_square_meter"] * meters ** 2
    light.data.shape = "DISK"
    light.data.size = meters * settings["light_size"]
    distance = meters * settings["camera_distance"]
    elevation = math.radians(settings["elevation_deg"])
    for index, degrees in enumerate(settings["azimuth_deg"], start=1):
        azimuth = math.radians(degrees)
        camera.location = target + distance * Vector((
            math.sin(azimuth) * math.cos(elevation),
            -math.cos(azimuth) * math.cos(elevation), math.sin(elevation)))
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
        name = f"angle-{index}.png"
        scene.render.filepath = str((out / name).resolve())
        bpy.ops.render.render(write_still=True)
        report["renders"].append(name)
    write_json(out / "report.json", report)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Booth preview failed: {exc}", file=sys.stderr)
        sys.exit(1)
