import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendGoalContract, readReceiptRows } from './index.js';

const document = `## CONTRACT
\`\`\`yaml
contract: goal-contract@1
goal: goal-one
core:
  - id: C1
    claim: same chain
    security4: none
    proof: { kind: test, ref: test/example.test.ts, status: exists }
edges: []
edges_none_reason: none
\`\`\`
`;

test('binds a real contract once and retains the original document', () => {
  const root = mkdtempSync(join(tmpdir(), 'contract-binding-'));
  try {
    const ledger = join(root, 'receipts.jsonl');
    const input = { document, pr: 17, odi: 'a'.repeat(40), head: 'first' };
    expect(appendGoalContract(ledger, input)).toBe(true);
    expect(appendGoalContract(ledger, { ...input, head: 'second' })).toBe(false);
    const rows = readReceiptRows<Record<string, unknown>>(ledger);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'contract', goal: 'goal-one', pr: 17, odi: input.odi, head: 'first', core: ['C1'], edges: [], id: 'contract:aaaaaaaa:1' });
    expect(rows[0]!.contract_sha).toMatch(/^[a-f0-9]{8}$/);
    expect(input.document).toBe(document);
    expect(appendGoalContract(ledger, { ...input, document: 'no contract' })).toBe(false);
    expect(readReceiptRows(ledger)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
