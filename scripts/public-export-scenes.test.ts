import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { selectExportFiles, type ExportConfig } from './public-export.js';

const config: ExportConfig = { include: ['src/**'], exclude: ['src/private/**'], replace: {} };

test('transitively private scenes remove both test conventions and their pack and expectation', () => {
  const root = mkdtempSync(join(tmpdir(), 'export-scenes-'));
  const files: Record<string, string> = {
    'src/private/secret.ts': 'export const secret = 1;',
    'src/ux-sim/sim-world/release/helper.fixture.ts': "export { secret } from '../../../private/secret.js';",
    'src/ux-sim/sim-world/release/hidden.ts': "export { secret } from './helper.fixture.js';",
    'src/ux-sim/sim-world/release/hidden.test.ts': 'export {};',
    'src/ux-sim/sim-world/release/hidden.sim.test.ts': 'export {};',
    'src/ux-sim/worlds/packs/release/hidden.yaml': '',
    'src/ux-sim/worlds/expect/release/hidden.json': '{}',
    'src/ux-sim/sim-world/release/public.ts': 'export const ok = true;',
    'src/ux-sim/sim-world/release/public.test.ts': 'export {};',
    'src/ux-sim/worlds/packs/release/public.yaml': '',
    'src/ux-sim/worlds/expect/release/public.json': '{}',
  };
  try {
    for (const [file, text] of Object.entries(files)) { const path = join(root, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
    const tracked = Object.keys(files);
    const selected = selectExportFiles(tracked, config, root);
    expect(selected.filter(file => file.includes('/hidden.'))).toEqual([]);
    expect(selected.filter(file => file.includes('/public.'))).toHaveLength(4);
    expect(selectExportFiles(tracked, config)).toContain('src/ux-sim/sim-world/release/hidden.test.ts');
    const explicit = 'src/ux-sim/sim-world/release/hidden.test.ts';
    expect(selectExportFiles(tracked, { ...config, include: [...config.include, explicit] }, root)).toContain(explicit);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
