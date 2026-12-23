import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SimKit supervisors/MAIN-RED-WAVE-660 is green — PR #50712 review fixes hold end-to-end', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-main-red-wave-660-')); dirs.push(parent);
  const r = await runSimKit({ ref: 'supervisors/MAIN-RED-WAVE-660', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
  expect(r.receipt.why).toEqual([]);
  expect(r.receipt.verdict).toBe('green');
  expect(r.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 60_000);
