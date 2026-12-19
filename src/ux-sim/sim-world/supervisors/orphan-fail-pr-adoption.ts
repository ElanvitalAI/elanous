// ORPHAN-FAIL-PR-ADOPTION (0.4.20 P0 · OP 12-18 22:5x · r5 CORE scope) — synthetic events on the DSP node `dsp.orphan-adopt`
// (kit/orphan-pr · kit/owner-body) with the SHIPPED orphan policy (authors map). Expected values are literals.
//   #101 FAIL 3h ago · no writer · conductor row «done» (no effect) → adopted: one DSP supply row naming its receiver (DSP) ⊕ the head
//        marked adopted · the conductor row is left as it is (archive / push right = EDGE ORPHAN-ADOPT-ARCHIVE-ATOMIC)
//   #102 FAIL 30m ago → the author may still answer · #103 a writer 10m ago → alive · #104 opened 10 days ago → close-candidate row
//   #105 hand04/… whose tab HAND-04 is live (policy authors) → alive · #107 hand05/… whose HAND-05 is gone → adopted
//   #108 its conductor goal is placed → alive (a repair is on its way) · a second tick writes nothing new (idempotent)
//   #106 nobody on DSP's chain acts → «대행 요청» row ⊕ one OP card, NOT adopted · once DSP acts again → adopted
//   #110 a release board unreadable → unmeasured (held — never adopted on an unknown writer)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadOwnerBodyPolicy, type OwnerBodyFacts } from '../../../kit/owner-body/index.js';
import { loadOrphanPolicy } from '../../../kit/orphan-pr/index.js';
import { runOrphanAdopt, type OrphanWorld } from '../../../kit/orphan-pr/live.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-18T14:00:00.000Z');
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();
const H = (n: number): string => `${n}`.padStart(4, '0').repeat(10);
const BRANCH: Record<number, string> = { 105: 'hand04/a', 107: 'hand05/b' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORPHAN-FAIL-PR-ADOPTION',
  title: 'A review-FAILed PR whose author body ended becomes a DSP supply row · alive / fresh / old / unmeasured PRs do not',
  async run(ctx) {
    const root = ctx.universeRoot;
    const p = loadOrphanPolicy();
    const bodyPolicy = loadOwnerBodyPolicy();
    const receiver = (live: boolean): OwnerBodyFacts => ({ act: a => (a === 'DSP' || a === 'BRD' ? (live ? 'act' : 'observe-only') : 'not-a-loop'),
      ticking: () => live, deputy: a => (a === 'DSP' ? 'BRD' : null), up: () => null });
    const goals: Record<string, { status?: string }> = { 'LAND-REPAIR-101': { status: 'done' }, 'LAND-REPAIR-104': { status: 'done' }, 'LAND-REPAIR-108': { status: 'placed' } };
    const before = JSON.stringify(goals);
    const fails: Record<number, number> = { 101: 180, 102: 30, 103: 180, 104: 180, 105: 180, 106: 180, 107: 180, 108: 180, 110: 180 };
    const cards: string[] = [];
    const world = (prs: number[], o: { live?: boolean; boards?: boolean } = {}): OrphanWorld => ({
      openPrs: () => prs.map(n => ({ number: n, headRefOid: H(n), headRefName: BRANCH[n] ?? `op/x-${n}`, title: `[OP] pr ${n}`, createdAt: n === 104 ? ago(10 * 1440) : ago(600), isDraft: false })),
      failOf: (pr, head) => (head === H(pr) && fails[pr] ? { at: ago(fails[pr]!), verdict: 'fail' } : null),
      writerOf: cell => (o.boards === false ? 'unknown' : cell === 'LAND-REPAIR-103' ? { seat: 'HAND-07', at: ago(10) } : null),
      conductorGoals: () => goals,
      body: receiver(o.live ?? true), bodyPolicy, proxyCard: { card: (_t, _f, b) => { cards.push(b); return true; } },
      authorActs: a => (a === 'HAND-04' ? { acting: true, why: 'HAND-04 탭 살아 있음' } : { acting: false, why: `${a} 탭 없음` }),
    });
    const kinds = (t: { decisions: ReadonlyArray<{ pr: number; kind: string }> }) => Object.fromEntries(t.decisions.map(x => [x.pr, x.kind]));
    const t1 = runOrphanAdopt(root, world([101, 102, 103, 104, 105, 107, 108]), p, NOW);
    const t2 = runOrphanAdopt(root, world([101, 102, 103, 104, 105, 107, 108]), p, new Date(NOW.getTime() + 60_000));
    const t3 = runOrphanAdopt(root, world([106], { live: false }), p, NOW);
    const t3b = runOrphanAdopt(root, world([106], { live: false }), p, NOW);
    const t4 = runOrphanAdopt(root, world([106]), p, NOW);
    const t7 = runOrphanAdopt(root, world([110], { boards: false }), p, NOW);
    // a ledger nobody wrote = no rows (the scene then fails on its expected rows, not on ENOENT)
    const text = (rel: string): string => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8').trim() : '');
    const rows = text(p.ledger).split('\n').filter(Boolean).map(l => JSON.parse(l) as { kind: string; pr: number; resolved_body?: string; supply?: { cell: string; receiver: string | null } });
    const proxyRows = text(bodyPolicy.proxy.ledger).split('\n').filter(Boolean).length;
    const adopted = JSON.parse(text(p.adopted) || '{}') as Record<string, string[]>;
    const got = {
      t1: kinds(t1), t2: kinds(t2), t3: [kinds(t3), kinds(t3b), kinds(t4)], t7: kinds(t7),
      ledger: rows.map(r => `${r.kind}:${r.pr}:${r.resolved_body ?? '-'}`), supply: rows.filter(r => r.supply).map(r => `${r.supply!.cell}>${r.supply!.receiver}`),
      adopted: Object.keys(adopted).sort(), proxy: [proxyRows, cards.length], conductorUntouched: JSON.stringify(goals) === before,
    };
    const want = {
      t1: { 101: 'adopt', 102: 'author-may-answer', 103: 'author-alive', 104: 'close-candidate', 105: 'author-alive', 107: 'adopt', 108: 'author-alive' },
      t2: { 101: 'adopted', 102: 'author-may-answer', 103: 'author-alive', 104: 'close-candidate', 105: 'author-alive', 107: 'adopted', 108: 'author-alive' },
      t3: [{ 106: 'no-receiver' }, { 106: 'no-receiver' }, { 106: 'adopt' }], t7: { 110: 'unmeasured' },
      ledger: ['close-candidate:104:-', 'adopt:101:DSP', 'adopt:107:DSP', 'no-receiver:106:CLAUDE-OP-PROXY', 'adopt:106:DSP'],
      supply: ['LAND-REPAIR-101>DSP', 'LAND-REPAIR-107>DSP', 'LAND-REPAIR-106>DSP'],
      adopted: ['101', '106', '107'], proxy: [1, 1], conductorUntouched: true,
    };
    ctx.recorder.event('orphan-fail-pr-adoption', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
