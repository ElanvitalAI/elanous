// LAND-RECEIPT-REHOME — stranded receipts are re-gated once on an available host; nothing else is (expectations are literals).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancel, fileDeskStore, parseJobKinds, submit } from '../kit/gate-desk/index.js';
import { rehomeDesk } from './land-desk.js';
import { readLedger, tickLand, type LandDeps } from './land-graph.js';
import { hostUnavailable, rehomeCurrent, rehomeOne, strandedReceipts, type ReceiptRehome } from './receipt-rehome.js';

const LEDGER = [
  { host: 'office-a', health: 'unhealthy' as const, note: 'Connection closed' },
  { host: 'office-b', health: 'reserved' as const, note: null },
  { host: 'cloud-c', health: 'healthy' as const, note: null },
];
const unavailable = (h: string) => hostUnavailable(h, LEDGER);

describe('hostUnavailable (guardian ledger)', () => {
  test('unhealthy · reserved → reason · healthy · unknown host → null (rule-out on request)', () => {
    expect(unavailable('office-a')).toBe('host-unavailable office-a (unhealthy · Connection closed)');
    expect(unavailable('OFFICE-B')).toBe('host-unavailable office-b (reserved)');
    expect(unavailable('cloud-c')).toBeNull();
    expect(unavailable('seat-laptop')).toBeNull();
    expect(hostUnavailable('seat-laptop', LEDGER, { unknown: 'rule-out' })).toBe('host-unavailable seat-laptop (not in ledger)');   // LAND-REFUSAL-PATTERN: a run host must be in the ledger
  });
});

describe('strandedReceipts', () => {
  const pregateHosts = ['cloud-c', 'cloud-d'];
  test('every same-head receipt on an unavailable host → stranded, each host named', () => {
    expect(strandedReceipts({ receipts: [{ host: 'office-a', localRaw: false }, { host: 'office-b', localRaw: false }], pregateHosts, unavailable }))
      .toEqual({ stranded: true, why: 'host-unavailable office-a (unhealthy · Connection closed) · host-unavailable office-b (reserved)' });
  });
  test('a healthy host outside hosts.pregate also strands the receipt', () => {
    expect(strandedReceipts({ receipts: [{ host: 'seat-laptop', localRaw: false }], pregateHosts, unavailable }))
      .toEqual({ stranded: true, why: 'host-unavailable seat-laptop (not in hosts.pregate)' });
  });
  test('one receipt on an available pregate host → not stranded', () => {
    expect(strandedReceipts({ receipts: [{ host: 'office-a', localRaw: false }, { host: 'cloud-c', localRaw: false }], pregateHosts, unavailable }))
      .toEqual({ stranded: false, why: 'receipt host cloud-c is available' });
  });
  test('a local raw copy → not stranded · no receipt → not stranded · no available pregate host → not stranded', () => {
    expect(strandedReceipts({ receipts: [{ host: 'office-a', localRaw: true }], pregateHosts, unavailable }).stranded).toBe(false);
    expect(strandedReceipts({ receipts: [], pregateHosts, unavailable })).toEqual({ stranded: false, why: 'no same-head receipt' });
    expect(strandedReceipts({ receipts: [{ host: 'office-a', localRaw: false }], pregateHosts: [], unavailable }))
      .toEqual({ stranded: false, why: 'no available pregate host in the ledger' });
  });
});

const KINDS = parseJobKinds(`version: 1
kinds:
  pregate-light:
    dedupe: [pr, head]
    lane: pregate
    slots: 1
    timeout_min: 15
    priority: 2
    min_share: 1
    retry_after_min: 60
    max_attempts: 2
desk:
  overrun_multiplier: 1
  lost_grace_min: 2
  keep_done_min: 1440
  submit_per_tick_max: 40
`);
const ORG = join(mkdtempSync(join(tmpdir(), 'rehome-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const prOf = (number: number, head: string) => ({ number, head, base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'TC', files: ['src/x.ts'] });
const receiptOn = (pr: number, head: string, host: string) => ({ dir: `/r/${pr}-${head.slice(0, 12)}-${host}`, head, host, focused: ['src/x.test.ts'], rawDir: '/raw' });

function world(o: { hostOf: Record<number, string>; cap: number }) {
  const root = mkdtempSync(join(tmpdir(), 'rehome-tick-'));
  const store = fileDeskStore(join(root, 'gate-desk'), () => Date.parse('2026-12-03T05:00:00Z'));
  const prs = Object.keys(o.hostOf).map(n => prOf(Number(n), Number(n) % 2 ? HEAD_A : HEAD_B));
  const stranded = (pr: number) => strandedReceipts({ receipts: [{ host: o.hostOf[pr]!, localRaw: false }], pregateHosts: ['cloud-c'], unavailable });
  const rehome = rehomeDesk(store, KINDS, o.cap, stranded, () => Date.parse('2026-12-03T05:00:00Z'));
  const deps: LandDeps = {
    now: () => new Date('2026-12-03T05:00:00Z'), stateRoot: root, mode: 'live', slots: 2, org: { path: ORG },
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: (pr, head) => receiptOn(pr, head, o.hostOf[pr]!), olderReceiptHead: () => null,
    focused: () => 'unreadable', security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
  };
  return { store, deps };
}

describe('tickLand · LAND-RECEIPT-REHOME', () => {
  test('an explicitly cancelled job stays cancelled and the decision names the skip', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'office-a' }, cap: 4 });
    await tickLand({ ...deps, rehome: undefined });
    const now = deps.now().getTime();
    const { job } = submit(store, KINDS, { kind: 'pregate-light', by: 'judge-butler', params: { pr: '41001', head: HEAD_A } }, now);
    cancel(store, job.key, now, undefined, { by: 'OP', why: 'replacing the head' });
    const tick = await tickLand(deps);
    expect(store.read(job.key)).toMatchObject({ status: 'cancelled', attempt: 1 });
    expect(tick.rehome?.requested).toBe(0);
    expect(tick.decisions[0]?.why).toContain('rehome-skip:cancelled-by-OP');
    expect(readLedger(deps.stateRoot).filter(row => row.event === 'decision').at(-1)?.why).toContain('rehome-skip:cancelled-by-OP');
    expect(store.read(job.key)?.cancellation).toEqual({ by: 'OP', why: 'replacing the head' });
  });

  test('a head that is not the current one is refused before the desk sees it', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'office-a' }, cap: 4 });
    expect(await rehomeCurrent(deps.rehome!, 41001, HEAD_A, 0, async () => HEAD_B)).toMatchObject({ action: 'skipped', why: 'rehome-skip:stale-head' });
    expect(await rehomeCurrent(deps.rehome!, 41001, HEAD_A, 0, async () => null)).toMatchObject({ action: 'skipped', why: 'rehome-skip:head-unavailable' });
    expect(store.list()).toEqual([]);
  });

  // LAND-PRNOW-LISTED (#50435): the tick asks for the listed head and does not read the PR again for it. A head that moves after the
  // list is cancelled by the desk (PREGATE-STALE-HEAD-AUTOCANCEL).
  test('the tick re-gates the listed head without a second PR read', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'office-a' }, cap: 4 });
    let reads = 0;
    const tick = await tickLand({ ...deps, prNow: async () => { reads++; return prOf(41001, HEAD_B); } });
    expect(store.list().map(j => ({ head: j.params.head, status: j.status }))).toEqual([{ head: HEAD_A, status: 'queued' }]);
    expect([tick.rehome?.requested, reads]).toEqual([1, 0]);
  });

  test('receipts only on an unavailable host → ONE pregate-light job · the second tick submits no duplicate', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'office-a' }, cap: 4 });
    const t1 = await tickLand(deps);
    expect(store.list().map(j => [j.kind, j.by, j.params.pr, j.params.head])).toEqual([['pregate-light', 'land-graph-rehome', '41001', HEAD_A]]);
    expect(t1.rehome?.requested).toBe(1);
    expect(t1.decisions[0]).toMatchObject({ action: 'wait', cls: 'focused-unreadable', next: { owner: 'land-graph', action: 're-gate on an available host (gate desk)' } });
    expect(t1.decisions[0]!.why).toContain('host-unavailable office-a (unhealthy · Connection closed)');
    const t2 = await tickLand(deps);
    expect(store.list()).toHaveLength(1);
    expect([t2.rehome?.requested, t2.rehome?.outcomes[0]?.action]).toEqual([0, 'in-flight']);
  });
  test('LAND-REFUSAL-PATTERN: the same identity (PR ⊕ head) is re-gated once ever — after the desk forgets the job, no second submit', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'office-a' }, cap: 4 });
    await tickLand(deps);
    for (const j of store.list()) store.remove(j.key);            // the desk gc dropped the terminal job
    const t2 = await tickLand(deps);
    expect(store.list()).toHaveLength(0);
    expect(t2.rehome?.outcomes[0]?.action).toBe('spent');
    expect(t2.rehome?.outcomes[0]?.why).toContain('identity-spent');
  });
  test('a receipt on an available host → no re-gate (the head waits as before, card to RES)', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'cloud-c' }, cap: 4 });
    const t = await tickLand(deps);
    expect(store.list()).toHaveLength(0);
    expect(t.rehome?.outcomes).toEqual([{ pr: 41001, head: HEAD_A, action: 'not-stranded', why: 'receipt host cloud-c is available' }]);
    expect(t.decisions[0]).toMatchObject({ action: 'wait', cls: 'focused-unreadable', why: 'focused raw unreadable' });
  });
  test('the per-tick cap bounds new jobs · the capped head gets its job on the next tick', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'office-a', 41002: 'office-b' }, cap: 1 });
    const t1 = await tickLand(deps);
    expect(store.list()).toHaveLength(1);
    expect(t1.rehome?.outcomes.map(x => x.action).sort()).toEqual(['capped', 'requested']);
    await tickLand(deps);
    expect(store.list().map(j => j.params.pr).sort()).toEqual(['41001', '41002']);
  });
  test('LAND-30-RECEIPT-SUPPLY: a ready head with no same-head receipt gets ONE pregate-light · a second tick reuses it', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'cloud-c' }, cap: 4 });
    const d: LandDeps = { ...deps, receipt: () => null };
    const t1 = await tickLand(d);
    expect(store.list().map(j => [j.kind, j.params.pr, j.params.head])).toEqual([['pregate-light', '41001', HEAD_A]]);
    expect(t1.rehome?.outcomes[0]).toMatchObject({ action: 'requested' });
    expect(t1.decisions[0]).toMatchObject({ action: 'wait', cls: 'no-receipt', next: { owner: 'land-graph', action: 're-gate on an available host (gate desk)' } });
    expect(t1.decisions[0]!.why).toContain('receipt supply: no same-head receipt');
    const t2 = await tickLand(d);
    expect([store.list().length, t2.rehome?.outcomes[0]?.action]).toEqual([1, 'in-flight']);
  });
  test('plan (dry) never submits', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'office-a' }, cap: 4 });
    const t = await tickLand({ ...deps, dry: true });
    expect([store.list().length, t.rehome]).toEqual([0, undefined]);
  });
});

describe('rehomeOne', () => {
  test('a port that throws → error outcome, the tick goes on', () => {
    const r: ReceiptRehome = { perTickMax: 1, stranded: () => ({ stranded: true, why: 'x' }), open: () => null, submit: () => { throw new Error('desk down'); }, collect: () => [] };
    expect(rehomeOne(r, 41003, HEAD_A, 0)).toEqual({ pr: 41003, head: HEAD_A, action: 'error', why: 're-gate failed: desk down' });
  });
});

describe('receipt security repair re-gating', () => {
  test('available host still re-gates once, honors cap, and rechecks security on later ticks', async () => {
    const { store, deps } = world({ hostOf: { 41001: 'cloud-c', 41003: 'cloud-c' }, cap: 1 });
    const posts: string[] = [];
    let repaired = false;
    let landed = 0;
    deps.post = (_to, body) => { posts.push(body); };
    deps.land = async () => { landed++; return { rc: 0, text: '' }; };
    deps.reviewHold = () => repaired
      ? { admit: false, cls: 'review-required', why: 'new receipt requires security review' }
      : { admit: false, cls: 'receipt-security-repair', why: 'original receipt missing' };
    const first = await tickLand(deps);
    expect(first.rehome?.requested).toBe(1);
    expect(first.rehome?.outcomes.map(x => x.action).sort()).toEqual(['capped', 'requested']);
    expect(first.decisions.every(x => x.next?.owner === 'land-graph')).toBe(true);
    expect(posts).toEqual([]);
    const second = await tickLand(deps);
    expect(second.rehome?.outcomes.some(x => x.action === 'in-flight')).toBe(true);
    expect(store.list()).toHaveLength(2);
    const third = await tickLand(deps);
    expect(third.rehome?.requested).toBe(0);
    expect(store.list()).toHaveLength(2);
    repaired = true;
    deps.focused = () => ({ pass: 1, fail: 0 });
    const checked = await tickLand(deps);
    expect(checked.decisions.every(x => x.cls === 'review-required')).toBe(true);
    expect(landed).toBe(0);
  });

  test('spent and errors fail closed, while open deduplication keys include PR and head', () => {
    const openCalls: string[] = [];
    const r: ReceiptRehome = {
      perTickMax: 1, stranded: () => ({ stranded: false, why: 'host available' }),
      open: (pr, head) => { openCalls.push(`${pr}:${head}`); return null; },
      submit: () => ({ key: 'existing-job', reused: true, terminal: true, status: 'done' }), collect: () => [],
    };
    expect(rehomeOne(r, 41001, HEAD_A, 0, 'missing security').action).toBe('spent');
    expect(rehomeOne(r, 41001, HEAD_B, 1, 'missing security').action).toBe('capped');
    expect(openCalls).toEqual([`41001:${HEAD_A}`, `41001:${HEAD_B}`]);
    r.submit = () => { throw new Error('desk down'); };
    expect(rehomeOne(r, 41001, HEAD_B, 0, 'missing security').action).toBe('error');
  });
});
