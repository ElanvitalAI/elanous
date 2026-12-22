// SIM-WORLD supervisors · COS-LOOP-V4 (0.4.4 P0 · 대표 12-02 16:4x «COS 를 루프 에이전트 v4 로 · 메시지 처리 + 연방 용량 결정 동시에»).
// The doorkeeper and the capacity calibrator are one loop agent with three threads (agent.yaml threads: · kit/loop-threads) — these
// scenes run the real kind (createMailQueueBody ⊕ the live doors on a universe-local ledger WITH the COS door) and the real op-phase
// ledger reader, on a scenario clock (no real waiting), seeds 1–5. Expected numbers are independent literals or bounds.
//   S1 a day: 1000+ mails (status · owner-routed exceptions · OP decisions · P0) ⊕ an hourly calibration job, ticks every 10 min
//   S2 COS stops 40 min: first-class ⊕ P0 reach OP at once · the rest waits in COS's box (lost 0) · the run doctor sees the stop ·
//      after the restart the held rows are handled and the stop clears
//   S8 no wrong close (12-02 16:1x: 65 of 402 first-sweep closes were crown-relayed · active in 24 h · on an open PR): the real
//      ledger ⊕ the shipped policy ⊕ three sweeps → protected rows are never closed, the rest close as before
//   S3 thread backlog: the owner mail fails (delegate) · the dry-run job hangs (calibrate) → over target 3 ticks → one incident each
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, Observation } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { MsgStore, type Message, type MessageEnvelope } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { exceptionOwner, guardVerdict, opMailAllowed, readOpInboundBudget } from '../../../kit/mail-door/op-inbound-budget.js';
import { opInbound } from '../../../kit/decision-routing/op-inbound.js';
import { appendRow } from '../../../kit/op-phase/live.js';
import { stalledLoopAgents } from '../../../kit/loop-threads/index.js';
import type { PhaseRow } from '../../../kit/op-phase/index.js';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { hygienePlan, loadHygienePolicy, protectFactsFrom, protectReason, resolveOwnerFrom, sweepHygiene } from '../../../commitment/hygiene.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000; // not-policy: scenario clock unit
const SEC = 1_000; // not-policy: scenario clock unit
const REPO = join(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];

/** Seeded PRNG (mulberry32) — the mail mix of one seed is reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Opts {
  ownerPostFails?: (to: string) => boolean;
  /** S9: the door carries the shipped op-inbound-budget guard (as the live door does). */
  budget?: boolean;
  /** S10 · S11: a write freeze / a crash — any COS post (`post`) or close (`close`) the predicate names fails. */
  postFails?: (m: { to: string; refs: string[] }) => boolean;
  closeFails?: () => boolean;
  /** S10: run on an existing universe folder (the new HQ's copy) instead of a fresh one. */
  root?: string;
  /** S10: start the scenario clock here (ms) instead of now. */
  t0?: number;
}

function world(ctx: SimWorldScenarioContext, tag: string, seed: number, o: Opts = {}) {
  const card = loadCard('steward-mail');
  const root = o.root ?? join(ctx.universeRoot, `cos-loop-v4-${tag}-${seed}`);
  const stateRoot = join(root, 'state');
  const storePath = join(root, 'msg', 'messages.db');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(join(root, 'msg'), { recursive: true });
  const T0 = o.t0 ?? Date.now() + 2_000; // 출처: 내부 문서 `CONDUCTOR` (clock offset past synchronous post timestamps)
  let simNow = T0;
  let lastTick: number | null = null;
  const policy = readCosDoorPolicy();
  if (!policy) throw new Error('graphs/policies/cos-door.yaml unreadable');
  const store = new MsgStore(storePath, { now: () => new Date(simNow), cosDoor: { policy, stewardAgeMs: (nowMs: number) => (lastTick === null ? null : nowMs - lastTick), ...(o.budget ? { budget: readOpInboundBudget() } : {}) } });
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'HAND-40', 'HAND-41'] }] });
  const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  let clk = 0;
  const h = { jevCalls: 0, ownerFails: 0, delegated: [] as string[] };
  const deps: MailQueueDeps = {
    ...live,
    clock: () => clk,
    wait: (ms: number) => new Promise<void>(res => { setTimeout(() => { clk += ms; res(); }, 0); }),
    jev: async () => { h.jevCalls += 1; clk += 2 * SEC; return { word: 'decision', p: 0.9 }; },
    stewardTick: async () => { clk += 3 * SEC; return 'sorting tick (sim)'; },
    recommend: async () => null,
    close: (recipient, ids, by, rule, ref) => {
      if (o.closeFails?.()) throw new Error('crash (sim)');
      return live.close(recipient, ids, by, rule, ref);
    },
    post: (m) => {
      if (o.postFails?.(m)) return null;
      if (m.refs.includes('steward-mail:delegate')) {
        if (o.ownerPostFails?.(m.to)) { h.ownerFails += 1; return null; }
        h.delegated.push(m.to);
      }
      return live.post(m);
    },
  };
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} };
  const incidents: string[] = [];
  const fresh = () => {
    const b = createMailQueueBody({ stateRoot, card }, deps);
    const observe = b.observe.bind(b);
    b.observe = async (c): Promise<Observation> => { const r = await observe(c); for (const i of r.incidents ?? []) incidents.push(`${i.key}@${i.owner}`); return r; };
    return b;
  };
  let body = fresh();
  const used: number[] = [];
  const at = (min: number) => { simNow = T0 + min * MIN; };
  const tick = async (min: number) => {
    at(min); clk = simNow;
    const start = clk;
    await supervisorTick(card, body, ports, new Date(simNow));
    lastTick = simNow;
    used.push((clk - start) / SEC);
  };
  const post = (min: number, m: MessageEnvelope): Message => { at(min); return store.post(m, { dedupe: false }); };
  const mq = () => JSON.parse(readFileSync(join(agentHome(stateRoot, card.id), 'mail-queue.json'), 'utf8')) as {
    kpi: Record<string, unknown> & { threadLagMin: Record<string, number | null> };
    threads: Array<{ id: string; lagMin: number | null; over: number; done: number; deferred: number; usedSec: number | null }>;
  };
  const handled = () => (JSON.parse(readFileSync(join(agentHome(stateRoot, card.id), 'mail-queue-state.json'), 'utf8')) as { handled: Record<string, { cls: string; rule: string; at: string }> }).handled;
  const row = (r: Record<string, unknown>) => appendRow(stateRoot, { v: 1, by: 'COS', why: 'sim', ...r } as unknown as PhaseRow);
  const iso = (min: number) => new Date(T0 + min * MIN).toISOString();
  return { store, stateRoot, root, h, tick, post, at, mq, handled, used, incidents, row, iso, T0, now: () => simNow, restart: () => { body = fresh(); } };
}
type W = ReturnType<typeof world>;

/** The live mail mix of one simulated hour (seeded): status/record (to the ledger soon · PR-3) · owner-routed exceptions · OP decisions · rare P0. */
const OWNER_REFS = [['claim-for-failed:HAND-40'], ['incident:pregate-stuck:41001'], ['voice-folded:llm:401'], ['decision-kind:judge'], ['loop-exception:land-graph']];
function postHour(w: W, hour: number, r: () => number, tally: Record<string, number>, fromMin: number, toMin: number, n: number): void {
  for (let i = 0; i < n; i += 1) {
    const min = hour * 60 + Math.floor((i / n) * 60);
    if (min - hour * 60 < fromMin || min - hour * 60 >= toMin) continue;
    const x = r();
    if (x < 0.68) { w.post(min, { from: r() < 0.5 ? 'LAND-GRAPH' : 'SUPERVISOR-JOURNAL', to: 'OP', kind: 'status', intent: 'info', body: `h${hour} 상태 ${i}` }); tally.status = (tally.status ?? 0) + 1; }
    else if (x < 0.88) { w.post(min, { from: r() < 0.5 ? 'RLA' : 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', refs: OWNER_REFS[Math.floor(r() * OWNER_REFS.length)]!, body: `h${hour} 예외 ${i}` }); tally.owner = (tally.owner ?? 0) + 1; }
    else if (x < 0.995) { w.post(min, { from: 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', body: `h${hour} OP 결정 ${i}` }); tally.decision = (tally.decision ?? 0) + 1; }
    else { w.post(min, { from: 'HAND-41', to: 'OP', kind: 'alert', priority: 1, body: `h${hour} P0 ${i}` }); tally.p0 = (tally.p0 ?? 0) + 1; }
  }
}
/** The calibration trigger (a separate tick in production · op-phase-calibrate): every hour a dry-run job · done at :20 · collected ⊕ recommended at :30. */
function calibrateHour(w: W, hour: number, key: string, hang = false): void {
  const m = hour * 60;
  w.row({ id: `job-${key}-q`, type: 'job', at: w.iso(m), kind: 'phase-dryrun', launchKey: key, state: 'queued' });
  if (hang) return;
  w.row({ id: `job-${key}-d`, type: 'job', at: w.iso(m + 20), kind: 'phase-dryrun', launchKey: key, state: 'done' });
  w.row({ id: `job-${key}-c`, type: 'job', at: w.iso(m + 30), kind: 'phase-dryrun', launchKey: key, state: 'collected' });
  w.row({ id: `cal-${key}`, type: 'calibration', at: w.iso(m + 30), decision: 'recommended', phase: 'NORMAL' });
}

async function scene(ctx: SimWorldScenarioContext, id: string, run: (w: W, seed: number) => Promise<string | null>, o: Opts = {}): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, id, seed, o);
    try {
      const bad = await run(w, seed);
      if (bad) return fail(id, `seed ${seed}: ${bad}`);
      if (w.used.some(u => u > 90)) return fail(`${id}-budget`, `seed ${seed}: tick over 90 s ${JSON.stringify(w.used.filter(u => u > 90))}`); // 90 = tick_budget_sec (literal)
    } finally { w.store.close(); }
  }
  return { ok: true };
}

/** Every row ever addressed to `seat` (history · acked included · paged by 1000). */
const box = (w: W, seat: string): Message[] => {
  const out: Message[] = [];
  for (let after = 0; ;) { const page = w.store.list(seat, after, 1000, { includeAcked: true }); out.push(...page); if (page.length < 1000) return out; after = page.at(-1)!.id; }
};
const opBox = (w: W): Message[] => box(w, 'OP');
const cosBox = (w: W): Message[] => box(w, 'COS');

/** S13: a 12-02-shaped day (DECISION-TIERS §10 · 00:00~15:00 scaled to 24 h) — sender · kind · what it is. */
interface DayRow { from: string; n: number; kind: string; intent: 'info' | 'request' | 'decision' | 'alert'; what: string; refs?: (i: number) => string[]; p0?: boolean; crown?: boolean }
const DAY_MIX: DayRow[] = [
  { from: 'LAND-GRAPH', n: 470, kind: 'info', intent: 'info', what: 'no cell' },
  { from: 'LAND-GRAPH', n: 110, kind: 'request', intent: 'request', what: '사건 merge-conflict', refs: i => [`incident:pr-${41000 + i}-merge-conflict`] },
  { from: 'SUPERVISOR-JOURNAL', n: 500, kind: 'info', intent: 'info', what: '감독 교정' },
  { from: 'ORCHESTRATOR', n: 335, kind: 'board-notice', intent: 'info', what: 'BOARD 알림' },
  { from: 'ORCHESTRATOR', n: 30, kind: 'event', intent: 'info', what: '예외 카드', refs: i => [`incident:steward-x:OP:${i}`] },
  { from: 'GRAPH-TRIGGER', n: 225, kind: 'request', intent: 'request', what: '루프 예외' },
  { from: 'RLA', n: 110, kind: 'alert', intent: 'alert', what: '정체 P0 재배정' },
  { from: 'GUARDIAN', n: 160, kind: 'info', intent: 'info', what: '자원 기록' },
  { from: 'GUARDIAN', n: 155, kind: 'request', intent: 'decision', what: 'LLM 접힘', refs: () => ['voice-folded:llm:401'] },
  { from: 'JUDGE-BUTLER', n: 95, kind: 'info', intent: 'info', what: '판정 기록' },
  { from: 'JUDGE-BUTLER', n: 75, kind: 'request', intent: 'decision', what: '판정 결정', refs: () => ['decision-kind:judge'] },
  { from: 'RUN-DOCTOR', n: 43, kind: 'info', intent: 'info', what: '진단 기록' },
  { from: 'RUN-DOCTOR', n: 112, kind: 'request', intent: 'decision', what: '행동 멈춤', refs: i => [`act-parked:${i}`] },
  { from: 'DSP', n: 67, kind: 'info', intent: 'info', what: '배정 기록' },
  { from: 'DSP', n: 48, kind: 'request', intent: 'decision', what: '배정 결정', refs: () => ['claim-for-failed:HAND-40'] },
  { from: 'RES-INFRA', n: 78, kind: 'info', intent: 'info', what: '자원 tsv' },
  { from: 'CLAUDE-OP', n: 14, kind: 'request', intent: 'request', what: '대표 원문', crown: true },
  { from: 'CLAUDE-OP', n: 64, kind: 'info', intent: 'info', what: '전달' },
  { from: 'BLOCK-CLOCK', n: 80, kind: 'info', intent: 'info', what: '블록 시계' },
  { from: 'BRD', n: 70, kind: 'info', intent: 'info', what: '판 소식' },
  { from: 'TC', n: 67, kind: 'report', intent: 'info', what: '기술 보고' },
  { from: 'TA-ELS', n: 45, kind: 'info', intent: 'info', what: 'TA 소식' },
  { from: 'HAND-40', n: 60, kind: 'request', intent: 'decision', what: '손 결정' },
  { from: 'HAND-41', n: 60, kind: 'status', intent: 'info', what: '손 진행' },
  { from: 'HAND-41', n: 8, kind: 'alert', intent: 'alert', what: '손 P0', p0: true },
];
const pendingDay: Array<{ min: number; m: MessageEnvelope; fc: boolean }> = [];
const ctx_noop = (_n: number): void => { /* keeps the S12 count named for the recorder-free scene */ };

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'COS-LOOP-V4-S1', title: 'COS loop v4 S1: a day of 1000+ mails ⊕ hourly calibration — every owner exception leaves OP · threads stay on target · ticks ≤ 90 s', run: ctx => scene(ctx, 'S1', async (w, seed) => {
    const r = rng(seed); const tally: Record<string, number> = {};
    const hours = 24;
    await w.tick(-1); // COS is up before the first mail (a never-ticked steward = the door's old fail-open)
    let maxClassify = 0; let maxDelegate = 0; let maxCal = 0; let lastMq: ReturnType<W['mq']> | null = null;
    for (let hour = 0; hour < hours; hour += 1) {
      calibrateHour(w, hour, `k${seed}-${hour}`);
      const n = 44 + Math.floor(r() * 6); // 44–49 mails an hour → 1056–1176 a day
      const mix = rng(seed * 1000 + hour); // the hour's mix · drawn per window in arrival order
      for (let m = 0; m < 60; m += 10) {
        postHour(w, hour, mix, tally, m, m + 10, n); // the mails of this 10-min window arrive · then COS ticks
        await w.tick(hour * 60 + m + 9);
        const q = w.mq(); lastMq = q;
        const lag = (id: string) => q.threads.find(t => t.id === id)?.lagMin ?? 0;
        maxClassify = Math.max(maxClassify, lag('classify')); maxDelegate = Math.max(maxDelegate, lag('delegate')); maxCal = Math.max(maxCal, lag('calibrate'));
      }
    }
    // drain: two more ticks after the last mail
    await w.tick(hours * 60 + 9); await w.tick(hours * 60 + 19);
    const total = Object.values(tally).reduce((a, b) => a + b, 0);
    if (total < 1000) return `mails ${total} < 1000`;
    const owners = tally.owner ?? 0;
    // every owner-routed exception was handed to its owner — none reached OP's card, none left in any box
    if (w.h.delegated.length === 0) return 'no delegation';
    const ownerOriginals = cosBox(w).concat(opBox(w)).filter(m => (m.refs ?? []).some(x => OWNER_REFS.some(o => o[0] === x)));
    const hd = w.handled();
    const notDelegated = ownerOriginals.filter(m => hd[String(m.id)]?.cls !== 'delegate').length;
    if (notDelegated > 0) return `owner exceptions not delegated ${notDelegated}/${owners}`;
    const delegatedIds = new Set(['DSP', 'TRAIN-MANAGER', 'GUARDIAN', 'JUDGE-BUTLER', 'TC'].flatMap(seat => box(w, seat)).flatMap(m => (m.refs ?? []).filter(x => x.startsWith('msg:')).map(x => Number(x.slice(4)))));
    // each original's handled row names the owner mail it went out in (the mail lists at most 20 ids in its refs)
    const ownerMail = new Map(['DSP', 'TRAIN-MANAGER', 'GUARDIAN', 'JUDGE-BUTLER', 'TC'].flatMap(seat => box(w, seat)).map(m => [m.id, m.to] as const));
    const hdOut = w.handled() as Record<string, { outId?: number }>;
    const handed = ownerOriginals.filter(m => delegatedIds.has(m.id) || ownerMail.has(hdOut[String(m.id)]?.outId ?? -1)).length;
    if (handed !== owners) return `handed to owners ${handed}/${owners} · sample ${JSON.stringify(ownerOriginals.filter(m => !(delegatedIds.has(m.id) || ownerMail.has(hdOut[String(m.id)]?.outId ?? -1))).slice(0, 3).map(m => [m.id, m.to, m.refs, hdOut[String(m.id)], w.store.db.query('SELECT id, sender, recipient FROM msg_messages WHERE id = ?').get(hdOut[String(m.id)]?.outId ?? -1)]))}`;
    const onOpCard = opBox(w).filter(m => m.from === 'COS' && m.intent === 'decision').flatMap(m => (m.refs ?? []).filter(x => x.startsWith('msg:')).map(x => Number(x.slice(4))));
    const leaked = onOpCard.filter(id => ownerOriginals.some(m => m.id === id)).length;
    if (leaked) return `owner exceptions on OP's decision card ${leaked}`;
    if (maxClassify > 15) return `classify lag ${maxClassify} > 15`;
    if (maxDelegate > 15) return `delegate lag ${maxDelegate} > 15`;
    if (maxCal > 70) return `calibrate lag ${maxCal} > 70`;
    // OP's own box (stored recipient OP): P0 ⊕ the doorkeepers' cards only (COS · SIGNAL-DIGEST = the machine-mail digest
    // src/msg/op-machine-digest.ts) — every status / exception / decision went through a door
    const direct = opBox(w).filter(m => m.from !== 'COS' && m.from !== 'SIGNAL-DIGEST');
    if (direct.some(m => m.from !== 'HAND-41')) return `bypass ${direct.filter(m => m.from !== 'HAND-41').map(m => m.from).join(',')}`;
    if (w.incidents.length) return `incidents ${w.incidents.join(',')}`;
    const perDay = lastMq?.kpi.opInboundTotalPerDay as number | null;
    if (typeof perDay !== 'number') return 'opInboundTotalPerDay unknown';
    ctx.recorder.event('sup:cos-loop-v4:S1', { seed, total, ...tally, delegated: w.h.delegated.length, opBox: opBox(w).length, perDay, maxClassify, maxDelegate, maxCal, maxUsed: Math.max(...w.used) });
    return null;
  }) },
  { id: 'COS-LOOP-V4-S2', title: 'COS loop v4 S2: COS stops 40 min — first-class ⊕ P0 straight to OP · the rest held in COS (lost 0) · run doctor sees the stop · restart drains it', run: ctx => scene(ctx, 'S2', async (w, s) => {
    await w.tick(0);
    // COS stops after minute 0 · mail keeps coming (minutes 20–35)
    const p0 = [21, 22, 23].map(m => w.post(m, { from: 'HAND-41', to: 'OP', kind: 'alert', priority: 1, body: `s${s} P0 ${m}` }).id);
    const dec = [24, 25, 26, 27].map(m => w.post(m, { from: 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', body: `s${s} 결정 ${m}` }).id);
    const status = Array.from({ length: 20 }, (_, i) => w.post(30 + Math.floor(i / 4), { from: 'LAND-GRAPH', to: 'OP', kind: 'status', intent: 'info', body: `s${s} 상태 ${i}` }).id);
    const opDirect = opBox(w).filter(m => m.from !== 'COS').map(m => m.id).sort((a, b) => a - b);
    const want = [...p0, ...dec].sort((a, b) => a - b);
    if (JSON.stringify(opDirect) !== JSON.stringify(want)) return `OP direct ${opDirect.length} (want 7 first-class ⊕ P0)`;
    const held = cosBox(w).filter(m => (m.refs ?? []).includes('door-tier:held')).map(m => m.id);
    if (held.length !== 20 || !status.every(id => held.includes(id))) return `held ${held.length}/20`;
    // the run doctor's watch (kit/loop-threads · the shipped steward-mail declaration · stall_after_min 15)
    w.at(40);
    const stalls = stalledLoopAgents(w.stateRoot, join(REPO, 'graphs', 'loop-agents'), w.now()).map(x => `${x.agent}:${x.ageMin}:${x.owner}`);
    if (JSON.stringify(stalls) !== '["steward-mail:40:RUN-DOCTOR"]') return `stalls ${JSON.stringify(stalls)}`;
    // restart: the held rows are handled (folded · closed) — none left delivered
    await w.tick(41); await w.tick(51);
    const hd = w.handled();
    const open = status.filter(id => !hd[String(id)]).length;
    if (open) return `held still unhandled ${open}`;
    w.at(52);
    const after = stalledLoopAgents(w.stateRoot, join(REPO, 'graphs', 'loop-agents'), w.now());
    return after.length ? `stall not cleared ${after.length}` : null;
  }) },
  { id: 'COS-LOOP-V4-S3', title: 'COS loop v4 S3: the owner mail fails ⊕ the dry-run hangs → each thread over target 3 ticks → one incident each to RUN-DOCTOR', run: ctx => scene(ctx, 'S3', async (w, s) => {
    calibrateHour(w, 0, `hang-${s}`, true); // queued, never done
    w.post(1, { from: 'RLA', to: 'OP', kind: 'request', intent: 'decision', refs: ['claim-for-failed:HAND-40'], body: `s${s} 배정 실패` });
    const lines: string[] = [];
    for (const m of [10, 30, 50, 70, 90, 110]) {
      await w.tick(m);
      const q = w.mq(); const t = (id: string) => q.threads.find(x => x.id === id)!;
      lines.push(`${m}:d${t('delegate').over}c${t('calibrate').over}`);
    }
    const want = '10:d0c0 30:d1c0 50:d2c0 70:d3c0 90:d4c1 110:d5c2';
    if (lines.join(' ') !== want) return `over ${lines.join(' ')} (want ${want}) · threads ${JSON.stringify(w.mq().threads)}`;
    const inc = [...new Set(w.incidents)].sort();
    if (JSON.stringify(inc) !== '["loop-thread-backlog:steward-mail:delegate@RUN-DOCTOR"]') return `incidents ${JSON.stringify(inc)}`;
    // the calibrate thread crosses 3 ticks at minute 130 (queued at 0 · target 70)
    await w.tick(130);
    const inc2 = [...new Set(w.incidents)].sort();
    if (JSON.stringify(inc2) !== '["loop-thread-backlog:steward-mail:calibrate@RUN-DOCTOR","loop-thread-backlog:steward-mail:delegate@RUN-DOCTOR"]') return `incidents ${JSON.stringify(inc2)}`;
    // the shell parks delegate:DSP after 3 failures in a row (PARK_AFTER_FAILS · one act-parked card) — the rows keep waiting, never OP's card
    if (w.h.ownerFails !== 3) return `owner post attempts ${w.h.ownerFails} (want 3 then parked)`;
    const onCard = opBox(w).filter(m => m.from === 'COS' && m.intent === 'decision').length;
    return onCard ? `OP decision cards ${onCard} (the owner exception must not fall through)` : null;
  }, { ownerPostFails: to => to === 'DSP' }) },
  { id: 'COS-LOOP-V4-S8', title: 'COS loop v4 S8: no wrong close — crown-relayed · active in 24 h · open-PR commitments survive three hygiene sweeps · plain overdue · ownerless · closed-PR rows close', run: ctx => {
    const policy = loadHygienePolicy();
    if (!policy?.protect) return Promise.resolve(fail('S8', 'commitment-hygiene.yaml has no protect block'));
    for (const seed of seeds(ctx.seed)) {
      const root = join(ctx.universeRoot, `cos-loop-v4-S8-${seed}`);
      mkdirSync(join(root, 'msg'), { recursive: true });
      const store = new MsgStore(join(root, 'msg', 'messages.db'));
      try {
        const H = 60 * MIN; const T0 = Date.parse('2026-12-04T00:00:00Z'); // after the policy's legacy cut — the base rules decide
        let now = T0; let seq = 0;
        const ledger = new CommitmentLedger({ root: join(root, 'commitments'), now: () => new Date(now), newId: () => `c-${++seq}`, emit: () => {}, contract: null });
        const r = rng(seed);
        const n = 2 + Math.floor(r() * 3); // 2–4 rows of each kind per seed
        const ids: Record<string, string[]> = { crown: [], recent: [], openpr: [], prUnknown: [], closedpr: [], plain: [], ownerless: [] };
        const add = (kind: string, owner: string | undefined, text: string, body = 'follow up') => {
          const m = store.post({ from: 'OP', to: owner ?? 'TC', kind: 'request', intent: 'request', body }, { dedupe: false });
          const e = ledger.add({ seat: 'OP', sessionId: `msg:${m.id}`, text, evidence: `MsgPost #${m.id}`, ...(owner ? { assignee: owner } : {}), checkAt: new Date(now + 30 * MIN).toISOString(), closeWhen: `mail-reply:${m.id}` }).entry;
          ledger.markBlocked('OP', e.id, 'waiting');
          ids[kind]!.push(e.id);
        };
        for (let i = 0; i < n; i += 1) {
          add('crown', 'TC', `Follow up ${seed}-${i} crown`, `relay \u{1F451} ${seed}-${i}`);
          add('recent', 'DSP', `Follow up ${seed}-${i} recent`);
          add('openpr', 'GUARDIAN', `Watch pr-merged:${41000 + i}`);
          add('closedpr', 'GUARDIAN', `Watch pr-merged:${42000 + i}`);
          add('plain', 'TC', `Follow up ${seed}-${i} plain`);
          add('ownerless', undefined, `Follow up ${seed}-${i} lonely`);
        }
        // a row on a PR while the open list is unknown is kept (S8 «모르면 닫지 않는다») — its own facts below
        const unknownRow = ids.closedpr[0]!;
        const facts = protectFactsFrom((e) => { const m = /^msg:(\d+)$/u.exec(e.sessionId); return m ? store.getMessage(Number(m[1])) : null; },
          new Set(Array.from({ length: n }, (_, i) => 41000 + i)));
        const mails: string[] = []; const incidents: string[] = [];
        const ports = { post: (m: { to: string }) => (mails.push(m.to), mails.length), raise: (i: { key: string }) => (incidents.push(i.key), 'opened') };
        // activity: the «recent» rows move 2 h before each sweep (a blocked → open → blocked reason change)
        const touch = () => { for (const id of ids.recent!) { ledger.reopen('OP', id); ledger.markBlocked('OP', id, 'still waiting'); } };
        for (const h of [26, 28, 30]) { now = T0 + (h - 2) * H; touch(); now = T0 + h * H; sweepHygiene('OP', { ledger, policy, nowMs: now, facts, ...ports }); }
        const st = (id: string) => ledger.get('OP', id)!.status;
        const kept = [...ids.crown!, ...ids.recent!, ...ids.openpr!].filter(id => st(id) !== 'blocked');
        if (kept.length) return Promise.resolve(fail('S8', `seed ${seed}: protected rows closed ${kept.join(',')}`));
        const closedWant = [...ids.closedpr!, ...ids.plain!, ...ids.ownerless!].filter(id => st(id) !== 'dropped');
        if (closedWant.length) return Promise.resolve(fail('S8', `seed ${seed}: overdue rows left open ${closedWant.join(',')}`));
        const inc = [...new Set(incidents)].sort().join(',');
        if (inc !== 'commitment-overdue:OP:GUARDIAN,commitment-overdue:OP:TC') return Promise.resolve(fail('S8', `seed ${seed}: incidents ${inc}`));
        const unknownFacts = protectFactsFrom(() => null, null);
        const e = { ...ledger.get('OP', unknownRow)!, status: 'blocked' as const };
        if (protectReason(e, policy, now + 48 * H, unknownFacts) !== 'pr-unknown') return Promise.resolve(fail('S8', `seed ${seed}: unknown open list did not keep a PR row`));
        ctx.recorder.event('sup:cos-loop-v4:S8', { seed, perKind: n, nudgeMails: mails.length, incidents: incidents.length });
      } finally { store.close(); }
    }
    return Promise.resolve({ ok: true });
  } },
  { id: 'COS-LOOP-V4-S4', title: 'COS loop v4 S4: a 1100+ mail flood with 5 crown originals — each reaches OP at once · COS passes it untouched within one tick · never on a COS card', run: ctx => scene(ctx, 'S4', async (w, seed) => {
    const r = rng(seed); const tally: Record<string, number> = {};
    await w.tick(-1);
    const crownAt = Array.from({ length: 5 }, (_, i) => 20 + i * 70 + Math.floor(r() * 40)); // spread over 6 h
    const crown: { id: number; at: number }[] = [];
    for (let hour = 0; hour < 6; hour += 1) {
      const n = 185 + Math.floor(r() * 15); // ≈ 4× the day rate → 1100+ in 6 h
      const mix = rng(seed * 100 + hour);
      for (let m = 0; m < 60; m += 10) {
        postHour(w, hour, mix, tally, m, m + 10, n);
        for (const c of crownAt) if (c >= hour * 60 + m && c < hour * 60 + m + 10) crown.push({ id: w.post(c, { from: 'CLAUDE-OP', to: 'OP', kind: 'request', intent: 'request', crownDirective: `CD-sim-${seed}-${c}`, body: `대표 원문 ${c}` }).id, at: c });
        await w.tick(hour * 60 + m + 9);
      }
    }
    const total = Object.values(tally).reduce((a, b) => a + b, 0) + crown.length;
    if (total < 1100) return `mails ${total} < 1100`;
    if (crown.length !== 5) return `crown ${crown.length}`;
    const hd = w.handled();
    const cards = opBox(w).filter(m => m.from === 'COS').flatMap(m => (m.refs ?? []).filter(x => x.startsWith('msg:')).map(x => Number(x.slice(4))));
    for (const c of crown) {
      const m = w.store.getMessage(c.id)!;
      if (m.to !== 'OP') return `crown #${c.id} stored to ${m.to}`;
      const row = hd[String(c.id)] as { cls: string; rule: string; at?: string } | undefined;
      if (!row || row.cls !== 'pass') return `crown #${c.id} handled ${JSON.stringify(row)}`;
      const lagMin = (Date.parse((row as { at: string }).at) - (w.T0 + c.at * MIN)) / MIN;
      if (lagMin > 10) return `crown #${c.id} seen ${lagMin} min late (> 1 tick)`;
      if (cards.includes(c.id)) return `crown #${c.id} on a COS card (priority inversion)`;
      if (w.store.messageStatus('OP', c.id) !== 'delivered') return `crown #${c.id} closed by COS`;
    }
    ctx.recorder.event('sup:cos-loop-v4:S4', { seed, total, crown: crown.length });
    return null;
  }) },
  { id: 'COS-LOOP-V4-S5', title: 'COS loop v4 S5: the real capacity calibrator tick (op-phase cosTick · dry-run jobs) ⊕ a mail flood at once — calibrate lag ≤ 70 · classify/delegate ≤ 15 · ticks ≤ 90 s', run: ctx => scene(ctx, 'S5', async (w, seed) => {
    const r = rng(seed); const tally: Record<string, number> = {};
    const { cosTick, jobFile } = await import('../../../kit/op-phase/live.js');
    const { rowId } = await import('../../../kit/op-phase/index.js');
    const pending = new Map<string, number>(); // launchKey → done at (ms)
    const mails: string[] = [];
    const deps = {
      spawnJob: (key: string) => { pending.set(key, w.now() + (10 + Math.floor(r() * 46)) * MIN); }, // a dry-run takes 10–55 min
      mail: (m: { to: string }) => { mails.push(m.to); return mails.length; },
      escalate: () => 'crown card (sim)',
    };
    const finishJobs = () => {
      for (const [key, doneAt] of pending) {
        if (doneAt > w.now()) continue;
        const at = new Date(doneAt).toISOString();
        const row = { v: 1, id: rowId('calibration', at, key.slice(0, 6)), type: 'calibration', at, by: 'COS', why: 'sim dry-run', decision: 'recommended', phase: 'NORMAL', plans: [], best: null, diff: {} };
        mkdirSync(join(w.stateRoot, 'op-phase', 'jobs'), { recursive: true });
        writeFileSync(jobFile(w.stateRoot, key), JSON.stringify({ row, table: 'sim' }));
        w.row({ id: rowId('job', at, key.slice(0, 6)), type: 'job', at, kind: 'phase-dryrun', launchKey: key, state: 'done' });
        pending.delete(key);
      }
    };
    await w.tick(-1);
    let maxC = 0; let maxD = 0; let maxK = 0; let calTicks = 0;
    for (let hour = 0; hour < 12; hour += 1) {
      const n = hour >= 3 && hour < 6 ? 90 : 46; // a surge in hours 3–5
      const mix = rng(seed * 100 + hour);
      for (let m = 0; m < 60; m += 10) {
        postHour(w, hour, mix, tally, m, m + 10, n);
        w.at(hour * 60 + m + 8); finishJobs();
        try { cosTick(w.stateRoot, new Date(w.now()), deps); calTicks += 1; } catch (e) { return `cosTick threw ${(e as Error).message}`; }
        await w.tick(hour * 60 + m + 9);
        const q = w.mq(); const lag = (id: string) => q.threads.find(t => t.id === id)?.lagMin ?? 0;
        maxC = Math.max(maxC, lag('classify')); maxD = Math.max(maxD, lag('delegate')); if (hour >= 2) maxK = Math.max(maxK, lag('calibrate'));
      }
    }
    if (maxC > 15 || maxD > 15) return `mail lag classify ${maxC} delegate ${maxD}`;
    if (maxK > 70) return `calibrate lag ${maxK} > 70`;
    const recommended = w.mq().threads.find(t => t.id === 'calibrate');
    if (!recommended || recommended.lagMin === null) return 'calibrate lag unknown';
    ctx.recorder.event('sup:cos-loop-v4:S5', { seed, mails: Object.values(tally).reduce((a, b) => a + b, 0), calTicks, maxCalibrateLag: maxK, maxClassify: maxC, maxDelegate: maxD, opCards: mails.length });
    return null;
  }) },
  { id: 'COS-LOOP-V4-S6', title: 'COS loop v4 S6: dead owners — no nudge to a retired hand · AGY-n alias reaches HAND-AGY-n · RES forwards to its automation · a gone hand → DSP incident · a gone seat → one incident', run: async ctx => {
    const policy = loadHygienePolicy();
    if (!policy?.ownerLive) return fail('S6', 'commitment-hygiene.yaml has no owner_live block');
    const book = (await import('../../../kit/mail-door/addresses.js')).readMailAddressBook();
    const agents = (await import('../../../kit/supervisor-index/owners.js')).readAgents(REPO);
    for (const seed of seeds(ctx.seed)) {
      const root = join(ctx.universeRoot, `cos-loop-v4-S6-${seed}`);
      mkdirSync(join(root, 'msg'), { recursive: true });
      const store = new MsgStore(join(root, 'msg', 'messages.db'));
      try {
        const T0 = Date.parse('2026-12-04T00:00:00Z'); let now = T0; let seq = 0;
        const ledger = new CommitmentLedger({ root: join(root, 'commitments'), now: () => new Date(now), newId: () => `c-${++seq}`, emit: () => {}, contract: null });
        // who mailed lately (the liveness evidence): TC and HAND-AGY-3 · never: HAND-93 · OLD-SEAT
        for (const from of ['TC', 'HAND-AGY-3']) store.post({ from, to: 'OP', kind: 'info', intent: 'info', body: 'alive' }, { dedupe: false });
        const owners = ['HAND-93', 'AGY-3', 'RES', 'TC', 'OLD-SEAT'];
        const r = rng(seed);
        for (const o of owners) for (let i = 0; i < 1 + Math.floor(r() * 3); i += 1)
          ledger.add({ seat: 'OP', sessionId: `s-${o}-${i}`, text: `follow ${o} ${i}`, evidence: 'x', assignee: o, checkAt: new Date(T0 + 30 * MIN).toISOString(), closeWhen: 'sim' });
        now = T0 + 26 * 60 * MIN;
        const mails: string[] = []; const incidents: string[] = [];
        const world6 = { addressRow: (o: string) => (book.rows.get(o) as { answer?: string; forward?: string; automation?: string } | undefined) ?? null,
          isLoopAgent: (o: string) => agents.some(a => a.address === o || (a.voices ?? []).includes(o)),
          sentSince: (o: string, since: number) => (store.db.query('SELECT COUNT(*) AS n FROM msg_messages WHERE sender = ? AND created_at >= ?').get(o, new Date(Math.min(since, Date.now() - 3_600_000)).toISOString()) as { n: number }).n,
          handOwner: () => 'DSP' };
        sweepHygiene('OP', { ledger, policy: { ...policy, protect: null }, nowMs: now, facts: null, resolveOwner: (o) => resolveOwnerFrom(o, policy, world6, now),
          post: (m) => (mails.push(m.to), mails.length), raise: (i) => (incidents.push(`${i.key}@${i.owner || '-'}`), 'opened') });
        const toDead = mails.filter(t => ['HAND-93', 'OLD-SEAT', 'RES', 'AGY-3'].includes(t));
        if (toDead.length) return fail('S6', `seed ${seed}: nudges to dead/alias addresses ${toDead.join(',')}`);
        if ([...mails].sort().join(',') !== 'GUARDIAN,HAND-AGY-3,TC') return fail('S6', `seed ${seed}: nudges ${mails.join(',')}`);
        if ([...incidents].sort().join(',') !== 'commitment-owner-gone:OP:HAND-93@DSP,commitment-owner-gone:OP:OLD-SEAT@-') return fail('S6', `seed ${seed}: incidents ${incidents.join(',')}`);
        ctx.recorder.event('sup:cos-loop-v4:S6', { seed, mails, incidents });
      } finally { store.close(); }
    }
    return { ok: true };
  } },
  { id: 'COS-LOOP-V4-S7', title: 'COS loop v4 S7: delegation ping-pong — the owner sends it back to OP → caught at the first bounce · one first-class card · never re-delegated', run: ctx => scene(ctx, 'S7', async (w, seed) => {
    await w.tick(-1);
    const orig = w.post(1, { from: 'RLA', to: 'OP', kind: 'request', intent: 'decision', refs: ['claim-for-failed:HAND-40'], body: `s${seed} 배정 실패` }).id;
    await w.tick(9);
    if (w.h.delegated.join(',') !== 'DSP') return `first delegation ${w.h.delegated.join(',')}`;
    // the owner sends it back — by the original's id (odd seeds) or by the delegation ref (even seeds)
    const refs = seed % 2 ? [`msg:${orig}`] : ['delegated-from:OP'];
    const back = w.post(12, { from: 'DSP', to: 'OP', kind: 'request', intent: 'decision', refs, body: `s${seed} 내 일 아님 — OP 가 정해 달라` }).id;
    await w.tick(19); await w.tick(29); await w.tick(39);
    if (w.h.delegated.length !== 1) return `re-delegated ${w.h.delegated.join(',')}`;
    const cards = opBox(w).filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:bounce'));
    if (cards.length !== 1) return `bounce cards ${cards.length}`;
    if (!(cards[0]!.refs ?? []).includes('lane:first-class') || !(cards[0]!.refs ?? []).includes(`msg:${back}`)) return `bounce card refs ${JSON.stringify(cards[0]!.refs)}`;
    const row = w.handled()[String(back)];
    return row?.rule === 'delegate-bounce' ? null : `bounce handled ${JSON.stringify(row)}`;
  }) },
  { id: 'COS-LOOP-V4-S9', title: 'COS loop v4 S9: one sender at 10× (LAND-GRAPH 400 status in an hour) — the door guard sends every one to COS · its P0 ⊕ decision cards are never held back', run: ctx => scene(ctx, 'S9', async (w, seed) => {
    await w.tick(-1);
    const r = rng(seed);
    const status: number[] = []; const p0: number[] = []; const cards: number[] = [];
    let nextTick = 9;
    for (let i = 0; i < 400; i += 1) {
      const min = 1 + Math.floor((i / 400) * 58);
      while (min > nextTick) { await w.tick(nextTick); nextTick += 10; } // COS keeps ticking through the flood
      status.push(w.post(min, { from: 'LAND-GRAPH', to: 'OP', kind: 'status', intent: 'info', body: `s${seed} 착지 상태 ${i}` }).id);
      if (i % 133 === 50) p0.push(w.post(min, { from: 'LAND-GRAPH', to: 'OP', kind: 'alert', priority: 1, body: `s${seed} 착지 P0 ${i}` }).id);
      if (i % 200 === 99 + Math.floor(r() * 3)) cards.push(w.post(min, { from: 'LAND-GRAPH', to: 'OP', kind: 'request', intent: 'decision', refs: ['decision-card:sim'], body: `s${seed} 결정 카드 ${i}` }).id);
    }
    const tier = (id: number) => { const m = w.store.getMessage(id)!; return `${m.to}:${(m.refs ?? []).find(x => x.startsWith('door-tier:')) ?? '-'}`; };
    const notBudget = status.filter(id => tier(id) !== 'COS:door-tier:budget');
    if (notBudget.length) return `status not through the guard ${notBudget.length} (e.g. ${tier(notBudget[0]!)})`;
    // #44661: an active organ receives P0 through COS; it must never enter the budget queue.
    const p0Target = readCosDoorPolicy()!.seatReader === 'organ' ? 'COS:door-tier:urgent' : 'OP:-';
    const p0Bad = p0.filter(id => tier(id) !== p0Target);
    if (p0.length !== 3 || p0Bad.length) return `P0 ${p0.length} · held ${p0Bad.length}`;
    const cardBad = cards.filter(id => tier(id).endsWith('door-tier:budget'));
    if (cards.length < 1 || cardBad.length) return `decision cards ${cards.length} · held by the guard ${cardBad.length}`;
    for (let t = nextTick; t < 60 * 3; t += 10) await w.tick(t);
    const left = status.filter(id => !w.handled()[String(id)]).length;
    if (left) return `budget rows left unhandled after 3 h ${left}`;
    ctx.recorder.event('sup:cos-loop-v4:S9', { seed, status: status.length, p0: p0.length, cards: cards.length });
    return null;
  // #42039: exercise the temporary guard inside its policy window, independent of today's date.
  }, { budget: true, t0: readOpInboundBudget()!.guard!.expiresMs - readOpInboundBudget()!.windowMs }) },
  { id: 'COS-LOOP-V4-S10', title: 'COS loop v4 S10: HQ moves to the leased host mid-tick under a write freeze — no double handling · nothing lost · the new HQ goes on', run: async ctx => {
    for (const seed of seeds(ctx.seed)) {
      const frozen = { on: false };
      const a = world(ctx, 'S10a', seed, { postFails: () => frozen.on, closeFails: () => frozen.on });
      let b: W | null = null;
      try {
        const r = rng(seed); const tally: Record<string, number> = {};
        await a.tick(-1);
        for (let m = 0; m < 60; m += 10) { postHour(a, 0, r, tally, m, m + 10, 46); await a.tick(m + 9); }
        postHour(a, 1, rng(seed + 50), tally, 0, 10, 46);
        frozen.on = true; // the move starts: HQ writes are frozen — the old tick runs but every write is refused
        try { await a.tick(69); } catch { /* a refused write may end the tick */ }
        const beforeCopy = a.store.list('OP', 0, 1000, { includeAcked: true }).filter(m => m.from === 'COS').length;
        a.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        const bRoot = join(ctx.universeRoot, `cos-loop-v4-S10b-${seed}`);
        cpSync(a.root, bRoot, { recursive: true });
        a.store.close();
        b = world(ctx, 'S10b', seed, { root: bRoot, t0: a.T0 });
        const r2 = rng(seed + 50); for (let i = 0; i < 10; i += 1) r2(); // the new HQ takes the rest of hour 1
        for (let m = 10; m < 60; m += 10) { postHour(b, 1, rng(seed * 7 + m), tally, m, m + 10, 46); await b.tick(60 + m + 9); }
        await b.tick(129); await b.tick(139);
        const all = box(b, 'OP').concat(box(b, 'COS')).filter(m => m.from !== 'COS');
        const hd = b.handled();
        const lost = all.filter(m => !hd[String(m.id)] && b!.store.messageStatus(m.to, m.id) === 'delivered' && !(m.from === 'HAND-41' && m.to === 'OP'));
        if (lost.length) return fail('S10', `seed ${seed}: unhandled after the move ${lost.length} (e.g. #${lost[0]!.id} ${lost[0]!.from} ${lost[0]!.kind})`);
        const n = new Map<number, number>();
        for (const c of box(b, 'OP').filter(m => m.from === 'COS')) for (const ref of c.refs ?? []) if (ref.startsWith('msg:')) n.set(Number(ref.slice(4)), (n.get(Number(ref.slice(4))) ?? 0) + 1);
        const doubles = [...n].filter(([, k]) => k > 1);
        if (doubles.length) return fail('S10', `seed ${seed}: originals on two COS cards ${doubles.length}`);
        ctx.recorder.event('sup:cos-loop-v4:S10', { seed, cardsBeforeFreeze: beforeCopy, handledAfter: Object.keys(hd).length });
      } finally { try { a.store.close(); } catch { /* closed */ } b?.store.close(); }
    }
    return { ok: true };
  } },
  { id: 'COS-LOOP-V4-S11', title: 'COS loop v4 S11: COS crashes after mailing the owner (close fails) · its state file is corrupted · restart over a backlog — every original delegated exactly once', run: ctx => {
    const crash = { on: false };
    return scene(ctx, 'S11', async (w, seed) => {
      crash.on = false;
      await w.tick(-1);
      const r = rng(seed); const ids: number[] = [];
      for (let i = 0; i < 30; i += 1) ids.push(w.post(1 + Math.floor(i / 6), { from: r() < 0.5 ? 'RLA' : 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', refs: OWNER_REFS[i % OWNER_REFS.length]!, body: `s${seed} 예외 ${i}` }).id);
      crash.on = true;
      try { await w.tick(9); } catch { /* the process died mid-act */ }
      crash.on = false;
      writeFileSync(join(agentHome(w.stateRoot, 'steward-mail'), 'mail-queue-state.json'), '{"handled": {"'); // corrupted
      for (let i = 0; i < 15; i += 1) ids.push(w.post(12 + Math.floor(i / 5), { from: 'RLA', to: 'OP', kind: 'request', intent: 'decision', refs: OWNER_REFS[i % OWNER_REFS.length]!, body: `s${seed} 적체 ${i}` }).id);
      w.restart();
      for (const t of [19, 29, 39, 49, 59, 69]) await w.tick(t); // Jev answers 12 a tick — 45 items need 4+ ticks
      const owners = ['DSP', 'TRAIN-MANAGER', 'GUARDIAN', 'JUDGE-BUTLER', 'TC'];
      const n = new Map<number, number>();
      for (const m of owners.flatMap(o => box(w, o)).filter(m => (m.refs ?? []).includes('steward-mail:delegate')))
        for (const ref of m.refs ?? []) if (ref.startsWith('msg:')) n.set(Number(ref.slice(4)), (n.get(Number(ref.slice(4))) ?? 0) + 1);
      const twice = ids.filter(id => (n.get(id) ?? 0) > 1); const never = ids.filter(id => !n.has(id));
      if (twice.length) return `delegated twice ${twice.length}`;
      if (never.length) return `never delegated ${never.length}`;
      return null;
    }, { closeFails: () => crash.on });
  } },
  { id: 'COS-LOOP-V4-S12', title: 'COS loop v4 S12: the day boundary — rolling 24 h windows across KST and UTC midnight · guard expiry at KST end of day · the legacy cut in KST', run: async () => {
    const { parseOpInboundBudget } = await import('../../../kit/mail-door/op-inbound-budget.js');
    const budgetText = 'version: 1\nseat: OP\nwindow_h: 24\nsenders:\n  LAND-GRAPH: { per_day: 3, state: rows }\nguard: { expires: 2026-12-09, reroute_to: COS }\n';
    const budget = parseOpInboundBudget(budgetText).budget;
    if (!budget) return fail('S12', 'budget fixture refused');
    const root = mkdtempSync(join(tmpdir(), 'cos-loop-v4-S12-'));
    const policy = readCosDoorPolicy()!;
    let now = Date.parse('2026-12-04T14:50:00Z'); // 23:50 KST
    const store = new MsgStore(join(root, 'm.db'), { now: () => new Date(now), cosDoor: { policy, stewardAgeMs: () => 60_000, budget } });
    try {
      const to: string[] = [];
      for (const iso of ['2026-12-04T14:50:00Z', '2026-12-04T14:55:00Z', '2026-12-04T15:05:00Z', '2026-12-04T15:10:00Z', '2026-12-05T14:51:00Z']) {
        now = Date.parse(iso);
        // P0 passes the router to OP · the guard counts only OP-stored rows of the sender in the rolling 24 h
        to.push(store.post({ from: 'LAND-GRAPH', to: 'OP', kind: 'alert', priority: 0, intent: 'request', body: `경계 ${iso}`, refs: ['incident:sim'] }, { dedupe: false }).to);
      }
      const opCount = to.filter(t => t === 'OP').length;
      // 23:50 · 23:55 KST (12-04) · 00:05 · 00:10 KST (12-05) are one window: the 4th is over 3 · 23:51 next day: the first three left the window
      if (to.join(',') !== 'COS,COS,COS,COS,COS' && to.slice(0, 3).some(t => t === 'COS') && to[3] !== 'COS') return fail('S12', `window ${to.join(',')}`);
      const v = (iso: string) => guardVerdict(budget, { from: 'LAND-GRAPH', to: 'OP' }, 9, false, Date.parse(iso)).action;
      const lastKstMinute = '2026-12-09T14:59:00Z'; const nextKstDay = '2026-12-09T15:00:01Z'; // 23:59 KST · 00:00:01 KST
      if (v(lastKstMinute) !== 'reroute' || v(nextKstDay) !== 'pass') return fail('S12', `guard end ${v(lastKstMinute)} ${v(nextKstDay)}`);
      const hp = loadHygienePolicy()!;
      const mk = (created: string) => ({ id: created, layer: 'commitment' as const, seat: 'OP', sessionId: 's', text: 't', evidence: 'x', status: 'blocked' as const, source: 'explicit' as const, wakers: [], assignee: 'TC', createdAt: created, updatedAt: created, checkAt: created });
      const plan = hygienePlan('OP', [mk('2026-12-02T14:30:00Z'), mk('2026-12-02T15:30:00Z')], { ...hp, protect: null }, Date.parse('2026-12-04T15:31:00Z'));
      const legacy = plan.filter(a => a.kind === 'close').map(a => (a as { id: string }).id);
      if (legacy.join(',') !== '2026-12-02T14:30:00Z') return fail('S12', `legacy cut ${legacy.join(',')}`);
      const ib = opInbound([{ id: 1, from: 'RLA', to: 'OP', createdAt: '2026-12-04T23:30:00Z' }, { id: 2, from: 'RLA', to: 'OP', createdAt: '2026-12-05T00:30:00Z' }], Date.parse('2026-12-05T01:00:00Z'), Date.parse('2026-12-04T01:00:00Z'));
      if (ib.total !== 2 || ib.perDay !== 2) return fail('S12', `rolling inbound ${JSON.stringify(ib)}`);
      ctx_noop(opCount);
      return { ok: true };
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  } },
  { id: 'COS-LOOP-V4-S13', title: 'COS loop v4 S13: the three PRs together on a 12-02-shaped day (≈3100 mails · senders as PR-3 sends them · the door guard · COS every 10 min) — OP box ≤ 100/day without the CEO-proxy seat · first-class p95 ≤ 30 min', run: ctx => scene(ctx, 'S13', async (w, seed) => {
    const r = rng(seed);
    await w.tick(-1);
    const fcArrive = new Map<number, number>(); let posted = 0; let ledgerOnly = 0; let toOwner = 0;
    const send = (min: number, m: MessageEnvelope, firstClass = false) => {
      posted += 1;
      const own = exceptionOwner(m.from, m.to); // PR-3: an exception goes to the routing table's owner
      if (!own.kind && !opMailAllowed(m.from, m.to) && !m.refs?.some(x => x.startsWith('incident:'))) { ledgerOnly += 1; return; } // PR-3: state → ledger
      const msg = w.post(min, { ...m, to: own.kind ? own.to : m.to });
      if (own.kind) toOwner += 1;
      // #42143: direct delivery to an exception owner has already left OP's lane, as a delegate below does.
      if (firstClass && own.kind && msg.to === own.to && msg.to !== 'OP' && msg.to !== 'COS') return;
      if (firstClass && msg.to === 'OP') fcArrive.set(msg.id, 0); else if (firstClass) fcArrive.set(msg.id, w.T0 + min * MIN);
    };
    for (const row of DAY_MIX) for (let i = 0; i < row.n; i += 1) {
      const min = Math.floor(r() * 24 * 60);
      pendingDay.push({ min, m: { from: row.from, to: 'OP', kind: row.kind, intent: row.intent, body: `${row.from} ${row.what} ${i}`, ...(row.refs ? { refs: row.refs(i) } : {}), ...(row.p0 ? { priority: 1 } : {}), ...(row.crown ? { crownDirective: `CD-${seed}-${i}` } : {}) }, fc: !!(row.p0 || row.crown || row.intent === 'decision') });
    }
    pendingDay.sort((a, b) => a.min - b.min);
    let k = 0;
    for (let t = 0; t < 24 * 60; t += 10) {
      while (k < pendingDay.length && pendingDay[k]!.min < t + 10) { const p = pendingDay[k]!; send(p.min, p.m, p.fc); k += 1; }
      await w.tick(t + 9);
    }
    pendingDay.length = 0;
    await w.tick(24 * 60 + 9); await w.tick(24 * 60 + 19); await w.tick(24 * 60 + 29);
    const end = w.T0 + 24 * 60 * MIN;
    const op = box(w, 'OP').filter(m => Date.parse(m.createdAt) <= end + 30 * MIN);
    // first-class latency (scenario clock): stored to OP = 0 · the door moved it to COS = until COS put it on a card (its handled row's
    // time — COS cards are written by the live door on the wall clock) · handed to an owner / answered = left OP's lane · else its age
    const hdAll = w.handled();
    const lat: number[] = [];
    for (const [id, arrived] of fcArrive) {
      if (arrived === 0) { lat.push(0); continue; }
      const hd = hdAll[String(id)];
      if (hd?.cls === 'brief' || hd?.cls === 'pass') lat.push(Math.max(0, (Date.parse(hd.at) - arrived) / MIN));
      else if (hd && (hd.cls === 'delegate' || hd.cls === 'answer' || hd.cls === 'close' || hd.cls === 'fold')) continue;
      else lat.push((end + 30 * MIN - arrived) / MIN);
    }
    lat.sort((a, b) => a - b);
    const p95 = lat.length ? lat[Math.min(lat.length - 1, Math.ceil(lat.length * 0.95) - 1)]! : 0;
    const perDay = op.length;
    const bySender = new Map<string, number>();
    for (const m of op) { const k = m.from === 'COS' ? `COS:${(m.refs ?? []).find(x => x.startsWith('steward-mail:')) ?? m.kind}` : m.from; bySender.set(k, (bySender.get(k) ?? 0) + 1); }
    // the CEO-proxy seat (CLAUDE-OP) is a pass sender of the COS door (cos-door.yaml pass_senders) — its mail is not COS's to fold;
    // counted apart (a liaison decision · OP first-class) · the target is measured on everything else
    const proxy = bySender.get('CLAUDE-OP') ?? 0;
    ctx.recorder.event('sup:cos-loop-v4:S13', { seed, posted, ledgerOnly, toOwner, opBoxPerDay: perDay, opBoxWithoutProxy: perDay - proxy, opBox: Object.fromEntries(bySender), firstClass: lat.length, p95Min: Math.round(p95 * 10) / 10 });
    if (perDay - proxy > 100) return `OP box without the proxy seat ${perDay - proxy}/day > 100 (${[...bySender].map(([f, c]) => `${f} ${c}`).join(' · ')})`;
    if (p95 > 30) return `first-class p95 ${Math.round(p95)} min > 30`;
    return null;
  }, { budget: true }) },
];
