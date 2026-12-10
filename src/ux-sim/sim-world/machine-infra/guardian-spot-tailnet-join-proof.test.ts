import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './guardian-spot-tailnet-join-proof.js';

const ID = 'GUARDIAN-SPOT-TAILNET-JOIN-PROOF';
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test(`${ID} removes 68 retired spot hosts despite active vm: siblings across seeds 1..5`, async () => {
  const scene = simWorldScenarios.find(s => s.id === ID);
  expect(scene).toBeDefined();
  for (const seed of [1, 2, 3, 4, 5]) {
    const root = mkdtempSync(join(tmpdir(), `spot-join-s${seed}-`));
    roots.push(root);
    const outcome = await scene!.run({ universeRoot: root, seed, recorder: { event: () => {} } } as never);
    expect(outcome).toEqual({ ok: true });
  }
});
