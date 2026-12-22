import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('recipe@1 replays every kind and refuses legacy formats at the live readers', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'recipe-kinds-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-BROWSER-RECIPE-KIND-UNIFY-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.scenes).toEqual(['GOAL-BROWSER-RECIPE-KIND-UNIFY-PROOF']);
    expect({ verdict: result.receipt.verdict, why: result.receipt.why }).toEqual({ verdict: 'green', why: [] });
  } finally { await rm(parent, { recursive: true, force: true }); }
}, 30_000);
