import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './m5-tc-ux-organ-units-done.js';

test('TC/UX backlog completion through the live coordinator entry point', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-ux-units-'));
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/m5-tc-ux-organ-units-done.json'), 'utf8'));
    expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
