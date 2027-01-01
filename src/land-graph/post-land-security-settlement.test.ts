import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLedger, readLedger, tickLand, type LandDeps } from './land-graph.js';
import { loadSecurityReviewPolicy } from './security-review-policy.js';
import { DEFAULT_SECURITY_FU_POLICY } from './post-land-security-fu.js';
import { postLandSettlement, runSettlementPass, type SettlementFacts } from './post-land-security-settlement.js';

const head = 'a'.repeat(40);
const facts: SettlementFacts = { pr: 42, head, landed: true, files: ['src/ordinary.ts'], findings: [], diffRead: { pr: 42, head, diff: 'base..head' } };
const decide = (patch: Partial<SettlementFacts>) => postLandSettlement({ ...facts, ...patch }, DEFAULT_SECURITY_FU_POLICY.weights);

test('post-land settlement requires an exact-head diff receipt for a clean score', () => {
  expect(decide({})).toEqual({ security4: 'none', reason: `post-land scorer read the diff of #42@${head}: no security-4 path, no finding, score 0` });
  expect(decide({ diffRead: null })).toBeNull();
  expect(decide({ diffRead: { pr: 42, head: 'b'.repeat(40), diff: 'base..head' } })).toBeNull();
  expect(decide({ files: null })).toBeNull();
  expect(decide({ findings: null })).toBeNull();
  expect(decide({ landed: false })).toBeNull();
});

test('the scorer uses security path and finding classes, never title words or unclassified findings', () => {
  expect(decide({ files: ['src/auth/session.ts'], diffRead: null })?.security4).toBe('authz');
  expect(decide({ findings: ['secret-leak: token'] })?.security4).toBe('secret');
  expect(decide({ findings: ['unclassified finding'] })).toBeNull();
});

test('settlement pass caps examinations, rotates retries and skips completed heads', async () => {
  const rows: any[] = [];
  for (const pr of [1, 2, 3]) for (const event of ['landed', 'post-land-reviewed']) rows.push({ pr, head, event, mode: 'live' });
  let boards = 0; const seen: number[] = []; let expired = false;
  const input = {
    rows, limit: 2, overBudget: () => expired, // source: #64550
    board: () => { boards++; return { version: 'v', items: new Map() }; },
    landed: async (n: number) => { seen.push(n); return { number: n, head, state: 'MERGED', title: '', body: '', files: ['src/list.ts'] } as any; },
    review: (n: number) => n === 1 ? null : { securityFindings: [], diffRead: { pr: n, head, diff: 'diff' } },
    weights: DEFAULT_SECURITY_FU_POLICY.weights, write: () => {}, record: () => {},
    mark: (pr: number, h: string, event: string) => rows.push({ pr, head: h, event, mode: 'live' }),
  };
  await runSettlementPass(input);
  expect(boards).toBe(1);
  expect(seen).toEqual([1, 2]);
  await runSettlementPass(input);
  expect(seen).toEqual([1, 2, 3, 1]);
  expired = true;
  await runSettlementPass(input);
  expect(boards).toBe(2);
  expect(seen).toEqual([1, 2, 3, 1]);
});

test('a failed board or write remains retryable and a new head is distinct', async () => {
  const rows: any[] = ['landed', 'post-land-reviewed'].map(event => ({ pr: 42, head, event, mode: 'live' }));
  const cell: any = { id: 'CELL-TEST', status: 'yellow', contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'The result is kept', security4: 'unknown' }], edges: [], universe: [] } };
  let boardFails = true, writeFails = true, writes = 0;
  const errors: string[] = [];
  const input = {
    rows, limit: 5, overBudget: () => false, // source: #64550
    board: () => { if (boardFails) throw new Error('board'); return { version: 'v', items: new Map([[cell.id, cell]]) }; },
    landed: async () => ({ number: 42, head, state: 'MERGED', title: '', body: '칸: CELL-TEST', files: ['src/list.ts'] } as any),
    review: () => ({ securityFindings: [], diffRead: { pr: 42, head, diff: 'diff' } }),
    weights: DEFAULT_SECURITY_FU_POLICY.weights,
    write: (_v: string, _c: any, contract: any) => { if (writeFails) throw new Error('write'); writes++; cell.contract = contract; },
    record: (message: string) => errors.push(message),
    mark: (pr: number, h: string, event: string) => rows.push({ pr, head: h, event, mode: 'live' }),
  };
  await runSettlementPass(input);
  expect(rows.some(r => r.event === 'post-land-settlement-done')).toBe(false);
  boardFails = false;
  await runSettlementPass(input);
  expect(cell.contract.core[0].security4).toBe('unknown');
  expect(rows.some(r => r.event === 'post-land-settlement-done')).toBe(false);
  writeFails = false;
  await runSettlementPass(input);
  expect(cell.contract.core[0].security4).toBe('none');
  expect(writes).toBe(1);
  await runSettlementPass(input);
  expect(writes).toBe(1);
  expect(errors.length).toBe(2);
  const otherHead = 'b'.repeat(40);
  rows.push(...['landed', 'post-land-reviewed'].map(event => ({ pr: 42, head: otherHead, event, mode: 'live' })));
  await runSettlementPass(input);
  expect(rows.some(r => r.head === otherHead && r.event === 'post-land-settlement-attempt')).toBe(true);
  expect(rows.some(r => r.head === otherHead && r.event === 'post-land-settlement-done')).toBe(false);
});

test('live ticks settle a scored landing once through the checklist door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'settle-tick-'));
  try {
    const now = new Date('2026-12-13T05:00:00Z');
    const cell: any = { id: 'CELL-TICK', status: 'yellow', contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'The result is kept', security4: 'unknown' }], edges: [], universe: [] } };
    for (const event of ['landed', 'noticed', 'post-land-reviewed'] as const) appendLedger(root, { at: now.toISOString(), mode: 'live', pr: 42, head, event });
    const pr: any = { number: 42, head, base: 'main', draft: false, state: 'MERGED', title: '', author: 'SIM', body: '칸: CELL-TICK', files: ['src/list.ts'] };
    const policy = loadSecurityReviewPolicy();
    let reads = 0, writes = 0;
    const d: LandDeps = {
      stateRoot: root, now: () => now, mode: 'live', slots: 0, listPrs: async () => [], prNow: async () => null,
      landedPr: async () => { reads++; return pr; }, receipt: () => null, olderReceiptHead: () => null,
      focused: () => ({ pass: 0, fail: 0 }), security: () => [], terra: () => null,
      postLandReadback: () => ({ verdict: 'PASS', securityFindings: [], diffRead: { pr: 42, head, diff: 'diff' } } as any),
      postLandPolicy: { ...policy.postLand, receiptLine: policy.receiptLine }, postLandWindow: () => false,
      repairCell: { policy: () => null as any, board: () => ({ version: 'v', ids: new Set([cell.id]), items: new Map([[cell.id, cell]]) }),
        add: () => {}, settleSecurity: (_v, _expected, contract) => { writes++; cell.contract = contract; } },
      land: async () => ({ rc: 1, text: '' }), post: () => {}, record: () => {},
    } as LandDeps;
    await tickLand(d);
    expect(cell.contract.core[0].security4).toBe('none');
    expect(writes).toBe(1);
    expect(readLedger(root).filter(r => r.event === 'post-land-settlement-done').length).toBe(1);
    const firstReads = reads;
    await tickLand(d);
    expect(writes).toBe(1);
    expect(reads).toBe(firstReads);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
