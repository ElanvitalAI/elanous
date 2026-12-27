import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ButlerPorts, ButlerView } from '../../judge-butler/body.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import { decideReady } from './flow.js';

test('the queue entry does not sign when facts or a matching receipt are unknown', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-queue-unknown-'));
  try {
    const head = 'a'.repeat(40);
    const request = { cell: 'CELL-A', demand: 1, event: { kind: 'ledger' as const, pr: 50101 } };
    const row = { id: 'CELL-A', status: 'yellow' as const, evidence: '#50101 merged' };
    let writes = 0;
    let pending = false;
    const ports = {
      pendingFacts: () => pending,
      cellReviewContext: { undoRoot: () => root },
      sign: () => { writes++; },
    } as unknown as ButlerPorts;
    const facts = new Map<number, PrFacts>();
    const view = { cells: [row], prFacts: facts } as unknown as ButlerView;
    expect(await decideReady(request, view, ports)).toBeUndefined();
    facts.set(50101, { pr: 50101, merged: false, landedHead: head, receipt: null, files: null, securityFindings: [], binding: null });
    expect(await decideReady(request, view, ports)).toBeUndefined();
    facts.set(50101, { pr: 50101, merged: true, landedHead: null, receipt: null, files: null, securityFindings: [], binding: null });
    expect(await decideReady(request, view, ports)).toBeUndefined();
    facts.set(50101, { pr: 50101, merged: true, landedHead: head, receipt: null, files: null, securityFindings: [], binding: null });
    expect(await decideReady(request, view, ports)).toBeUndefined();
    const receipt = { head: 'b'.repeat(40), dir: 'PREGATE-GREEN/50101-test', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 };
    facts.set(50101, { pr: 50101, merged: true, landedHead: head, receipt, files: null, securityFindings: [], binding: null });
    expect(await decideReady(request, view, ports)).toBeUndefined();
    facts.set(50101, { pr: 50101, merged: true, landedHead: head, receipt: { ...receipt, head }, files: null, securityFindings: [], binding: null });
    pending = true;
    expect(await decideReady(request, view, ports)).toBeUndefined();
    expect(writes).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the queue entry does not sign a merged PR without a matching receipt', async () => {
  const head = 'c'.repeat(40);
  const request = { cell: 'CELL-B', demand: 1, event: { kind: 'facts' as const, pr: 50102 } };
  const row = { id: 'CELL-B', status: 'yellow' as const, evidence: '#50102 merged' };
  const ports = { merged: new Set([50102]) } as unknown as ButlerPorts;
  const facts = new Map<number, PrFacts>([[50102, {
    pr: 50102, merged: true, landedHead: head, receipt: null, files: null, securityFindings: [], binding: null,
  }]]);
  const view = { cells: [row], prFacts: facts } as unknown as ButlerView;

  expect(await decideReady(request, view, ports)).toBeUndefined();
});
