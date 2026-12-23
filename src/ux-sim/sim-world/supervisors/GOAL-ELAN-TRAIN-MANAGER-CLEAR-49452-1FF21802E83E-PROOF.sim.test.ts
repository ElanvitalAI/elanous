import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const ID = 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49452-1FF21802E83E-PROOF';

test(`supervisors/${ID} yields a green SimKit receipt`, async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${ID}.yaml`), 'utf8')).toContain(`id: ${ID}`);
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${ID}.json`), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(doc.entries?.[`supervisors/${ID}`]?.expect).toBe('green');

  const parent = mkdtempSync(join(tmpdir(), 'simkit-clear-49452-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: `supervisors/${ID}`, seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({
      graphStatus, verdict: receipt.verdict, events: receipt.events,
      diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []),
    }).toMatchObject({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual([ID]);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
