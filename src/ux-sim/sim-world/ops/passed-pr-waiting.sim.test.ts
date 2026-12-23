import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SimKit ops/PASSED-PR-WAITING is green — every passed PR that still waits is listed with one word', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-passed-waiting-')); dirs.push(parent);
  const r = await runSimKit({ ref: 'ops/PASSED-PR-WAITING', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
  expect(r.receipt.why).toEqual([]);
  expect(r.receipt.verdict).toBe('green');
  expect(r.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 60_000);
