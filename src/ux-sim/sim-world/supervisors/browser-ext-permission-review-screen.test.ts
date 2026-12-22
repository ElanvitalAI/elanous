import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-EXT-PERMISSION-REVIEW-SCREEN-PROOF.js';

test('extension permission review: confirmation, cancellation and dialog failure at the real installer', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'extension-review-'));
  const events: unknown[] = [];
  try {
    const scenario = simWorldScenarios[0]!;
    const base = join(import.meta.dir, '../../worlds');
    expect(readFileSync(join(base, 'packs/supervisors/goal-browser-ext-permission-review-screen-proof.yaml'), 'utf8')).toContain(scenario.id);
    const pinned = JSON.parse(readFileSync(join(base, 'expect/supervisors/goal-browser-ext-permission-review-screen-proof.json'), 'utf8'));
    expect(pinned.entries[`supervisors/${scenario.id}`].expect).toBe('green');
    expect(await scenario.run({ universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never)).toEqual({ ok: true });
    expect(events).toEqual([
      { decision: 'confirm', dialogs: 1, loaded: 1, saved: 1 },
      { decision: 'cancel', dialogs: 1, loaded: 0, saved: 0 },
      { decision: 'error', dialogs: 1, loaded: 0, saved: 0 },
    ]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
