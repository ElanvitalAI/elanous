import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../kit/gate-desk/index.js';
import { readDecideCache } from './incremental-decide.js';
import { readBook, settle, writeBook, type FinishBook, type FinishCand } from './finisher.js';
import { rehomeDesk } from './land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';
import { markPrListComplete } from './pr-list-completeness.js';

test('partial receipt supply requests the ready current head, not conflicts or failed reviews', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ready-admission-'));
  try {
    const now = new Date('2026-12-26T00:00:00Z');
    const make = (number: number, extra: Partial<PrInfo> = {}): PrInfo => ({ number, head: number.toString(16).padStart(40, '0'), base: 'main', draft: false, state: 'OPEN', title: 'test', author: 'HAND', files: ['src/x.ts'], mergeableNow: true, ...extra });
    const prs = [make(101), make(102, { mergeableNow: false, headMove: 'CONFLICTING' }), make(103), make(104, { draft: true }), make(105), make(106)];
    const org = join(root, 'org.yaml'); writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(root, 'desk'), () => now.getTime());
    const rehome = rehomeDesk(store, kinds, 10, () => ({ stranded: false, why: 'none' }), () => now.getTime());
    const deps: LandDeps = { now: () => now, stateRoot: root, mode: 'live', slots: 0, org: { path: org }, listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
      heldBeforeReceipt: () => ({ admit: false, cls: 'review-required', why: 'no receipt yet' }),
      reviewHold: p => { if (p.number === 105) throw Error('review unreadable'); return p.number === 103 ? { admit: false, cls: 'review-fail', why: 'failed on current head' } : p.number === 106 ? { admit: false, cls: 'held', why: 'hold' } : { admit: true, via: 'clear', why: 'clear' }; } };
    expect(store.list()).toEqual([]);
    const partial = await tickLand({ ...deps, listPrs: async () => markPrListComplete([...prs], false) });
    expect(store.list().map(j => [j.kind, j.params.pr, j.params.head])).toEqual([['pregate-light', '101', prs[0]!.head]]);
    expect([partial.skipped, partial.error]).toEqual([undefined, undefined]);
    expect(partial.listIncomplete).toContain('stale or incomplete');
    expect(JSON.parse(readFileSync(join(root, 'land-graph', 'last-tick.json'), 'utf8')).listIncomplete).toContain('stale or incomplete');
    expect(store.list().map(j => j.params.pr)).toEqual(['101']);
    const whole = await tickLand(deps);
    expect(whole.listIncomplete).toBeUndefined();
    expect(store.list().map(j => j.params.pr)).toEqual(['101']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('receipt supply asks for the check inventory and refuses an incomplete snapshot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ready-purpose-'));
  try {
    const now = new Date('2026-12-26T00:00:00Z');
    const pr: PrInfo = { number: 107, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'test', author: 'HAND', files: ['src/x.ts'], mergeableNow: true };
    const org = join(root, 'org.yaml'); writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const purposes: unknown[] = [];
    const deps: LandDeps = { now: () => now, stateRoot: root, mode: 'live', slots: 0, org: { path: org }, stopOnIncompleteList: true,
      listPrs: async purpose => { purposes.push(purpose); return markPrListComplete([pr], false); },
      prNow: async () => pr, receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {} };
    const result = await tickLand(deps);
    expect(purposes).toEqual(['land-graph-check']);
    expect(result.skipped).toBe('gh-error');
    expect(result.error).toContain('stale or incomplete');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an incomplete list goes on, and nothing is concluded about a PR that is absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ready-purpose-'));
  try {
    const now = new Date('2026-12-26T00:00:00Z');
    const pr: PrInfo = { number: 107, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'test', author: 'HAND', files: ['src/x.ts'], mergeableNow: true };
    const org = join(root, 'org.yaml'); writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const purposes: unknown[] = [];
    const deps: LandDeps = { now: () => now, stateRoot: root, mode: 'live', slots: 0, org: { path: org },
      listPrs: async purpose => { purposes.push(purpose); return markPrListComplete([pr], false); },
      prNow: async () => pr, receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {} };
    // #108 was decided on an earlier tick; it is open, and the partial list does not hold it.
    const decided = () => Object.keys(readDecideCache(root).entries);
    const incremental: LandDeps['incremental'] = { mainSha: () => 'c'.repeat(40), mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => 'none' };
    await tickLand({ ...deps, incremental, listPrs: async () => [pr, { ...pr, number: 108, head: 'e'.repeat(40) }] });
    expect(decided()).toEqual(['107', '108']);
    const result = await tickLand({ ...deps, incremental });
    expect(purposes[0]).toBe('land-graph-check');
    expect([result.skipped, result.error]).toEqual([undefined, undefined]);
    expect(result.listIncomplete).toContain('stale or incomplete');
    expect(result.decisions.map(x => x.pr)).toEqual([107]);
    expect(decided()).toContain('108');
    await tickLand({ ...deps, incremental, listPrs: async () => [pr] });
    expect(decided()).not.toContain('108'); // a whole list without it: it left the queue
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('what waits for the head of an absent PR waits when the list was partial, and ends when it was whole', () => {
  const now = new Date('2026-12-26T00:00:00Z'), head = 'd'.repeat(40);
  const book = (): FinishBook => ({ jobs: { a: { pr: 109, head, kind: 'refresh', state: 'resolving', at: now.toISOString() } } } as never);
  const deps = { now: () => now, stateRoot: '', alive: () => false, hasReceipt: () => null, headNow: () => undefined };
  expect(settle(book(), { ...deps, headUnknown: () => true })).toEqual([]);
  expect(settle(book(), { ...deps, headUnknown: () => false }).map(j => j.state)).toEqual(['failed']);
});

test('a reserved rebuild outlives a partial list without its PR, starts nothing blind, and ends with a whole list', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ready-reserved-'));
  try {
    const now = new Date('2026-12-26T00:00:00Z');
    const pr: PrInfo = { number: 110, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'test', author: 'HAND', files: ['src/x.ts'], mergeableNow: true };
    const child: PrInfo = { ...pr, number: 111, head: 'c'.repeat(40), headRef: 'feat/child' };
    const org = join(root, 'org.yaml'); writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const reservation: FinishCand = { pr: child, kind: 'rebuild', need: 'receipt' };
    const offered: string[] = [];
    const look = async (prs: PrInfo[], whole: boolean) => {
      const r = await tickLand({ now: () => now, stateRoot: root, mode: 'live', slots: 0, org: { path: org }, listPrs: async () => markPrListComplete([...prs], whole),
        prNow: async n => [pr, child].find(p => p.number === n) ?? null, receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
        finisher: { launchPregate: () => ({ ok: true, pid: 1 }), alive: () => false, refresh: () => ({ result: 'error' }) },
        finisherDesk: { open: () => [], collect: () => {}, submit: cands => { offered.push(...cands.map(c => `${c.pr.number}:${c.kind}`)); return 'finisher-test'; } } });
      expect([r.skipped, r.error]).toEqual([undefined, undefined]);
      return (readBook(root).pending ?? []).filter(c => c.kind === 'rebuild').map(c => c.pr.number);
    };
    writeBook(root, { jobs: {}, pending: [reservation] }, now.getTime());
    expect(await look([pr], false)).toEqual([111]);
    expect(offered.filter(x => x.startsWith('111:'))).toEqual([]);
    await look([pr, child], true);
    expect(offered).toContain('111:rebuild');
    writeBook(root, { jobs: {}, pending: [reservation] }, now.getTime());
    expect(await look([pr, { ...child, head: 'd'.repeat(40) }], false)).toEqual([]); // the list holds it with another head: that rebuild is over
    writeBook(root, { jobs: {}, pending: [reservation] }, now.getTime());
    expect(await look([pr], true)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
