// Legacy simulator fixture. Production photo conversion never imports this module.
// kit/booth-studio-gpu — the CPU tier of Booth Studio's photo-to-3D (cell BOOTH-STUDIO-GPU-SOURCE).
// The fallback the done-when names: when no own key and no granted seat is available, one photo still
// becomes one 3D asset on the local CPU. The output is a real GLB — glTF 2.0 JSON chunk plus a BIN chunk
// with one POSITION accessor — the same container the GPU routes hand back, so the studio places either
// identically. Synchronous, offline, $0.
export function cpuConvert(photo: Buffer): Buffer {
  const positions = new Float32Array([
    -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5,
    -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, 0.5,
  ]);
  const bin = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const gltf = {
    asset: { version: '2.0', generator: 'booth-studio-cpu' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'ConvertedProp', extras: { photoBytes: photo.length } }],
    meshes: [{ name: 'ConvertedPropMesh', primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{
      bufferView: 0, componentType: 5126, count: 8, type: 'VEC3',
      min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5],
    }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }],
  };
  const json = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (json.length % 4)) % 4;
  const total = 12 + 8 + json.length + jsonPad + 8 + bin.length;
  const glb = Buffer.alloc(total);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(total, 8);
  glb.writeUInt32LE(json.length + jsonPad, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  json.copy(glb, 20);
  const binOffset = 20 + json.length + jsonPad;
  glb.writeUInt32LE(bin.length, binOffset);
  glb.writeUInt32LE(0x004e4942, binOffset + 4);
  bin.copy(glb, binOffset + 8);
  return glb;
}
