// SPOT-EDGE (gate · review · relay · land) — five spot-reclaim edges walked over the REAL code paths, synthetic events only at the
// external boundaries (the gate host's poll answer · the ssh exit of a vanished spot · the relay HTTP transport · the shard host answer
// · the clock). 🔗 SPOT-EDGE-SCENES (0.4.12 P0). Live by default — no shadow mode. Fake hosts only (spot-a · spot-b · wk-a).
//
// ⓔ SPOT-EDGE-E  a light pregate running on a spot that is reclaimed — the conductor's pregate node (graph-nodes.ts nodePregate)
//                must re-run the SAME PR on another gate host with ONE ledger row and ONE pass receipt (no duplicate) — and it should do it
//                when the spot's going-away fact lands, not after the full pregate timeout.
// ⓕ SPOT-EDGE-F  a gate's test shards partly lost with their spot — the production planner/reducer (scripts/release-loop/gate-shard-
//                dispatch.ts) reuses the complete receipts and re-runs only the lost shards on a live host.
// ⓗ SPOT-EDGE-H  a review placed on a spot through the HQ relay (#45354) whose spot vanishes mid-review (ssh 255) — placeSelfReview
//                (review-placement.ts) moves it to another spot, or ends «retry wait» (EX_TEMPFAIL) — never a reviewer failure row.
// ⓘ SPOT-EDGE-I  the HQ relay drops mid-turn / is unreachable / answers 401 for an expired brain-relay lease — the relay client
//                (brain-relay/client.ts) retries once, skips a dead relay for its window and falls back; an expired lease is renewed.
// ⓞ SPOT-EDGE-O  a land-train car whose check shard runs on a spot that is reclaimed — the train body (land-graph/train/body.ts)
//                re-hosts the shard on the next pool host inside the same check (cars land on their PREGATE receipt) · an all-spot
//                pool sends the cars back with no culprit.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import type { BrainChoice } from '../../../kit/brain-door/door.js';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps, type ConductorPorts, type PregateRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { placedReviewArgv, placedReviewBrain, relayReviewChoice, REVIEW_BRAIN_ENV } from '../../../agent-substrate/review-brain-placement.js';
import { EX_TEMPFAIL, loadReviewPlacementPolicy, placeSelfReview, type PlacementHost, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import { runLandTrain, type PoolHost, type ShardResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { gateShardRerouteScenario, simGateShardHostReroute } from '../../gate-shard-host-reroute.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..');
const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
type Outcome = { ok: true } | { ok: false; reason: string; diff: string };
const gap = (reason: string, observed: unknown): Outcome => ({ ok: false, reason, diff: `${reason} — observed ${JSON.stringify(observed).slice(0, 1800)}` });

// ── ⓔ pregate on a reclaimed spot ────────────────────────────────────────────────────────────────────────────────────
export const E_GAP = 'a pregate running on a reclaimed spot is not requeued when its going-away fact lands — it waits the full pregate timeout';
export async function observeEdgeE(universe: string, seed: number) {
  const policy = loadFleetConductorPolicy();
  const dir = join(universe, 'conductor'); mkdirSync(dir, { recursive: true });
  const PR = 45000 + seed;
  const HEAD = (seed.toString(16) + 'e'.repeat(40)).slice(0, 40);
  const t0 = new Date('2026-12-11T12:00:00Z');
  const row: PregateRow = { pr: PR, cell: 'EDGE-E-CELL', world: 'fleet', version: '0.4.12', state: 'queued', tried: [], requeues: 0, at: t0.toISOString() };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { [String(PR)]: row } }));
  let gone = false;
  const starts: Array<{ pr: number; host: string }> = [];
  const results = new Map<string, { rc: number; lastLine: string }>();   // host → the gate's answer (a reclaimed spot never answers)
  const ports = {
    boards: () => ['0.4.12'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
    hosts: (purpose: string) => (purpose === policy.pregate.purpose ? ['spot-a', 'spot-b'] : []),
    accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'sim' }), readBatch: () => null,
    pregateStart: (pr: number, host: string) => { starts.push({ pr, host }); return { ok: true, detail: 'started' }; },
    pregatePoll: (pr: number) => { const r = readLedger(d(0)).pregates[String(pr)]; return r?.host ? results.get(r.host) ?? null : null; },
    prView: () => ({ state: 'OPEN', head: HEAD, isDraft: true }), prReady: () => true, mail: () => false,
    preemptible: (h: string) => h.startsWith('spot-'),
    goingAway: (h: string) => gone && h === 'spot-a',
  } as unknown as ConductorPorts;
  function d(min: number): ConductorDeps { return { now: new Date(t0.getTime() + min * 60_000), dir, runId: 'sim', policy, ports }; }
  nodePregate(d(0));                                  // ① placed on spot-a
  const first = readLedger(d(0)).pregates[String(PR)]!;
  gone = true;                                        // ② spot-a reclaimed mid-ratchet (the watch wrote its going-away fact)
  nodePregate(d(2));
  const afterNotice = readLedger(d(2)).pregates[String(PR)]!;
  const timeoutMin = Math.ceil(policy.pregate.timeoutSec / 60) + 1;
  nodePregate(d(timeoutMin));                         // ③ past the pregate timeout: «no result (lost)» → requeue → spot-b
  const afterTimeout = readLedger(d(timeoutMin)).pregates[String(PR)]!;
  results.set('spot-b', { rc: 0, lastLine: JSON.stringify({ status: policy.pregate.passStatus, head: HEAD }) });
  nodePregate(d(timeoutMin + 5));                     // ④ spot-b passes the same head
  const l = readLedger(d(timeoutMin + 5));
  const rows = Object.values(l.pregates).filter(r => r.pr === PR);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as Record<string, unknown>);
  const passEvents = events.filter(e => e.kind === 'pregate-done' && e.pr === PR && e.verdict === 'pass').length;
  return {
    firstHost: first.host ?? null,
    afterNotice: { state: afterNotice.state, host: afterNotice.host ?? null },
    afterTimeout: { state: afterTimeout.state, host: afterTimeout.host ?? null, requeues: afterTimeout.requeues },
    final: { rows: rows.length, state: rows[0]?.state ?? null, head: rows[0]?.head ?? null, sameHead: rows[0]?.head === HEAD, passEvents },
    starts: starts.map(s => s.host),
  };
}

// ── ⓕ shards partly lost ─────────────────────────────────────────────────────────────────────────────────────────────
export function observeEdgeF(seed: number) {
  const HEAD = 'a'.repeat(40); const BASE = 'b'.repeat(40);
  const n = 4 + (seed % 3);
  const shards = Array.from({ length: n }, (_, i) => ({ id: `pod-${i}`, files: [`src/edge-${i}.test.ts`] }));
  const host = (id: string, available = true) => ({ id, platform: 'linux' as const, available, reserved: false });
  // round 1: three linux hosts · spot-b is reclaimed under its shards (no result comes back)
  const r1 = simGateShardHostReroute(gateShardRerouteScenario({ head40: HEAD, base40: BASE, shards, receipts: [],
    hosts: [host('spot-a'), host('spot-b'), host('wk-a')] }, []));
  const lost = r1.hostCalls.filter(c => c.host === 'spot-b').map(c => c.shardId);
  const results1 = r1.hostCalls.filter(c => c.host !== 'spot-b').map(c => ({ shardId: c.shardId, host: c.host, status: 'complete' as const, failureIds: [], errorIds: [] }));
  const r1b = simGateShardHostReroute(gateShardRerouteScenario({ head40: HEAD, base40: BASE, shards, receipts: [],
    hosts: [host('spot-a'), host('spot-b'), host('wk-a')] }, results1));
  // round 2: the same head again · spot-b is gone from the pool · round 1's receipts are on the desk
  const results2 = lost.map(id => ({ shardId: id, host: 'spot-a', status: 'complete' as const, failureIds: [], errorIds: [] }))
    .concat(lost.map(id => ({ shardId: id, host: 'wk-a', status: 'complete' as const, failureIds: [], errorIds: [] })));
  const r2 = simGateShardHostReroute(gateShardRerouteScenario({ head40: HEAD, base40: BASE, shards, receipts: r1b.receipts,
    hosts: [host('spot-a'), host('spot-b', false), host('wk-a')] }, results2));
  return {
    round1: { status: r1b.reduction.status, lost },
    round2: { rerun: r2.hostCalls.map(c => c.shardId).sort(), onGone: r2.hostCalls.filter(c => c.host === 'spot-b').length,
      reused: r2.actions.filter(a => a.kind === 'reuse').length, status: r2.reduction.status, receipts: r2.receipts.length, shards: n },
  };
}

// ── ⓗ relayed review on a vanished spot ──────────────────────────────────────────────────────────────────────────────
export async function observeEdgeH(universe: string, seed: number, notice = false) {
  const prev = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = join(universe, 'state'); mkdirSync(process.env.ELANOUS_STATE_DIR, { recursive: true });
  try {
    const PR = 45301 + 2 * seed;   // keep a claude-acp-only mix so the PR number does not change the reviewer
    const mix = () => ({ ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 0 } });
    const decision = decideReviewer({ pr: PR, policy: mix(), signals: {
      codexLevel: 'L0', claude: { account: 'default', home: null, unmeasured: false, looked: [] }, geminiBlocked: null, grokUsable: false, weeklyUsableAt: () => false } });
    const HQ = 'hq-sim';
    const runOnce = async (hosts: PlacementHost[], vanished: ReadonlySet<string>) => {
      const dispatched: string[] = []; const retryFailures: string[] = []; const fails: string[] = []; const logs: string[] = [];
      const choice = (host: string): BrainChoice => ({ ok: false, role: 'review', host, refused: `not signed in on ${host}`, skipped: [], allOut: true } as BrainChoice);
      const deps: PlacementRunDeps = {
        place: ({ candidates }) => candidates.map(c => c.host),
        interrupted: host => notice && vanished.has(host) && dispatched.includes(host),
        hosts: () => ({ localCap: 0, hosts }), isHq: () => true, brainChoices: () => (host) => choice(host),
        relayFor: () => (host, reviewer) => relayReviewChoice({ reviewer, host,
          hostKind: host.startsWith('spot-') ? { kind: 'relay', why: 'name spot-*' } : { kind: 'permanent', why: 'not a spot' },
          backends: loadReviewPlacementPolicy().relay!.backends, backendEnabled: () => true, pin: { url: 'http://100.64.0.1:7841', why: 'serving' } }),
        recordRetryFailure: (_pr, _h, reviewer, reason) => { retryFailures.push(`${reviewer}: ${reason}`); },
        // the ssh transport: a reclaimed spot drops the connection (255) the moment the review body runs
        ssh: (host, command) => {
          // A placed review counts only when its files and ledger rows came back (REVIEW-PLACEMENT-OUTBOX-RC-FU): a living spot hands them over.
          if (!command.includes(' self review ')) return vanished.has(host) ? { rc: 255 } : command.includes('tar -cf -') ? { rc: 0, stdout: Buffer.from('rows') } : { rc: 0 };
          const raw = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
          placedReviewBrain({ [REVIEW_BRAIN_ENV]: raw } as unknown as NodeJS.ProcessEnv);
          dispatched.push(host);
          return { rc: vanished.has(host) ? (notice ? 1 : 255) : 0 };
        },
        localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
        mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => `edge-h-${seed}`,
        sleep: async () => false, log: (event) => logs.push(event), now: () => Date.parse('2026-12-11T22:00:00+09:00'),
        fail: why => { fails.push(why); },
      } as PlacementRunDeps;
      const arg = String(PR);
      const rc = await placeSelfReview({ localHost: HQ, reviewArgv: [arg, '--json'], prArgs: [arg], env: {} as NodeJS.ProcessEnv, policy: { ...loadReviewPlacementPolicy(), localSlots: {} },
        brain: { reviewer: decision.reviewer!, decision }, remoteArgv: b => placedReviewArgv(arg, ['--json'], ['--json'], b, false), takeResults: () => {} }, deps);
      return { rc, dispatched, retryFailures: retryFailures.length, fails: fails.map(f => f.slice(0, 120)), fallback: logs.includes('fallback') };
    };
    const two = await runOnce([{ host: HQ, cap: 0, load1: 40, ncpu: 18 }, { host: 'spot-a', cap: 1, load1: 0.1, ncpu: 8 }, { host: 'spot-b', cap: 1, load1: 0.5, ncpu: 8 }], new Set(['spot-a']));
    const one = await runOnce([{ host: HQ, cap: 0, load1: 40, ncpu: 18 }, { host: 'spot-a', cap: 1, load1: 0.1, ncpu: 8 }], new Set(['spot-a']));
    return { reviewer: decision.reviewer, two, one: { rc: one.rc, tempfail: one.rc === EX_TEMPFAIL, retryFailures: one.retryFailures, fallback: one.fallback, fails: one.fails } };
  } finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
}
export const H_GAP = 'a relayed review whose only spot vanished (ssh 255) does not end retry wait — it advances to another reviewer or fails';

// ── ⓘ relay disconnect · relay down · expired lease ──────────────────────────────────────────────────────────────────
export const I_GAP = 'an expired brain-relay lease (relay 401) is never renewed — every turn falls back to the own brain until a human re-leases';
const ndjson = (lines: unknown[]) => new Response(lines.map(l => JSON.stringify(l)).join('\n'), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
export async function observeEdgeI(seed: number) {
  _resetRelayClientForTest();
  let t = Date.parse('2026-12-11T12:00:00Z');
  const okTurn = (text: string) => ndjson([{ admitted: { ref: 'claude:sim', waitedMs: 0 } }, { event: { type: 'text', delta: text } }, { done: true }]);
  const fbProvider: LLMProvider = { name: 'fallback-sim', defaultModel: 'fb', available: () => true,
    async *chat() { yield 'FB'; }, async *streamChat(): AsyncGenerator<LLMStreamEvent> { yield { type: 'text', delta: 'FB' }; } } as unknown as LLMProvider;
  const turn = async (fetchImpl: (n: number) => Response | Promise<Response>, token: () => string) => {
    let calls = 0; const logs: string[] = [];
    const p = makeHqRelayProvider('claude', { url: () => `http://relay-sim-${seed}:7841`, token, now: () => t, downForMs: 60_000, restartWaitMs: 0, turnTimeoutMs: () => 5_000,
      fallback: async () => ({ provider: fbProvider, model: 'fb' }), log: (e) => logs.push(e),
      fetch: (async () => fetchImpl(calls++)) as unknown as typeof fetch });
    let out = '';
    for await (const e of p.streamChat!([{ role: 'user', content: 'hi' }], {})) if (e.type === 'text') out += e.delta;
    return { out, calls, retried: logs.includes('retry'), fallback: logs.includes('fallback') };
  };
  // ① HQ cut mid-turn (no done frame) once → retried once → answered by the relay
  const cut = await turn(n => (n === 0 ? ndjson([{ admitted: { ref: 'x' } }, { event: { type: 'text', delta: 'half' } }]) : okTurn('R')), () => 'tok');
  // ② relay unreachable, the wait for a swap over → fallback · skipped inside its window (no call) · tried again after it
  const down1 = await turn(() => { throw new TypeError('fetch failed: ECONNREFUSED'); }, () => 'tok');
  t += 30_000; const down2 = await turn(() => okTurn('R'), () => 'tok');
  t += 61_000; const down3 = await turn(() => okTurn('R'), () => 'tok');
  // ③ the brain-relay lease expired: the relay answers 401 — the turn falls back; nothing renews the lease, so the next turns too
  const expired = () => 'expired-token';
  const auth = (_n: number) => new Response(JSON.stringify({ error: { code: 'unauthorized', detail: 'bad bearer' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  const e1 = await turn(auth, expired); t += 120_000; const e2 = await turn(auth, expired); t += 600_000; const e3 = await turn(auth, expired);
  _resetRelayClientForTest();
  return {
    cut: { out: cut.out, calls: cut.calls, retried: cut.retried, fallback: cut.fallback },
    down: [down1, down2, down3].map(x => ({ out: x.out, calls: x.calls })),
    expired: [e1, e2, e3].map(x => ({ out: x.out, calls: x.calls, fallback: x.fallback })),
  };
}

// ── ⓞ a land-train car whose check shard runs on a reclaimed spot ───────────────────────────────────────────────────
export async function observeEdgeO(universe: string, seed: number, poolHosts: PoolHost[], tag: string) {
  const policy = parseLandTrainPolicy(readFileSync(join(REPO_ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
  const prsIn = [1800 + seed * 10 + 1, 1800 + seed * 10 + 2];
  const cars: Car[] = prsIn.map(pr => { const head = pr.toString(16).padStart(40, '0'); return { pr, head, files: [`src/o-${pr}.ts`], changedLines: 40, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim` }; });
  const landed: number[] = []; const receiptsUsed: string[] = []; const ledger: Record<string, unknown>[] = []; let clock = 0;
  const idOf = (prs: Iterable<number>) => 't:' + [...new Set(prs)].sort((a, b) => a - b).join('.');
  const treeOf = (id: string) => id.slice(2).split('.').filter(Boolean).map(Number);
  const ports: TrainPorts = {
    async main() { return idOf(landed); },
    async build(base, cs) { return { commit: idOf([...treeOf(base), ...cs.map(c => c.pr)]), merged: [...cs], conflicts: [] }; },
    async check() { clock += 300_000; return { verdict: 'green', detail: 'sim green', signature: '' }; },
    async land(c, receipt) { landed.push(c.pr); receiptsUsed.push(receipt.prs[String(c.pr)] ?? ''); clock += 60_000; return { landed: true, detail: 'sim land', mergeSha: idOf(landed) }; },
    now: () => clock, ledger: (e) => { ledger.push(e); }, lesson: () => {},
    shards: {
      async pool() { return poolHosts; },
      // the shard host answer: a reclaimed spot never reports (preempted) · a live host measures green
      async run(kind, host): Promise<ShardResult> { clock += 300_000; return host.spot && host.host.startsWith('spot-a') || (host.spot && poolHosts.every(h => h.spot)) ? { verdict: 'preempted', detail: `${kind} host ${host.host} preempted` } : { verdict: 'green', detail: 'sim green', signature: '' }; },
    },
    sameTree: async (a, b) => a === b, history: () => [],
  };
  const res = await runLandTrain(cars, ports, policy, { root: join(universe, `train-${tag}`) });
  return { status: res.status, landed: res.landed.map(x => x.pr).sort(), culprits: res.culprits.length, sentBack: res.sentBack.map(x => x.pr).sort(),
    rehost: ledger.filter(e => e.event === 'train.shard-rehost').length, receipts: receiptsUsed.length, expectPrs: prsIn };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-EDGE-E',
    title: 'a pregate on a reclaimed spot re-runs the same head on another gate host with one row and one pass receipt — at the going-away fact',
    async run(ctx: SimWorldScenarioContext) {
      const o = await observeEdgeE(join(ctx.universeRoot, `edge-e-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge-e', o as unknown as Record<string, unknown>);
      // the recovery part (eventually · same head · zero duplicate receipts) must hold — else it is a regression, not the known gap
      if (!(o.firstHost === 'spot-a' && eq(o.afterTimeout, { state: 'running', host: 'spot-b', requeues: 1 }) && eq(o.final, { rows: 1, state: 'pass', head: o.final.head, sameHead: true, passEvents: 1 })))
        return { ok: false, reason: 'a pregate lost with its spot did not re-run once on another gate host with a single pass receipt', diff: JSON.stringify(o) };
      if (o.afterNotice.host === 'spot-a' && o.afterNotice.state === 'running') return gap(E_GAP, o);
      return { ok: true };
    },
  },
  {
    id: 'SPOT-EDGE-F',
    title: 'test shards lost with their spot: only those shards re-run on a live host, the complete receipts are reused',
    async run(ctx) {
      const o = observeEdgeF(ctx.seed);
      ctx.recorder.event('spot-edge-f', o as unknown as Record<string, unknown>);
      const ok = o.round1.status !== 'complete' && o.round1.lost.length > 0 && eq(o.round2.rerun, [...o.round1.lost].sort()) && o.round2.onGone === 0
        && o.round2.reused === o.round2.shards - o.round1.lost.length && o.round2.status === 'complete';
      return ok ? { ok: true } : { ok: false, reason: 'a partly lost shard set did not re-run only the lost shards', diff: JSON.stringify(o) };
    },
  },
  {
    id: 'SPOT-EDGE-H',
    title: 'a relayed review whose spot vanishes mid-review moves to another spot — or ends retry wait — never a reviewer failure',
    async run(ctx) {
      const o = await observeEdgeH(join(ctx.universeRoot, `edge-h-s${ctx.seed}`), ctx.seed);
      ctx.recorder.event('spot-edge-h', o as unknown as Record<string, unknown>);
      if (!(o.two.rc === 0 && eq(o.two.dispatched, ['spot-a', 'spot-b']) && o.two.retryFailures === 0 && !o.two.fallback))
        return { ok: false, reason: 'a relayed review did not move off its vanished spot to the next spot', diff: JSON.stringify(o) };
      if (!(o.one.tempfail && o.one.retryFailures === 0 && !o.one.fallback)) return gap(H_GAP, o);
      return { ok: true };
    },
  },
  {
    id: 'SPOT-EDGE-I',
    title: 'the HQ relay cut mid-turn is retried once · a dead relay is skipped for its window then retried · an expired relay lease is renewed',
    async run(ctx) {
      const o = await observeEdgeI(ctx.seed);
      ctx.recorder.event('spot-edge-i', o as unknown as Record<string, unknown>);
      const transportOk = eq(o.cut, { out: 'R', calls: 2, retried: true, fallback: false })
        && eq(o.down, [{ out: 'FB', calls: 1 }, { out: 'FB', calls: 0 }, { out: 'R', calls: 1 }]);
      if (!transportOk) return { ok: false, reason: 'the relay client did not retry a cut turn once and skip a dead relay for its window', diff: JSON.stringify(o) };
      if (o.expired.every(x => x.out === 'FB' && x.fallback)) return gap(I_GAP, o);
      return { ok: true };
    },
  },
  {
    id: 'SPOT-EDGE-O',
    title: 'a land-train check shard on a reclaimed spot is re-hosted inside the same check — the cars land on their receipts · an all-spot pool sends them back, no culprit',
    async run(ctx) {
      const mixed = await observeEdgeO(ctx.universeRoot, ctx.seed, [{ host: 'spot-a', spot: true }, { host: 'wk-a', spot: false }], `mixed-s${ctx.seed}`);
      const allSpot = await observeEdgeO(ctx.universeRoot, ctx.seed, [{ host: 'spot-a', spot: true }, { host: 'spot-b', spot: true }], `spot-s${ctx.seed}`);
      ctx.recorder.event('spot-edge-o', { mixed, allSpot } as unknown as Record<string, unknown>);
      const ok = eq(mixed.landed, mixed.expectPrs) && mixed.culprits === 0 && mixed.rehost > 0 && mixed.receipts === 2
        && allSpot.landed.length === 0 && allSpot.culprits === 0 && eq(allSpot.sentBack, allSpot.expectPrs);
      return ok ? { ok: true } : { ok: false, reason: 'a spot-reclaimed train shard was not re-hosted (or an all-spot pool blamed a car)', diff: JSON.stringify({ mixed, allSpot }) };
    },
  },
];
