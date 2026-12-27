import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './TEST-PLAYBOOKS-PAGE.js';

const root = join(import.meta.dir, '../../../..');

test('TEST-PLAYBOOKS-PAGE has a green two-seed scene and the expected pack rows', async () => {
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/TEST-PLAYBOOKS-PAGE.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/TEST-PLAYBOOKS-PAGE.json'), 'utf8')) as { entries: Record<string, { expect?: string; greenSince?: string }> };
  expect(pack).toContain('id: TEST-PB-C1');
  expect(pack).toContain('id: TEST-PB-C2');
  for (const id of ['TEST-PB-C1', 'TEST-PB-C2']) {
    expect(expected.entries[`desktop/${id}`]?.expect).toBe('green');
    expect(expected.entries[`desktop/${id}`]?.greenSince).toBeTruthy();
  }
  const universeRoot = mkdtempSync(join(tmpdir(), 'test-playbooks-page-'));
  try {
    for (const [index, scenario] of simWorldScenarios.entries()) {
      const events: unknown[] = [];
      const outcome = await scenario.run({ universeRoot, seed: 12_027 + index, readProduct: (path: string) => readFileSync(join(root, path), 'utf8'), recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(outcome).toEqual({ ok: true });
      expect(events).toHaveLength(1);
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
