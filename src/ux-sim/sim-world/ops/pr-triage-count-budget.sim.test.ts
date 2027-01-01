import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

// The pack holds four scenes: PR-TRIAGE-COUNT-BUDGET, PR-TRIAGE-RAW-EDIT, PR-TRIAGE-COUNT-FINISHES and READY-PRS-GET-THEIR-TURN. Its own lower-case name runs them all on every host; the upper-case
// name is the pack on a Mac disk and one scene on Linux.
test('SimKit ops/PR-TRIAGE-COUNT-BUDGET is green — the count asks only what changed and goes on where it stopped', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-triage-budget-')); dirs.push(parent);
  const r = await runSimKit({ ref: 'ops/pr-triage-count-budget', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
  expect(r.receipt.why).toEqual([]);
  expect(r.receipt.verdict).toBe('green');
  expect(r.receipt.totals).toMatchObject({ runs: 4, pass: 4, failures: 0 });
}, 60_000);
