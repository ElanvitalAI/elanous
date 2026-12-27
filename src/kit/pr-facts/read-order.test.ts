import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CellIn } from '../../judge-butler/done-when.js';
import type { GoalContract } from '../goal-contract/index.js';
import type { Measurement } from '../undo-records/assessment.js';
import { sealRecord } from '../undo-records/seal.js';
import { collectLocalFacts } from './local-batch.js';
import { factsReadOrder, locallyMissing, memoReceipt, orderedFactsRead, stampedCells } from './read-order.js';
import { signingCache } from './sign-cache.js';
import { fileDeskStore } from '../gate-desk/index.js';

const cell = (id: string, evidence: string, updatedAt = '2026-12-01T00:00:00Z', status = 'yellow') => ({ id, title: id, status, evidence, updatedAt }) as unknown as CellIn;
const head = 'a'.repeat(40);

test('a ready old PR is read before newer PRs of cells that lack more, and a cell keeps its PRs together', () => {
  const cells = [cell('NEW', '#900 #901'), cell('READY', '#100 #800'), cell('GREEN', '#950', undefined, 'green')];
  const missing = (c: CellIn) => (c.id === 'READY' ? 0 : 2);
  expect(factsReadOrder(cells, new Set([100, 800, 900, 901, 950]), missing)).toEqual([100, 800, 900, 901, 950]);
});

test('equal cells: the longest wait first · every asked PR once · PRs not asked stay out', () => {
  const cells = [cell('B', '#103 #102', '2026-12-02T00:00:00Z'), cell('A', '#101 #102', '2026-12-01T00:00:00Z')];
  expect(factsReadOrder(cells, new Set([101, 102, 107, 109]), () => 0)).toEqual([101, 102, 109, 107]);
});

test('missing counts the receipt and the review; a failed review, an unknown head or an unreadable receipt counts as missing', () => {
  const at = (receipt: unknown, verdict: string | null, landed: string | null = head) => locallyMissing('/none', {
    landedHead: () => landed, mergedHead: () => null, receipt: () => { if (receipt === 'broken') throw new Error('unreadable'); return receipt as never; },
  }, () => (verdict ? { verdict, must: [], securityFindings: [], findings: [] } as never : null))(cell('C', '#1'), [1]);
  expect(at({ focusedExit: 0 }, 'pass')).toBe(0);
  expect(at({ focusedExit: 0 }, 'fail')).toBe(1);
  expect(at({ focusedExit: 1 }, null)).toBe(2);
  expect(at({ focusedExit: 0 }, 'pass', null)).toBe(2);
  expect(at('broken', 'pass')).toBe(2);
});

test('one finished PR does not make a cell ready: its worst PR counts', () => {
  const missing = locallyMissing('/none', { landedHead: () => head, mergedHead: () => null, receipt: pr => (pr === 1 ? { focusedExit: 0 } : null) as never },
    (_root, pr) => (pr === 1 ? { verdict: 'pass', must: [], securityFindings: [], findings: [] } as never : null));
  expect(missing(cell('C', '#1'), [1])).toBe(0);
  expect(missing(cell('C', '#1 #2'), [1, 2])).toBe(2);
});

test('stamped cells are read before eligible landed-text refreshes of ordinary cells in live and local-batch reads', () => {
  const root = mkdtempSync(join(tmpdir(), 'read-order-stamped-'));
  try {
    const proof = { kind: 'sim', ref: 'judge/example', status: 'exists' } as const;
    const contract: GoalContract = {
      contract: 'goal-contract@1',
      core: [{ id: 'C1', claim: 'core', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'edge', expect: 'fixed', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'universe', proof }],
    };
    const mkCell = (id: string, pr: number, updatedAt = '2026-12-01'): CellIn => ({ id, status: 'yellow', evidence: `#${pr}`, updatedAt, contract });
    const other = Array.from({ length: 3000 }, (_, i) => mkCell(`other-${i}`, i + 10001));
    const priority = [mkCell('first', 14001, '2026-12-20'), mkCell('second', 14002, '2026-12-20'), mkCell('third', 14003, '2026-12-20')];
    const cells = [...other, ...priority];
    const all = new Set([...other.map((_, i) => i + 10001), 14001, 14002, 14003]);
    mkdirSync(join(root, 'undo-records'), { recursive: true });
    const records: Measurement[] = priority.flatMap(c => ['C1', 'E1', 'U1'].map(row => ({
      cell: c.id, row, part: 'part', rowHash: '', scene: '', sceneFiles: {}, productFiles: {}, commit: '', patch: '', firstRedLine: '', greenSeeds: [], without: 'red' as const, server: '', time: '',
    })));
    writeFileSync(join(root, 'undo-records', 'records.jsonl'), records.map(r => JSON.stringify(sealRecord(root, r))).join('\n') + '\n');
    const stamped = stampedCells(root);
    expect(stamped({ id: 'first', contract })).toBe(true);
    expect(stamped({ id: 'first' })).toBe(false);
    expect(stamped({ id: 'other', contract })).toBe(false);

    const metaFile = join(root, 'pr-meta.json');
    writeFileSync(metaFile, JSON.stringify({ 10001: { head, files: ['src/change.ts'], body: '', title: '', textReadAt: 0 } }));
    const open = () => {
      const cache = signingCache(root, () => undefined, () => {}, { file: join(root, 'sign-cache.json'), epoch: () => 'rules', inactiveRefreshTicks: 100 });
      const sources = {
        cells,
        merged: new Map([...all].map(pr => [pr, head])),
        landedHead: () => null,
        mergedHead: () => head,
        receipt: () => null,
      };
      return { cache, sources };
    };

    let jobs: readonly number[] = [];
    orderedFactsRead({
      cells, pending: new Set(), due: new Set(), stateRoot: root, sources: open().sources as never,
      batch: () => ({ metaFile, now: () => 1_000_000_000, open: () => ({ sources: open().sources }) } as never),
      handOff: result => { jobs = result; },
    })(all);
    expect(jobs.slice(0, 3)).toEqual([14001, 14002, 14003]);
    expect(jobs[3]).toBe(10001);
    expect(jobs.filter(pr => pr === 10001).length).toBe(1);

    const ghCalls: number[][] = [];
    collectLocalFacts({
      store: fileDeskStore(join(root, 'desk')),
      open: open as never,
      metaFile,
      repo: root,
      budgetMs: 60_000,
      restMax: 3,
      perCall: 3,
      now: () => 1_000_000_000,
      merged: prs => {
        ghCalls.push([...prs]);
        return { rows: new Map(), refused: false };
      },
    }, jobs);
    expect(ghCalls[0]).toEqual([14001, 14002, 14003]);
    writeFileSync(join(root, 'facts-tried.json'), JSON.stringify({ 14001: 100, 14002: 100, 14003: 100 }));
    ghCalls.length = 0;
    collectLocalFacts({
      store: fileDeskStore(join(root, 'desk')),
      open: open as never,
      metaFile,
      repo: root,
      budgetMs: 60_000,
      restMax: 3,
      perCall: 3,
      now: () => 1_000_000_000,
      merged: prs => { ghCalls.push([...prs]); return { rows: new Map(), refused: false }; },
    }, jobs);
    expect(ghCalls[0]).toEqual([14001, 14002, 14003]);
    ghCalls.length = 0;
    collectLocalFacts({
      store: fileDeskStore(join(root, 'desk')),
      open: open as never,
      metaFile,
      repo: root,
      budgetMs: 60_000,
      restMax: 3,
      perCall: 3,
      now: () => 1_000_000_000,
      merged: prs => { ghCalls.push([...prs]); return { rows: new Map(), refused: false }; },
    }, [10001, 14001, 14002, 14003]);
    expect(ghCalls[0]).toEqual([10001, 14001, 14002]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ready cell (missing === 0) comes before stamped less-ready cell (missing > 0)', () => {
  const cells = [cell('STAMPED_LESS_READY', '#200', '2026-12-01T00:00:00Z'), cell('READY_UNSTAMPED', '#100', '2026-12-20T00:00:00Z')];
  const missing = (c: CellIn) => (c.id === 'READY_UNSTAMPED' ? 0 : 2);
  const stamped = (c: CellIn) => c.id === 'STAMPED_LESS_READY';
  expect(factsReadOrder(cells, new Set([100, 200]), missing, stamped)).toEqual([100, 200]);
});

test('collect and ordering share readable receipts by PR and head', () => {
  const asks: number[] = [], pr = 43, otherHead = 'b'.repeat(40);
  const receipt = memoReceipt({ receipt: n => { asks.push(n); return null; } });
  receipt(pr, head);
  locallyMissing('/none', { landedHead: () => head, receipt }, () => null)(cell('C', `#${pr}`), [pr]);
  expect(asks).toEqual([pr]);
  receipt(pr, otherHead);
  expect(asks).toEqual([pr, pr]);
  let attempts = 0;
  const broken = memoReceipt({ receipt: () => { attempts++; throw new Error('unreadable'); } });
  for (const _ of [pr, pr]) { try { broken(pr, head); } catch { /* retry */ } }
  expect(attempts).toBe(asks.length);
});

test('finding the order ends at its time: later PRs are not asked, none of them is lost, and what was found ready stays first', () => {
  const root = mkdtempSync(join(tmpdir(), 'read-order-clock-'));
  try {
    const cells = Array.from({ length: 400 }, (_, i) => cell(`C${i}`, `#${i + 1}`)); // 출처: #59934 the round of 12-27 had some 3,000 waiting cells
    const asked: number[] = [], parts: string[] = [];
    let clock = 0;
    const landedHead = (pr: number) => { asked.push(pr); clock += 1_000; return head; };
    const sources = { landedHead, mergedHead: () => null, receipt: () => null, merged: new Set(cells.map((_, i) => i + 1)) } as never;
    let jobs: readonly number[] = [];
    orderedFactsRead({ cells, pending: new Set(), due: new Set(), stateRoot: root, sources, orderMs: 20_000, now: () => clock,
      timed: (part, fn) => { parts.push(part); return fn(); },
      batch: () => ({ open: () => ({ sources, cache: undefined }) }) as never,
      handOff: list => { jobs = list; } })(new Set(cells.map((_, i) => i + 1)));
    expect(new Set(asked).size).toBeLessThanOrEqual(20); // 출처: #59934 twenty seconds at one second a question
    expect(new Set(jobs).size).toBe(cells.length);
    expect(parts).toContain('factsOrder.missing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
