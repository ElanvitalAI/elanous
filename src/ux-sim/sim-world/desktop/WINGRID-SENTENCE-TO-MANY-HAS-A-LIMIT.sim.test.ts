import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { runSimWorlds } from '../kernel.js';

const id = 'WINGRID-SENTENCE-TO-MANY-HAS-A-LIMIT';
test('removing the desktop registration makes the scene unresolvable', () => {
  const packRoot = mkdtempSync(join(tmpdir(), 'wingrid-pack-'));
  try {
    const source = 'src/ux-sim/worlds';
    mkdirSync(join(packRoot, 'packs'), { recursive: true });
    cpSync(join(source, 'packs', 'desktop'), join(packRoot, 'packs', 'desktop'), { recursive: true });
    for (const file of ['sim-world-desktop.yaml', 'simkit-aliases.json']) {
      if (existsSync(join(source, file))) cpSync(join(source, file), join(packRoot, file));
    }
    expect(resolveSimKitPackRef(`desktop/${id}`, { packRoot }).scenes).toEqual([id]);
    rmSync(join(packRoot, 'packs', 'desktop', 'wingrid-sentence-to-many-has-a-limit.yaml'));
    expect(() => resolveSimKitPackRef(`desktop/${id}`, { packRoot })).toThrow(`simkit: desktop has no pack shard or scene named ${id}`);
  } finally { rmSync(packRoot, { recursive: true, force: true }); }
});
test('registered desktop bounded stop scene is green', async () => {
  expect(resolveSimKitPackRef(`desktop/${id}`).scenes).toEqual([id]);
  const expectRow = JSON.parse(readFileSync('src/ux-sim/worlds/expect/desktop/wingrid-sentence-to-many-has-a-limit.json', 'utf8'));
  expect(expectRow.entries[`desktop/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'wingrid-bounded-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'bounded', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
