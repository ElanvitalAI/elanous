// TRAIN-SERVE-LOOP-STARVE: the stale-evict head-age read is awaited (a git fetch) — the queue may change while it runs.
import { expect, test } from 'bun:test';
import { createStaleEvictPort, type LedgerRow } from './stale-evict.js';

const sha = (n: number, c = '0') => n.toString(16).padStart(40, c);
const DAY = 24 * 3600 * 1000;
const now = Date.parse('2026-12-11T12:00:00Z');
// 출처: #45347 TRAIN-STALE-PR-EVICT — graphs/policies/land-train.yaml intake.stale_evict shipped values
const policy = { minRefusals: 3, minAgeDays: 7, windowH: 24, everyMin: 15, owner: 'BRD', dispositionFile: 'x.jsonl' };
const OLD = 42190;
const refuse = (minAgo: number): LedgerRow => ({ at: new Date(now - minAgo * 60_000).toISOString(), mode: 'live', pr: OLD, head: sha(OLD), event: 'decision', action: 'refuse', cls: 'stale-head' });
const rows = [refuse(300), refuse(200), refuse(100)];

function port(onRead: () => void) {
  let lines = [{ pr: OLD, note: `p1 green-intake head=${sha(OLD).slice(0, 12)}` }];
  const ledger: LedgerRow[] = [];
  const evict = createStaleEvictPort({
    policy, now: () => now, rows: () => rows,
    queue: { read: () => [...lines], take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); } },
    headOf: async (pr) => { onRead(); await new Promise((r) => setTimeout(r, 5)); return { head: sha(pr), committedMs: now - 12 * DAY }; },
    ledger: (e) => { ledger.push(e); }, disposition: () => {},
  });
  return { evict, ledger, lines: () => lines, set: (l: typeof lines) => { lines = l; } };
}

test('an old same-cause PR still leaves when nothing changed during the awaited head read', async () => {
  const p = port(() => {});
  expect(await p.evict(new Set())).toEqual([OLD]);
  expect(p.lines()).toEqual([]);
});

test('a new head written to the line while the head read runs stays queued (the decision is re-made on the current line)', async () => {
  let p!: ReturnType<typeof port>;
  p = port(() => p.set([{ pr: OLD, note: `p0 head=${sha(OLD, 'f').slice(0, 12)} · author re-push` }]));
  expect(await p.evict(new Set())).toEqual([]);
  expect(p.lines().map((l) => l.note)).toEqual([`p0 head=${sha(OLD, 'f').slice(0, 12)} · author re-push`]);
  expect(p.ledger.filter((e) => e.event === 'train.stale-evict')).toEqual([]);
});

test('under the queue lock only the judged line leaves: a line re-written between the decision and the take stays', async () => {
  const judged = `p1 green-intake head=${sha(OLD).slice(0, 12)}`;
  const fresh = `p0 head=${sha(OLD, 'f').slice(0, 12)} · author re-push`;
  let text = `${OLD}|${judged}\n45999|p1 other\n`;
  let reads = 0;
  const parse = () => text.split('\n').filter(Boolean).map((l) => ({ pr: Number(l.split('|')[0]), note: l.slice(l.indexOf('|') + 1) }));
  const ledger: LedgerRow[] = [];
  const evict = createStaleEvictPort({
    policy, now: () => now, rows: () => rows,
    queue: {
      // the 2nd read is the one the decision is made on — right after it another author re-writes the line (a new head)
      read: () => { const out = parse(); if (++reads === 2) text = `${OLD}|${fresh}\n45999|p1 other\n`; return out; },
      take: () => { throw new Error('the lock door must be used'); },
      transact: (update) => { const next = update(text); if (next === undefined) return false; text = next; return true; },
    },
    headOf: async (pr) => ({ head: sha(pr), committedMs: now - 12 * DAY }),
    ledger: (e) => { ledger.push(e); }, disposition: () => {},
  });
  expect(await evict(new Set())).toEqual([]);
  expect(text).toBe(`${OLD}|${fresh}\n45999|p1 other\n`);
  expect(ledger.filter((e) => e.event === 'train.stale-evict')).toEqual([]);
  // nothing re-written → the judged line (only it) leaves under the lock
  text = `${OLD}|${judged}\n45999|p1 other\n`; reads = 10;
  const again = createStaleEvictPort({ policy, now: () => now, rows: () => rows,
    queue: { read: parse, take: () => { throw new Error('lock door'); }, transact: (update) => { const next = update(text); if (next === undefined) return false; text = next; return true; } },
    headOf: async (pr) => ({ head: sha(pr), committedMs: now - 12 * DAY }), ledger: () => {}, disposition: () => {} });
  expect(await again(new Set())).toEqual([OLD]);
  expect(text).toBe('45999|p1 other\n');
});

test('many PRs are read together: one read for all, and one alone only for a PR it left out', async () => {
  const prs = [1, 2, 3], single: number[] = [], together: number[][] = [];
  const old = prs.flatMap(pr => [300, 200, 100].map(ago => ({ ...refuse(ago), pr, head: sha(pr) })));
  let lines = prs.map(pr => ({ pr, note: `p1 green-intake head=${sha(pr).slice(0, 12)}` }));
  const at = { committedMs: now - 12 * DAY };
  const evict = createStaleEvictPort({ policy, now: () => now, rows: () => old,
    queue: { read: () => [...lines], take: gone => { lines = lines.filter(l => !gone.includes(l.pr)); } },
    headOf: async pr => { single.push(pr); return { head: sha(pr), ...at }; },
    headsOf: async asked => { together.push([...asked]); return new Map(asked.filter(pr => pr !== 3).map(pr => [pr, { head: sha(pr), ...at }])); },
    ledger: () => {}, disposition: () => {} });
  expect((await evict(new Set())).sort()).toEqual(prs);
  expect([together, single]).toEqual([[prs], [3]]);
});

test('a read together that fails asks each PR alone, as before', async () => {
  let lines = [1, 2].map(pr => ({ pr, note: `p1 head=${sha(pr).slice(0, 12)}` }));
  const evict = createStaleEvictPort({ policy, now: () => now, rows: () => [1, 2].flatMap(pr => [300, 200, 100].map(ago => ({ ...refuse(ago), pr, head: sha(pr) }))),
    queue: { read: () => [...lines], take: gone => { lines = lines.filter(l => !gone.includes(l.pr)); } },
    headOf: async pr => ({ head: sha(pr), committedMs: now - 12 * DAY }), headsOf: () => Promise.reject(new Error('no such ref')), ledger: () => {}, disposition: () => {} });
  expect((await evict(new Set())).sort()).toEqual([1, 2]);
});
