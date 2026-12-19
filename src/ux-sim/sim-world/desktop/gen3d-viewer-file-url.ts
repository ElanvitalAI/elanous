// GEN3D-VIEWER-FILE-URL — file:// viewer.html loads an embedded GLB, points an oversized GLB
// at a local static server, and states why when the GLB is missing.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { propPolicy } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { renderGen3dViewer, writeGen3dViewer } from '../../../../apps/desktop/src/booth-studio/gen3d-file-viewer.js';
import type { SimWorldScenario } from '../types.js';

function triangleGlb(): Buffer {
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }],
  });
  const padded = json.padEnd(Math.ceil(json.length / 4) * 4);
  const positions = Buffer.alloc(36);
  positions.writeFloatLE(0, 0); positions.writeFloatLE(0, 4); positions.writeFloatLE(0, 8);
  positions.writeFloatLE(1, 12); positions.writeFloatLE(0, 16); positions.writeFloatLE(0, 20);
  positions.writeFloatLE(0, 24); positions.writeFloatLE(1, 28); positions.writeFloatLE(0, 32);
  const total = 28 + padded.length + positions.length;
  const glb = Buffer.alloc(total);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(total, 8);
  glb.writeUInt32LE(padded.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  glb.write(padded, 20, 'utf8');
  glb.writeUInt32LE(positions.length, 20 + padded.length);
  glb.writeUInt32LE(0x004e4942, 24 + padded.length);
  positions.copy(glb, 28 + padded.length);
  return glb;
}

type Check = (name: string, actual: unknown, expected: unknown) => void;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GEN3D-VIEWER-FILE-URL',
    title: 'file:// viewer.html embeds a GLB, or names the local door / the missing file',
    async run(ctx) {
      const failures: string[] = [];
      const check: Check = (name, actual, expected) => {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      };
      const glb = triangleGlb();
      const embedded = renderGen3dViewer({ name: 'practice.glb', bytes: glb });
      check('embedded kind', embedded.kind, 'embedded');
      check('data uri present', embedded.kind === 'embedded' && embedded.html.includes(`data:model/gltf-binary;base64,${glb.toString('base64')}`), true);
      check('load hook', embedded.html.includes("addEventListener('load'"), true);
      check('no sibling fetch', embedded.html.includes('fetch(') || embedded.html.includes('XMLHttpRequest') || embedded.html.includes('src="practice.glb"'), false);

      const huge = Buffer.alloc(propPolicy.maxBytes + 1, 0);
      huge.writeUInt32LE(0x46546c67, 0);
      const over = renderGen3dViewer({ name: 'practice.glb', bytes: huge });
      check('over cap', over.kind, 'local-door');
      check('local door words', over.html.includes('local static server'), true);
      check('over cap not embedded', over.html.includes('data:model/gltf-binary;base64,'), false);

      const missing = renderGen3dViewer({ name: 'practice.glb', bytes: null });
      check('missing kind', missing.kind, 'missing');
      check('missing reason', missing.html.includes('data-viewer-reason="no-glb"'), true);
      check('missing not blank', missing.html.includes('<body></body>'), false);

      const dir = mkdtempSync(join(tmpdir(), 'gen3d-viewer-'));
      try {
        writeFileSync(join(dir, 'practice.glb'), glb);
        const written = writeGen3dViewer(dir, 'practice.glb');
        const onDisk = readFileSync(join(dir, 'viewer.html'), 'utf8');
        check('wrote viewer', written.kind === 'embedded' && onDisk === written.html, true);
        const absent = writeGen3dViewer(dir, 'gone.glb');
        check('wrote missing reason', absent.kind, 'missing');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return failures.length ? { ok: false, diff: failures.join('\\n') } : { ok: true };
    },
  },
];
