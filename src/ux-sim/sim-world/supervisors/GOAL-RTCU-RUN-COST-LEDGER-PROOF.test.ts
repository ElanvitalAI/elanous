import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgeredComputerUse, readRunCosts } from '../../../rtcu/run-cost-ledger.js';
import { simWorldScenarios } from './GOAL-RTCU-RUN-COST-LEDGER-PROOF.js';

test('registered cost scene exercises the real computer-use entry point', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-cost-proof-'));
  try {
    const scene = simWorldScenarios[0]!;
    expect(readFileSync(new URL('../../worlds/packs/supervisors/rtcu-run-cost-ledger.yaml', import.meta.url), 'utf8')).toContain(scene.id);
    const pinned = JSON.parse(readFileSync(new URL('../../worlds/expect/supervisors/rtcu-run-cost-ledger.json', import.meta.url), 'utf8'));
    expect(pinned.entries[`supervisors/${scene.id}`].expect).toBe('green');
    expect(await scene.run({ universeRoot: root, scenarioId: scene.id, world: 'supervisors', recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('thrown runs retain their cost; retry attempts are not silently overwritten', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-cost-error-'));
  let clock = 0;
  try {
    const provider = ledgeredComputerUse(async () => { clock += 7; throw Error('stopped'); },
      { now: () => clock });
    const context = { stateRoot: root, graphId: 'proof', runId: 'retry', nodeId: 'screen', outputs: {}, input: {} };
    await expect(provider(context)).rejects.toThrow('stopped');
    await expect(provider(context)).rejects.toThrow('stopped');
    const rows = readRunCosts(root);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ outcome: 'failed', elapsedMs: 7, tokens: null, usageStatus: 'unknown' });
    expect(rows[0]!.attemptId).not.toBe(rows[1]!.attemptId);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
