import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGraphApproval, runGraph } from '../../../src/graph-runner/runner.js';
import { createKdHandlers, type Bag } from '../../../scripts/demo-kd-event-prep/handlers.js';
import { policy, propHandlers, renderPreview } from '../../../scripts/demo-kd-event-prep/booth-prop.js';

// GLB with unequal dimensions to catch axis conversion and uniform scale errors.
function prism(path: string): void {
  const positions = new Float32Array([
    1, 2, 3, 3, 2, 3, 3, 5, 3, 1, 5, 3,
    1, 2, 7, 3, 2, 7, 3, 5, 7, 1, 5, 7,
  ]);
  const indices = new Uint16Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
  ]);
  const binary = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const doc = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [1, 2, 3], max: [3, 5, 7] },
      { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
  });
  const json = Buffer.from(doc.padEnd(Math.ceil(doc.length / 4) * 4, ' '));
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(header.length + json.length + 8 + binary.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.write('JSON', 16);
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(binary.length);
  binaryHeader.write('BIN\0', 4);
  writeFileSync(path, Buffer.concat([header, json, binaryHeader, binary]));
}

test('missing Blender is an explicit failure', () => {
  expect(() => renderPreview('unused.glb', 800, 'unused', '/nonexistent')).toThrow('blender missing');
});

test.skipIf(!Bun.which('blender'))('the prop graph resumes without Meshy, then measures, renders and verifies a generated GLB', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kd-prop-'));
  try {
    const glb = join(dir, 'prism.glb');
    prism(glb);
    const root = join(dir, 'graph-run');
    const graph = join(import.meta.dir, 'kd-event-prep.yaml');
    const options = {
      quiet: true,
      unitContext: { parentRunId: 'test', ancestors: [], remainingSteps: policy.steps, entryNodeId: 'prop-generate' },
      deps: {
        root,
        inProcessHandlers: {
          ...createKdHandlers({} as Bag),
          ...propHandlers({ photo: 'fixture', out: dir, sizeMm: 800 }),
          'prop-generate': () => {
            writeFileSync(join(dir, 'generation.json'), JSON.stringify({ artifact: glb }));
            return { ok: true, outcome: 'ok' };
          },
        },
      },
    };
    const waiting = await runGraph(graph, options);
    expect(waiting.pending?.nodeId).toBe('prop-meshy-file');
    decideGraphApproval('kd-event-prep', waiting.runId, 'rejected', 'test', root);
    const finished = await runGraph(graph, { ...options, resumeRunId: waiting.runId });
    if (finished.status !== 'done') {
      throw new Error(finished.nodes.map(node => node.error).filter(Boolean).join('\n'));
    }
    expect(finished.path).toEqual(['prop-generate', 'prop-meshy-file', 'prop-render', 'prop-verify', 'done']);
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('No model supplied.');
    const report = JSON.parse(readFileSync(join(dir, 'booth', 'report.json'), 'utf8'));
    expect(report.bbox_m).toEqual([2, 4, 3]);
    expect(report.source_up_axis).toBe('+Y');
    expect(report.up_axis).toBe('+Z');
    expect(report.texture_count).toBe(0);
    expect(report.textures).toEqual([]);
    expect(report.floor_z_m).toBeCloseTo(0, 6);
    for (const [axis, expected] of [400, 800, 600].entries()) {
      expect(report.scaled_bbox_mm[axis]).toBeCloseTo(expected, 2);
    }
    expect(report.renders).toEqual(['angle-1.png', 'angle-2.png', 'angle-3.png']);
    for (const name of report.renders) {
      expect(readFileSync(join(dir, 'booth', name)).subarray(1, 4).toString()).toBe('PNG');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);
