import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { asksDoctorOverAThread } from './subagent-no-stall.js';

for (const only of ['SUBAGENT-NO-STALL', 'SUBAGENT-NO-STALL-THREAD-DIES', 'SUBAGENT-NO-STALL-PUSH-REPAIR', 'SUBAGENT-NO-STALL-LATE-COLLECT']) test(`${only} passes in both SimKit engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'no-stall-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only, stateRoot, runId: 'no-stall', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict), JSON.stringify(result.scenarios).slice(0, 3000)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);

test('a body on a thread asks the doctor under its goal, and its session gets the answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asks-doctor-'));
  try { expect(await asksDoctorOverAThread(root)).toEqual({ ok: true }); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
