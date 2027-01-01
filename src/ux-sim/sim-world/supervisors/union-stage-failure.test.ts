import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captainWithFailedStage } from './union-pattern-teammates.js';
import type { runObservedUnion } from '../../../kit/elan-organ/union-stage.js';
import type { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';

type RunnerId = Parameters<typeof runUnionImplementation>[4];
type ObservedId = Parameters<typeof runObservedUnion>[4];
const runIdTypesMatch: [RunnerId] extends [ObservedId] ? [ObservedId] extends [RunnerId] ? true : false : false = true;
test('observed union preserves the underlying runner run ID type', () => {
  expect(runIdTypesMatch).toBe(true);
});

// A caller may supply a non-UUID run ID, just as it can to the underlying runner.
const acceptsStringRunId: string extends NonNullable<Parameters<typeof runObservedUnion>[4]> ? true : false = true;
test('observed union accepts arbitrary string run IDs', () => {
  expect(acceptsStringRunId).toBe(true);
});

test('CLI preserves the non-UUID run ID through the runner and receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-string-run-id-'));
  try {
    const { result } = await captainWithFailedStage(root);
    const receipt = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim());
    expect((result as { runId?: string }).runId).toBe('stage-failure');
    expect(receipt.runId).toBe('stage-failure');
    expect(receipt.status).toBe('PASS');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stage recording failure does not change the captain union outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-stage-failure-'));
  try {
    const result = await captainWithFailedStage(root);
    expect(result.result.ok, JSON.stringify(result)).toBe(true);
    expect(result.starts).toBe(6);
    expect(result.prs).toBe(1);
    expect(result.leases).toBe(0);
    expect((result.result as { stageWarning?: string }).stageWarning).toBe('Stage recording failed: Error: synthetic stage storage unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
