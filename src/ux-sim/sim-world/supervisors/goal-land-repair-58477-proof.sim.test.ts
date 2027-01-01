import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-58477-proof.js';
import type { SimWorldScenarioContext } from '../types.js';
import { writeFileSync } from 'node:fs';
import { delimiter } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('PR 58477 ratchet and simulated landing admission', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR!, 'land-58477-test-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test('receipt scene runs without cloning the checkout', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR!, 'land-58477-no-clone-'));
  const oldPath = process.env.PATH;
  const git = Bun.which('git');
  if (!git) throw new Error('git is required for the synthetic PR fixture');
  try {
    // The wrapper permits the synthetic repository but makes any clone fail.
    writeFileSync(join(root, 'git'), `#!/bin/sh\nif [ "$1" = clone ]; then exit 73; fi\nexec '${git.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
    process.env.PATH = root + delimiter + (oldPath ?? '');
    const result = await runSimKit({ ref: 'ops/REAL-ROAD-UPDATE-ALL-RETIRED-OP-SEAT-BATON', seeds: [1], engine: 'both', isolate: 'inline', parent: join(root, 'runs') });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.runs[0]?.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    rmSync(root, { recursive: true, force: true });
  }
// source: #58477 — bounds the nested real SimKit run on a busy test host.
}, 180_000);
