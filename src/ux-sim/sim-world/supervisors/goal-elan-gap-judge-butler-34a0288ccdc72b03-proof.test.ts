import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-elan-gap-judge-butler-34a0288ccdc72b03-proof.js';

const ID = 'GOAL-ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03-PROOF';
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test(`${ID} replays 191m greens_per_hour 3 breach, offers yellow-hold-observer, moves KPI, and stops naming missing organ`, async () => {
  const scene = simWorldScenarios.find(s => s.id === ID);
  expect(scene).toBeDefined();
  for (const seed of [1, 2, 3, 4, 5]) {
    const root = mkdtempSync(join(tmpdir(), `elan-gap-jb-s${seed}-`));
    roots.push(root);
    const out = await scene!.run({ universeRoot: root, seed, recorder: { event: () => {} } } as never);
    expect(out).toEqual({ ok: true });
  }
});
