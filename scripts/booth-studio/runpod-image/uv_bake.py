"""UV-space rasterization and sparse volume sampling implemented with PyTorch."""
import torch


def _barycentric(tri, pixels):
    edge1 = tri[:, 1] - tri[:, 0]
    edge2 = tri[:, 2] - tri[:, 0]
    delta = pixels - tri[:, 0]
    det = edge1[:, 0] * edge2[:, 1] - edge1[:, 1] * edge2[:, 0]
    valid = det.abs() > 1e-10
    divisor = torch.where(valid, det, 1)
    b = (delta[:, 0] * edge2[:, 1] - delta[:, 1] * edge2[:, 0]) / divisor
    c = (edge1[:, 0] * delta[:, 1] - edge1[:, 1] * delta[:, 0]) / divisor
    return torch.stack((1 - b - c, b, c), dim=1), valid


def raster_positions(uv, faces, vertices, size):
    """Return flat atlas indices and interpolated positions at covered texel centers."""
    device = uv.device
    triangles = uv.float()[faces] * size - 0.5
    low = triangles.amin(dim=1).ceil().long().clamp(min=0)
    high = triangles.amax(dim=1).floor().long().clamp(max=size - 1)
    extent = (high - low + 1).clamp(min=0)
    ends = extent.prod(dim=1).cumsum(dim=0)
    starts = torch.cat((ends.new_zeros(1), ends[:-1]))
    owner = torch.full((size * size,), len(faces), dtype=torch.long, device=device)
    total = int(ends[-1])
    # Stream bounding-box candidates in fixed-size batches, including large triangles.
    for start in range(0, total, 262144):
        candidate = torch.arange(start, min(total, start + 262144), device=device)
        face = torch.searchsorted(ends, candidate, right=True)
        offset = candidate - starts[face]
        width = extent[face, 0]
        pixels = low[face] + torch.stack((offset % width, offset // width), dim=1)
        weights, valid = _barycentric(triangles[face], pixels)
        inside = valid & (weights >= -1e-6).all(dim=1)
        index = pixels[inside, 1] * size + pixels[inside, 0]
        owner.scatter_reduce_(0, index, face[inside], reduce="amin")
    index = torch.where(owner < len(faces))[0]
    face = owner[index]
    pixels = torch.stack((index % size, index // size), dim=1)
    weights, _ = _barycentric(triangles[face], pixels)
    return index, (vertices[faces[face]] * weights.unsqueeze(-1)).sum(dim=1)


def sample_volume(mesh, positions):
    """Interpolate nearby occupied voxels, renormalizing their trilinear weights."""
    dims = torch.tensor(mesh.voxel_shape[-3:], device=positions.device)
    strides = torch.stack((dims[1] * dims[2], dims[2], dims.new_tensor(1)))
    keys, order = (mesh.coords.long() * strides).sum(dim=1).sort()
    offsets = torch.cartesian_prod(*[torch.arange(2, device=positions.device)] * 3)
    attrs = mesh.attrs.float()[order]
    for points in positions.split(65536):
        grid = (points - mesh.origin) / mesh.voxel_size
        base = grid.floor().long()
        corners = base[:, None] + offsets
        corner_keys = (corners * strides).sum(dim=-1)
        rows = torch.searchsorted(keys, corner_keys).clamp(max=len(keys) - 1)
        found = (keys[rows] == corner_keys) & ((corners >= 0) & (corners < dims)).all(dim=-1)
        fraction = grid[:, None] - base[:, None]
        weights = torch.where(offsets.bool(), fraction, 1 - fraction).prod(dim=-1) * found
        weighted = (attrs[rows] * weights.unsqueeze(-1)).sum(dim=1)
        yield weighted / weights.sum(dim=1, keepdim=True).clamp_min(1e-12)


def unit_vertex_normals(normals, vertices, faces):
    """Repair undefined chart normals before writing the glTF NORMAL accessor."""
    lengths = normals.norm(dim=1, keepdim=True)
    invalid = (~torch.isfinite(lengths) | (lengths <= 1e-8)).squeeze(1)
    normals = normals / lengths.clamp_min(1e-8)
    if invalid.any():
        triangles = vertices[faces]
        cross = torch.linalg.cross(triangles[:, 1] - triangles[:, 0],
                                   triangles[:, 2] - triangles[:, 0], dim=1)
        adjacent = torch.zeros_like(normals).index_add_(
            0, faces.flatten(), cross.repeat_interleave(3, dim=0)
        )[invalid]
        lengths = adjacent.norm(dim=1, keepdim=True)
        normals[invalid] = torch.where(
            torch.isfinite(lengths) & (lengths > 1e-8),
            adjacent / lengths.clamp_min(1e-8), normals.new_tensor([0, 0, 1]),
        )
    return normals


@torch.no_grad()
def bake_glb(mesh, decimation, size):
    import cv2
    import cumesh
    import numpy as np
    from PIL import Image
    import trimesh

    if decimation <= 0 or size <= 0:
        raise ValueError("decimation and texture_size must be positive")
    surface = cumesh.CuMesh()
    surface.init(mesh.vertices, mesh.faces)
    surface.fill_holes(max_hole_perimeter=0.03)
    source_vertices, source_faces = surface.read()
    projection = cumesh.cuBVH(source_vertices, source_faces)
    resolution = round(1 / mesh.voxel_size)
    surface.init(*cumesh.remeshing.remesh_narrow_band_dc(
        source_vertices, source_faces, center=mesh.origin + 0.5,
        scale=(resolution + 3) / resolution, resolution=resolution,
        band=1, project_back=0, verbose=False, bvh=projection,
    ))
    surface.simplify(decimation, verbose=False)
    vertices, faces, uv, vertex_map = surface.uv_unwrap(
        compute_charts_kwargs={"refine_iterations": 0, "global_iterations": 1},
        return_vmaps=True, verbose=False,
    )
    vertices, faces, uv, vertex_map = (value.to(mesh.vertices.device) for value in
                                       (vertices, faces, uv, vertex_map))
    faces = faces.long()
    if not len(faces) or not len(mesh.coords):
        raise ValueError("Cannot bake an empty mesh or attribute volume")
    surface.compute_vertex_normals()
    normals = unit_vertex_normals(
        surface.read_vertex_normals()[vertex_map.long()], vertices, faces
    )

    index, positions = raster_positions(uv, faces, vertices, size)
    if not len(index):
        raise ValueError("UV atlas covers no texel centers")
    projected = []
    for points in positions.split(65536):
        _, face_ids, weights = projection.unsigned_distance(points.contiguous(), return_uvw=True)
        projected.append((source_vertices[source_faces[face_ids.long()]] * weights.unsqueeze(-1)).sum(dim=1))
    attrs = torch.zeros((size * size, mesh.attrs.shape[1]), device=vertices.device)
    attrs[index] = torch.cat(list(sample_volume(mesh, torch.cat(projected))))
    mask = torch.ones(size * size, dtype=torch.uint8, device=vertices.device)
    mask[index] = 0
    mask = mask.reshape(size, size).cpu().numpy()
    atlas = (attrs.reshape(size, size, -1).clamp(0, 1) * 255).round().byte().cpu().numpy()

    def channel(name, radius):
        data = atlas[..., mesh.layout[name]]
        return cv2.inpaint(data, mask, radius, cv2.INPAINT_TELEA).reshape(data.shape)

    color = channel("base_color", 3)
    metallic = channel("metallic", 1)
    roughness = channel("roughness", 1)
    opacity = channel("alpha", 1)
    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=Image.fromarray(np.concatenate((color, opacity), axis=-1)),
        metallicRoughnessTexture=Image.fromarray(
            np.concatenate((np.zeros_like(metallic), roughness, metallic), axis=-1)
        ),
        metallicFactor=1.0, roughnessFactor=1.0, alphaMode="OPAQUE",
    )
    rotation = vertices.new_tensor([1, 1, -1])
    uv = torch.stack((uv[:, 0], 1 - uv[:, 1]), dim=1)
    textured = trimesh.Trimesh(
        vertices=(vertices[:, [0, 2, 1]] * rotation).cpu().numpy(),
        faces=faces.cpu().numpy(),
        vertex_normals=(normals[:, [0, 2, 1]] * rotation).cpu().numpy(),
        visual=trimesh.visual.TextureVisuals(uv=uv.cpu().numpy(), material=material),
        process=False,
    )
    return textured.export(file_type="glb")
