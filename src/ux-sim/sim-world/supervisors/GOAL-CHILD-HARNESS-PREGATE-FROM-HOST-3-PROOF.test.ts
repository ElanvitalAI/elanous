import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const proof = 'GOAL-CHILD-HARNESS-PREGATE-FROM-HOST-3-PROOF';

test(proof, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'pregate-restart-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors', only: proof, engine: 'graph', seed: 1,
      stateRoot, runId: 'pregate-restart', isolate: 'inline', expectBaseFile: null,
    });
    expect(summary.scenarios).toHaveLength(1);
    const row = summary.scenarios[0]!;
    expect(row).toMatchObject({ scenario: proof, actual: 'pass', verdict: 'pass' });
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const failed = events.find(event => event.data?.kind === 'ledger-write-failure')?.data;
    expect(failed).toMatchObject({ gateStatus: 'RECEIPT_SYNC_RED', prDraftAfter: true, greenReceiptExists: false, preservedAfterFailure: true });
    expect(events.find(event => event.kind === 'child-host-restart')?.data).toMatchObject({
      receiptHead: failed.head, receiptPr: failed.pr, receiptHost: failed.host, receiptSha256Matches: true,
      preserved: true, locked: false, prDraftAfter: false, exitCode: 0,
    });
    expect(events.some(event => event.kind === 'kernel.scene-children-reaped' && event.data.when === 'scene-end')).toBe(false);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
