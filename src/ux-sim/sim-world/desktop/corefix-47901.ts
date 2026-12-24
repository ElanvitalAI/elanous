import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gen3d } from '../../../kit/studio-mcp/commands/gen3d.js';
import policy from '../../../../graphs/policies/booth-studio-gen3d.yaml';
import type { SimWorldScenario } from '../types.js';

function triangle(): Buffer {
  const json = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }], bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }] });
  const chunk = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const glb = Buffer.alloc(28 + chunk.length + 36);
  glb.write('glTF'); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(chunk.length, 12); glb.write('JSON', 16); chunk.copy(glb, 20);
  glb.writeUInt32LE(36, 20 + chunk.length); glb.write('BIN\0', 24 + chunk.length);
  glb.writeFloatLE(1, 28 + chunk.length + 12); glb.writeFloatLE(1, 28 + chunk.length + 28);
  return glb;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47901',
  title: 'The shipped gen3d command writes a file URL viewer beside its GLB',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'corefix-47901-'));
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (actual !== expected) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    try {
      const glb = triangle();
      const result = await gen3d.run({ cwd: dir, runner: { run: async () => ({ glb, engine: 'meshy', source: 'seat' }) } }, { prompt: 'a stool' });
      const path = typeof result.glb_path === 'string' ? result.glb_path : '';
      const viewer = path ? join(dirname(path), 'viewer.html') : join(dir, 'viewer.html');
      const html = existsSync(viewer) ? readFileSync(viewer, 'utf8') : '';
      const embedded = html.includes(`data:model/gltf-binary;base64,${glb.toString('base64')}`);
      check('C1 viewer contains the generated GLB', embedded, true);
      check('E1 ordinary valid GLB produces a viewer', !!path && existsSync(path) && embedded, true);
      check('U1 shipped gen3d writes viewer beside its GLB', !!path && existsSync(viewer), true);
      const size = Math.ceil((policy.props.max_glb_mb * 1_000_000 + 1) / 4) * 4;
      const large = Buffer.alloc(size); glb.copy(large); large.writeUInt32LE(size, 8);
      const binHeader = 20 + large.readUInt32LE(12); large.writeUInt32LE(size - binHeader - 8, binHeader);
      const largeResult = await gen3d.run({ cwd: dir, runner: { run: async () => ({ glb: large, engine: 'meshy', source: 'seat' }) } }, { prompt: 'a large stool', out_dir: 'large' });
      const largePath = typeof largeResult.glb_path === 'string' ? largeResult.glb_path : '';
      const largeViewer = largePath ? join(dirname(largePath), 'viewer.html') : '';
      const largeHtml = largeViewer && existsSync(largeViewer) ? readFileSync(largeViewer, 'utf8') : '';
      check('E1 over-cap GLB explains local static server', largeHtml.includes('data-viewer-reason="over-cap"') && largeHtml.includes('local static server'), true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
