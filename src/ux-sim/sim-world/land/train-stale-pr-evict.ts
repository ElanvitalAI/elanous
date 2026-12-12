// SIM-WORLD land · TRAIN-STALE-PR-EVICT (0.4.12 P0 · 12-11 OP 처분 규칙 · evidence 20261211/brd-triage-24.md) — an old PR the lane
// keeps refusing for the same cause leaves the queue and goes to BRD; a new PR is never touched.
// Done when: (1) on the real serve loop (serveQueue ⊕ the queue lines ⊕ the real policy file) an old PR (head last
//   commit 12 d ago) refused 3× «stale-head» in 24 h is taken out of the queue before any train boards it · one `train.stale-evict` row
//   · one BRD disposition row · one card to BRD; (2) a NEW PR refused 3× «pregate-red» (head 1 d old) and an old PR refused for three
//   DIFFERENT causes stay and board; an old PR whose head age is unknown stays; (3) the green intake does not re-admit the evicted
//   PR@head («stale-evicted») but admits a new head; (4) a second sweep with no new refusal evicts nothing (no repeat rows).
// Real: graphs/policies/land-train.yaml (parseLandTrainPolicy) · serveQueue · parseQueue · stale-evict port · decideGreenIntake. The queue is an
// in-memory store over the same `PR|note` lines (the file store's flock binary is not on every gate host).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { parseQueue, serveQueue, type QueueLine, type QueueStore } from '../../../land-graph/train/queue.js';
import type { TrainRunResult } from '../../../land-graph/train/body.js';
import { decideGreenIntake } from '../../../land-graph/train/green-intake.js';
import { createStaleEvictPort, evictedHeadOf, evictionsOf, type LedgerRow } from '../../../land-graph/train/stale-evict.js';
import type { SimWorldScenario } from '../types.js';

const POLICY = join(import.meta.dir, '../../../../graphs/policies/land-train.yaml');
const sha = (n: number) => n.toString(16).padStart(40, '0');
const DAY = 24 * 3600 * 1000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-STALE-PR-EVICT',
  title: 'an old PR refused 3× for the same cause leaves the lane queue → BRD disposition row · a new PR and mixed-cause PRs still board',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(POLICY, 'utf8'));
    const se = policy.intake.staleEvict;
    if (!se) return { ok: false, reason: 'no intake.stale_evict', diff: 'graphs/policies/land-train.yaml has no intake.stale_evict block' };
    const now = Date.parse('2026-12-11T12:00:00Z');
    const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
    const OLD = 42190; const NEW = 45300; const MIXED = 43000; const UNKNOWN = 43100;
    let lines: QueueLine[] = parseQueue([`${OLD}|p1 green-intake head=${sha(OLD).slice(0, 12)}`, `${NEW}|p0 head=${sha(NEW).slice(0, 12)}`, `${MIXED}|p1`, `${UNKNOWN}|p1`].join('\n') + '\n');
    const queue: QueueStore = {
      read: () => [...lines],
      take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); },
      requeue: (ls) => { lines = [...ls, ...lines]; },
    };
    const refuse = (pr: number, cls: string, minAgo: number): LedgerRow => ({ at: at(minAgo), mode: 'live', pr, head: sha(pr), event: 'decision', action: 'refuse', cls, why: `gate refused: ${cls}` });
    const rows: LedgerRow[] = [
      refuse(OLD, 'stale-head', 300), refuse(OLD, 'stale-head', 200), refuse(OLD, 'stale-head', 100),
      refuse(NEW, 'pregate-red', 300), refuse(NEW, 'pregate-red', 200), refuse(NEW, 'pregate-red', 100),
      refuse(MIXED, 'stale-head', 300), refuse(MIXED, 'merge-conflict', 200), refuse(MIXED, 'no-receipt', 100),
      refuse(UNKNOWN, 'stale-head', 300), refuse(UNKNOWN, 'stale-head', 200), refuse(UNKNOWN, 'stale-head', 100),
      // outside the 24 h window: never counted
      refuse(MIXED, 'merge-conflict', 26 * 60), refuse(MIXED, 'merge-conflict', 27 * 60),
    ];
    const age: Record<number, number | null> = { [OLD]: 12, [NEW]: 1, [MIXED]: 20, [UNKNOWN]: null };
    const ledger: LedgerRow[] = []; const disposition: LedgerRow[] = []; const cards: string[] = [];
    const port = createStaleEvictPort({
      policy: se, now: () => now, rows: () => [...rows, ...ledger], queue,
      headOf: (pr) => (age[pr] == null ? null : { head: sha(pr), committedMs: now - age[pr]! * DAY }),
      ledger: (e) => { ledger.push(e); }, disposition: (r) => { disposition.push(r); }, card: (to, body) => { cards.push(`${to}: ${body}`); },
    });
    const boarded: number[] = [];
    const runTrain = async (cars: Car[]): Promise<TrainRunResult> => {
      boarded.push(...cars.map((c) => c.pr));
      return { status: 'done', path: [], runId: 'sim', landed: cars.map((c) => ({ pr: c.pr, head: c.head, train: 1 })), refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [], adjustments: [],
        speculation: { started: 0, kept: 0, discarded: 0 }, kpis: {} as TrainRunResult['kpis'] };
    };
    let ticks = 0;
    await serveQueue({
      queue, resolve: async (prs) => ({ cars: prs.map((pr) => ({ pr, head: sha(pr), files: [`src/sim-evict/${pr}.ts`], changedLines: 10, priorRefusals: 0, receipt: `${pr}-sim` })), skipped: [] }),
      runTrain, ledger: (e) => { ledger.push(e); }, wait: async () => { ticks++; }, now: () => now,
      staleEvict: (busy) => port(busy),
      stop: () => ticks >= 1 || queue.read().length === 0,
    }, { ...policy, intake: { ...policy.intake, workers: 1 } });
    const evictRows = ledger.filter((r) => r.event === 'train.stale-evict');
    // (4) a second sweep (past every_min) with no new refusal: nothing more
    const again = await createStaleEvictPort({ policy: se, now: () => now + (se.everyMin + 1) * 60_000, rows: () => [...rows, ...ledger], queue: { read: () => [{ pr: OLD, note: 'p1 re-added by hand' }], take: () => {} },
      headOf: (pr) => (age[pr] == null ? null : { head: sha(pr), committedMs: now - age[pr]! * DAY }), ledger: () => {}, disposition: () => {} })(new Set());
    // (3) the green intake on the evicted head and on a new head
    const book = evictionsOf(ledger);
    const receipt = (head: string) => ({ pr: OLD, head, receipt: `${OLD}-${head.slice(0, 12)}-sim`, at: now });
    const sameHead = decideGreenIntake(receipt(sha(OLD)), { head: sha(OLD), state: 'OPEN', draft: false, roundCap: false }, undefined, {}, 3, false, evictedHeadOf(book, OLD, sha(OLD)));
    const newHead = 'f'.repeat(40);
    const fresh = decideGreenIntake(receipt(newHead), { head: newHead, state: 'OPEN', draft: false, roundCap: false }, undefined, {}, 3, false, evictedHeadOf(book, OLD, newHead));
    const seen = { boarded: [...boarded].sort(), queueLeft: queue.read().map((l) => l.pr), evictRows: evictRows.map((r) => ({ pr: r.pr, code: r.code, count: r.count, to: r.to })),
      disposition: disposition.map((r) => ({ pr: r.pr, owner: r.owner, cls: r.cls })), cards: cards.length, again, sameHead, fresh };
    ctx.recorder.event('train-stale-pr-evict', seen);
    const f: string[] = [];
    if (boarded.includes(OLD)) f.push(`the old same-cause PR #${OLD} still boarded`);
    if (seen.queueLeft.includes(OLD)) f.push(`#${OLD} is still in the queue file`);
    if (evictRows.length !== 1 || evictRows[0]!.pr !== OLD || evictRows[0]!.code !== 'stale-head' || evictRows[0]!.count !== 3 || evictRows[0]!.to !== se.owner) f.push(`train.stale-evict rows ${JSON.stringify(seen.evictRows)}`);
    if (disposition.length !== 1 || disposition[0]!.pr !== OLD || disposition[0]!.owner !== 'BRD') f.push(`BRD disposition rows ${JSON.stringify(seen.disposition)}`);
    if (cards.length !== 1 || !cards[0]!.startsWith('BRD:')) f.push(`cards ${JSON.stringify(cards)}`);
    for (const pr of [NEW, MIXED, UNKNOWN]) if (!boarded.includes(pr)) f.push(`#${pr} must be untouched and board (new / mixed causes / unknown age)`);
    if (again.length) f.push(`a second sweep with no new refusal evicted again: ${JSON.stringify(again)}`);
    if (sameHead !== 'stale-evicted') f.push(`green intake re-admits the evicted head: ${String(sameHead)}`);
    if (fresh !== 'admit') f.push(`green intake refuses a NEW head of the evicted PR: ${String(fresh)}`);
    return f.length ? { ok: false, reason: f[0]!, diff: f.join('; ') } : { ok: true };
  },
}];
