import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadCellDoorPolicy, sceneAt, sceneRegistry } from './index.js';

test('the cell registry retains healthy scenes and names both broken registrations', () => {
  const repo = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'cell-scene-row-'));
  const policy = loadCellDoorPolicy(resolve(import.meta.dir, '../../..'));
  const dir = join(repo, policy.sceneRegistry, 'packs/supervisors');
  const pack = (id: string) => `schema: 1\nworld: supervisors\nscenarios: [{id: ${id}, module: src/ux-sim/sim-world/supervisors/scene.ts}]\n`;
  try {
    mkdirSync(dir, { recursive: true });
    for (const [name, id] of [['first.yaml', 'DUP'], ['second.yaml', 'DUP'], ['good.yaml', 'GOOD']]) writeFileSync(join(dir, name!), pack(id!));
    const rows = sceneRegistry(repo, policy);
    expect(sceneAt(rows, 'supervisors', 'GOOD')).toBeDefined();
    expect(sceneAt(rows, 'supervisors', 'DUP')?.problem).toContain('first.yaml');
    expect(sceneAt(rows, 'supervisors', 'DUP')?.problem).toContain('second.yaml');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
