import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, recordFailure, sweepFailures } from './index.js';

const now = Date.parse('2026-12-21T00:00:00Z');

test('instance-only QUICK and pending proof remain open through repeated real inbox sweeps', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incomplete-quick-'));
  try {
    const pending = recordFailure('gate host down', { kind: 'test', evidence: '{"state":"failed","host":null}' }, root, now);
    const fresh = recordFailure('gate host unavailable', { kind: 'test', evidence: '{"state":"failed","host":null}' }, root, now);
    const old = failures(root).find(row => row.id === pending)!;
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...old, pendingProof: 'test green' }) + '\n');
    let actions = 0;
    const helpers = { brain: async () => 'P0 quick-win QUICK', act: async () => { actions++; return 'test green'; }, register() {} };
    await sweepFailures(root, now, helpers);
    await sweepFailures(root, now + 60_000, helpers);
    const rows = failures(root);
    expect(rows.find(row => row.id === pending)).toMatchObject({ status: 'fixing', pendingProof: 'test green', decision: 'No failure detail: the evidence only names the instance. Report again with the error text or a log line.' });
    expect(rows.find(row => row.id === fresh)?.closed).toBeUndefined();
    expect(rows.find(row => row.id === pending)?.closed).toBeUndefined();
    expect(actions).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('QUICK with a cause still runs and closes with its receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'complete-quick-'));
  try {
    const id = recordFailure('gate host down', { kind: 'test', evidence: '{"error":"connection refused"}' }, root, now);
    let actions = 0;
    await sweepFailures(root, now, { brain: async () => 'P0 quick-win QUICK', act: async () => { actions++; return 'test green'; }, register() {} });
    expect(actions).toBe(1);
    expect(failures(root).find(row => row.id === id)).toMatchObject({ status: 'closed', proof: 'test green' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
