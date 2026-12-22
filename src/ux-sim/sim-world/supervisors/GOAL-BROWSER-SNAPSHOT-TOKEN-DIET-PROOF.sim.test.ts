import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-SNAPSHOT-TOKEN-DIET-PROOF.js';

test('snapshot token diet through the real desktop action entry point', async () => {
  const root = join(import.meta.dir, '../../worlds');
  const expected = JSON.parse(readFileSync(join(root, 'expect/supervisors/goal-browser-snapshot-token-diet-proof.json'), 'utf8'));
  expect(expected.entries['supervisors/GOAL-BROWSER-SNAPSHOT-TOKEN-DIET-PROOF'].expect).toBe('green');
  expect(readFileSync(join(root, 'packs/supervisors/goal-browser-snapshot-token-diet-proof.yaml'), 'utf8')).toContain('id: GOAL-BROWSER-SNAPSHOT-TOKEN-DIET-PROOF');
  const universeRoot = mkdtempSync(join(tmpdir(), 'snapshot-diet-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: true });
    const tokens = events.find(event => event.name === 'browser.snapshot.tokens')!.data;
    console.log(JSON.stringify(tokens));
    expect(tokens).toMatchObject({ median: { before: 636, after: 14 } });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
