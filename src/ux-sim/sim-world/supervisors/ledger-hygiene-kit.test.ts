// LEDGER-HYGIENE-KIT-1 — the policy YAML is present and the shared compact job is not.
// Done-when: bun test records RED because the shared compact job is unimplemented.
// The job itself is LEDGER-HYGIENE-KIT-2 (src/kit/resource-facts/ledger-hygiene.ts).
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const repo = join(import.meta.dir, '../../../..');
const policyPath = join(repo, 'graphs/policies/ledger-hygiene-kit.yaml');
const compactJobPath = join(repo, 'src/kit/resource-facts/ledger-hygiene.ts');

interface LedgerPolicy {
  schema: number;
  cell: string;
  retain_hours: number;
  min_bytes: number;
  wal: string;
  writer_door: string;
  size_facts: string[];
  compact_job: string;
}

function readPolicy(): LedgerPolicy {
  const doc = parse(readFileSync(policyPath, 'utf8')) as LedgerPolicy;
  return doc;
}

test('LEDGER-HYGIENE-KIT-1 declares retention, compact, WAL, the writer door, and size facts', () => {
  expect(existsSync(policyPath)).toBe(true);
  const policy = readPolicy();
  expect(policy.schema).toBe(1);
  expect(policy.cell).toBe('LEDGER-HYGIENE-KIT-1');
  expect(policy.retain_hours).toBe(26); // 출처: graphs/policies/ledger-hygiene-kit.yaml retain_hours
  expect(policy.min_bytes).toBe(33554432); // 출처: graphs/policies/ledger-hygiene-kit.yaml min_bytes
  expect(policy.wal).toBe('required');
  expect(policy.writer_door).toBe('ledger-append');
  expect(policy.size_facts).toEqual(['bytes', 'rows']);
  expect(policy.compact_job).toBe('unimplemented');
});

test('LEDGER-HYGIENE-KIT-1 records RED because the shared compact job is unimplemented', () => {
  const policy = readPolicy();
  const jobPresent = existsSync(compactJobPath);
  const red = !jobPresent || policy.compact_job !== 'implemented';
  const record = {
    cell: 'LEDGER-HYGIENE-KIT-1',
    kind: 'shared-compact-job-missing',
    red,
    why: jobPresent
      ? `policy compact_job=${policy.compact_job}`
      : 'src/kit/resource-facts/ledger-hygiene.ts is not implemented',
  };
  expect(record).toEqual({
    cell: 'LEDGER-HYGIENE-KIT-1',
    kind: 'shared-compact-job-missing',
    red: true,
    why: 'src/kit/resource-facts/ledger-hygiene.ts is not implemented',
  });
  expect(jobPresent).toBe(false);
});
