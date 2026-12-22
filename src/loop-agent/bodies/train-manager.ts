// 기차 매니저 (train-manager · L0 TC) — v2 supervisor card that DELEGATES to the land-steward's train manager (decision 11-27
// «3 planes: land-steward = production landing» · #40380). One body only: src/land-graph/lane-order.ts (lanes · lane order) and
// the land graph, which walks the lane order of the policy pack graphs/loop-agents/land-steward/policies.yaml ⊕ its runtime pins.
//
// SUPERVISORS-EXECUTE-NOT-PROPOSE (대표 11-28 17:3x · L4 «감지 → TC 에 제안 우편 → 아무도 적용 안 함 → 2→10/60분»): the card
// APPLIES the lane pin itself — a runtime pin with a TTL (agent.yaml authority · pin_ttl_min · pins_active_max) the land graph
// walks on its next tick; TC gets one FYI line, not a request. Undo = release-pin (also automatic: TTL · the lane closed).
//
// 세 얼굴: 관측 = land-graph ledger (churn refusals · lands in the last hour) ⊕ open PRs → land-steward `lanes()` ⊕ pack ⊕ runtime pins /
// 판단 근거 = KPI hot_file_churn_refusals (60 min) ≤ 0 · a lane whose PRs churned and has no pin (pack or runtime) /
// 수복과 인계 = apply-pin (runtime pin ⊕ FYI to TC · undo release-pin) · a pin write that fails → propose-pin (the old mail) · a
// breach it cannot close → TC.
import { leadTick } from '../../land-graph/train/lead-tick.js';
import { managerTailBytes } from '../../land-graph/train/manager-act.js';
import { readTailRows } from '../../kit/pipeline-check/probes.js';
import { tickTimeoutMs } from '../../kit/tick-clock/index.js';
import { syncInventory } from '../../kit/feature-overlap/inventory.js';
import { createHash } from 'node:crypto';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { loadTickBudgetPolicy, readTickProgress, runBudgetedTick, writeTickProgress, backPressureLine } from '../../kit/loop-tick-budget/index.js';
import type { LiveOverlapOpts } from '../../kit/feature-overlap/live.js';
import type { FeatureNode } from '../../kit/feature-overlap/index.js';
import { existsSync, readdirSync, unlinkSync } from 'node:fs';
import { cardLabel, postedMsgRef } from '../posted-ref.js';
import { join } from 'node:path';
import { isChurnRow, type LedgerRow, type PrInfo } from '../../land-graph/land-graph.js';
import { lanes as stewardLanes, loadLandPolicy, trainOrderOf, type Lane, type LandPolicy } from '../../land-graph/lane-order.js';
import { landOrder } from '../../land-graph/land-graph.js';
import { registerLiveDevTaskGap } from '../../kit/elan-organ/dev-task.js';
import type { RuntimePin } from '../../kit/lane-pins/index.js';
import { levelCounts, type OverlapMap, type OverlapPolicy } from '../../kit/feature-overlap/index.js';
import { overlapPlan, runOverlapItem, OVERLAP_ACTIONS, type OverlapActPorts, type OverlapItem } from '../../kit/feature-overlap/act.js';
import { earlyIntegrationPlan, loadOverlapOpsPolicy, semanticConflictCardKpi, type OverlapOpsPolicy } from '../../kit/feature-overlap/claim-ops.js';
import type { AgentCard } from '../card.js';
import { livePostResult } from '../live.js';
import type { BodyEnv } from '../registry.js';
import type { AgentBody, Observation } from '../runtime.js';
import { pn } from '../policy-context.js';
import { carFingerprints, readSenseState, senseCars, writeSenseState, type SenseState } from '../../kit/train-sense/index.js';
import { recoverStalledTrain, type QueueLockCheck, type ServeEventCheck, type StallProgress, type StallReceipt } from '../../kit/train-stall/train-stall.js';

export const AGENT_ID = 'train-manager';

type TrainOverlap = { map: OverlapMap; policy: OverlapPolicy; ports: Omit<OverlapActPorts, 'runtimePins' | 'putPin'>; unmeasured: readonly string[] } | null;

export interface TrainManagerDeps {
  registerDevTaskGap?(): ReturnType<typeof registerLiveDevTaskGap>;
  clock?(): number;
  refusals?(now: Date): Promise<unknown>;
  mainRed?(now: Date, prs: PrInfo[] | null): Promise<unknown>;
  readLedger(): LedgerRow[] | null;
  listPrs(): Promise<PrInfo[] | null>;
  /** the land-steward policy pack (null = none · its pins are the lanes already ordered) */
  policy(): LandPolicy | null;
  /** id = sent · null = already sent (dedupe) · false = could not send (store / mail error) */
  post(key: string, to: string, body: string, kind?: string): number | string | null | false;
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE: the unexpired runtime pins (null = unreadable) · put one (throws on a failed write) · drop
   *  one. Absent (a world without the kit) = the card proposes the pin by mail, as before. */
  runtimePins?(nowMs: number): readonly RuntimePin[] | null;
  putPin?(pin: RuntimePin, nowMs: number): void;
  releasePin?(file: string, nowMs: number): boolean;
  /** FEATURE-OVERLAP-MAP (대표 11-29 22:1x): the live feature overlap map (kit/feature-overlap · null = unreadable) ⊕ its policy ⊕ the act
   *  ports (cases · incidents · the cell door). Absent = the card does pins only, as before. */
  overlap?(nowMs: number, report: (line: string) => void): TrainOverlap | Promise<TrainOverlap>;
  /** HOMEOSTASIS-MEASURE-TO-ACTION-1: newest landing/landed row · cars still queued · the queue lock · the newest serve event.
   *  Absent = this world has no landing train to watch. */
  trainStall?(now: Date): { lastProgress: StallProgress | null; queued: number; queueLock: QueueLockCheck | null; serve: ServeEventCheck | null } | null;
  /** Restart the stalled serve loop. The body records the receipt; this must not send mail. */
  restartTrain?(now?: Date): StallProgress | null;
  /** TWO-TIER-CLOCK-REFLEX-THINK slice 2 (kit/train-sense): the sense state (null = absent → think) · its write · the GREEN receipt
   *  names. Absent = every tick thinks (the overlap map each tick, as before). */
  sense?: { read(): SenseState | null; write(s: SenseState): void; greens(): readonly string[] };
}

// ④ only what smart-merge could not merge counts (a refusal handed to the refresh is a step · land-graph isChurnRow).
const isChurnIn = (rows: readonly LedgerRow[]) => (r: LedgerRow): boolean => isChurnRow(r, rows);
export const laneKey = (l: Pick<Lane, 'file'>): string => `lane:${l.file}`;
/** DETECT-TO-ACTION (11-28 journal: «행동 0/3 · 거절 3» every tick — the same first 3 lanes hit their 30-min cooldown while
 *  7 hot lanes were never proposed): a lane whose pin for THIS train order was already sent is not planned again, so
 *  max_per_tick goes to the lanes nobody has proposed yet. A new order (a PR joined or left) is a new proposal. */
const pinKey = (file: string): string => `pin:${file}`;
export const pinSentKey = (l: Pick<Lane, 'file'> & { order: readonly number[] }): string => `pin-sent:${l.file}:${l.order.join('-')}`;

export function createBody(env: BodyEnv, deps: TrainManagerDeps = liveDeps(env.stateRoot, env.card)): AgentBody {
  let lastLanes: Array<Lane & { order: number[]; churn: number }> = [];
  let lastRuntime: readonly RuntimePin[] = [];
  // FEATURE-OVERLAP-MAP: the map this tick observed and the items it planned (the act runs them on the same map · no shadow)
  let lastOverlap: TrainOverlap = null;
  let overlapItems = new Map<string, OverlapItem>();
  let stallReceipts: StallReceipt[] = [];
  const overlapPorts = (o: NonNullable<typeof lastOverlap>, ctx: { now: Date; card: { address: string } }): OverlapActPorts => ({
    ...o.ports,
    runtimePins: () => deps.runtimePins?.(ctx.now.getTime()) ?? lastRuntime,
    putPin: (pin) => {
      if (!deps.putPin) throw new Error('no runtime pin door');
      const nowMs = ctx.now.getTime();
      deps.putPin({ file: pin.file, prs: [...pin.prs], by: ctx.card.address, at: ctx.now.toISOString(), until: new Date(nowMs + pn('pin_ttl_min') * 60_000).toISOString() }, nowMs);
    },
  });
  const overlapAction = (id: string) => ({
    describe: `기능 겹침 지도(kit/feature-overlap) 행동 ${id} — 직렬 착지 핀 · 의미 충돌 카드 · 이탈 처리(칸 반납 · PR 트리아지 c/d) · 정리`,
    run(target: string, ctx: { now: Date; card: { address: string } }) {
      const item = overlapItems.get(target);
      if (!item || !lastOverlap) return { ok: false, line: `${target}: 이번 틱 지도에 없는 항목` };
      try { return runOverlapItem(item, lastOverlap.map, overlapPorts(lastOverlap, ctx), lastOverlap.policy); }
      catch (e) { return { ok: false, line: `${target}: ${e instanceof Error ? e.message : String(e)}` }; }
    },
  });
  return {
    async observe(ctx): Promise<Observation> {
      const gapFacts: string[] = [];
      const stages = leadTick(env.stateRoot, deps.clock);
      lastLanes = [];
      overlapItems.clear();
      lastOverlap = null;
      const prs = await stages.stage('snapshot', () => deps.listPrs(), true);
      const rows = await stages.stage('ledger', () => deps.readLedger(), true);
      try { stages.decision(await stages.stage('judge-act', () => deps.refusals?.(ctx.now), true) ?? { status: 'no-refusal-actions' }); }
      catch (error) { stages.decision({ status: 'retry', error: String(error) }); gapFacts.push('Refusal actions will retry: ' + String(error)); }
      try {
        const gap = deps.registerDevTaskGap ? await stages.stage('development-gap', () => deps.registerDevTaskGap!()) : undefined;
        if (gap?.status === 'registered') gapFacts.push(`Development organ board cell registered: ${gap.cell}`);
        if (gap?.status === 'retry') gapFacts.push(`Development organ board registration will retry: ${gap.cell} · ${gap.reason}`);
      } catch (error) {
        gapFacts.push(`Development organ board registration unavailable: ${String(error)}`);
      }
      try {
        const red = await stages.stage('main-verification', () => deps.mainRed?.(ctx.now, prs ?? null));
        if (red) {
          gapFacts.push('Main verification ' + JSON.stringify(red));
          const sweep = (red as { sweep?: { line: string } }).sweep;
          if (sweep) {
            gapFacts.push(sweep.line);
            const file = join(env.stateRoot, 'loop-agents', AGENT_ID, 'train-supervision.json');
            writeJsonAtomic(file, { ...readJson<Record<string, unknown>>(file), at: ctx.now.toISOString(), sweep });
          }
        }
      } catch (error) { gapFacts.push('Main RED unreadable: ' + String(error)); }
      if (!rows || !prs) { const warning = stages.finish(); if (warning) gapFacts.push(warning); }
      if (!rows) return { kpi: null, subjects: [], facts: ['unreadable: land ledger', ...gapFacts] };
      if (!prs) {
        // the churn KPI is the ledger's own number — a gh outage must not hide a persisting churn from the L0
        const nowMs0 = ctx.now.getTime();
        lastLanes = [];
        return { kpi: rows.filter(r => nowMs0 - Date.parse(r.at) <= pn('churn_window_min') * 60_000).filter(isChurnIn(rows)).length, subjects: [], facts: ['open PRs unreadable (gh) — lanes unknown · KPI from the land ledger', ...gapFacts] };
      }
      const nowMs = ctx.now.getTime();
      const recent = rows.filter(r => nowMs - Date.parse(r.at) <= pn('churn_window_min') * 60_000);
      const churn = recent.filter(isChurnIn(rows));
      const pack = deps.policy();
      lastRuntime = deps.runtimePins?.(nowMs) ?? [];
      const pinned = new Set([...(pack?.laneOrder.pins ?? []), ...lastRuntime].map(p => p.file));
      // the train order = the pack's train keys (policies.yaml) · a pack without them → the shipped pack's · none → the body's order
      const train = pack?.laneOrder.train ?? loadLandPolicy()?.laneOrder.train ?? null;
      const order = (train ? trainOrderOf(train) : landOrder)(prs.filter(p => p.state === 'OPEN'), rows, nowMs).map(p => p.number);
      lastLanes = stewardLanes(prs).map(l => ({ ...l, order: order.filter(n => l.prs.includes(n)), churn: churn.filter(r => l.prs.includes(r.pr)).length }));
      const open = lastLanes.filter(l => l.churn > 0 && !pinned.has(l.file));
      // a runtime pin whose lane has fewer than two of its PRs still open has nothing left to order → release it (auto-release)
      const done = lastRuntime.filter(p => (lastLanes.find(l => l.file === p.file)?.prs.filter(n => p.prs.includes(n)).length ?? 0) < 2);
      // TWO-TIER-CLOCK-REFLEX-THINK slice 2 — sense first (no git · no LLM): the overlap map (the think step · git per PR) runs only
      // when a car changed, the last think left items over max_per_tick, or the heartbeat is due. Unreadable sense = think.
      let sensed: ReturnType<typeof senseCars> | null = null;
      try {
        if (deps.sense) {
          const decisions = new Map<number, { head?: string; action?: string }>();
          for (const r of rows) if (r.event === 'decision') if (!r.synthetic) decisions.set(r.pr, { head: r.head, action: r.action });
          sensed = senseCars(deps.sense.read(), carFingerprints(prs, deps.sense.greens(), decisions), nowMs, pn('think_heartbeat_min'));
        }
      } catch { sensed = null; }
      // FEATURE-OVERLAP-MAP: the map is computed here (the train manager owns it · D18) and acted on in the same tick
      if (!sensed || sensed.think) {
        try { lastOverlap = await stages.stage('overlap', () => deps.overlap?.(nowMs, line => gapFacts.push(line))) ?? null; }
        catch { lastOverlap = null; }
      }
      const items = lastOverlap ? overlapPlan(lastOverlap.map, { cases: lastOverlap.ports.cases, runtimePins: () => lastRuntime }) : [];
      overlapItems = new Map(items.map(i => [i.target, i]));
      // a think that read the map commits the sense (fingerprints · time · carry-over); a skipped or failed think keeps the old state
      // (a failed map is retried next tick — the changed cars stay changed)
      if (sensed && deps.sense) {
        try {
          if (sensed.think && lastOverlap) deps.sense.write({ fp: sensed.next, thoughtAt: ctx.now.toISOString(), carry: Math.max(0, items.length - pn('max_per_tick')) });
        } catch { /* the sense file is an optimisation — the next tick thinks again */ }
      }
      const warning = stages.finish(); if (warning) gapFacts.push(warning);
      const senseFact = sensed ? [`sense: ${sensed.think ? `think — ${sensed.why}` : `think skipped — ${sensed.why}`}${sensed.gone.length ? ` · ${sensed.gone.length} car(s) left` : ''}`] : [];
      const lc = lastOverlap ? levelCounts(lastOverlap.map) : null;
      let opsPol: OverlapOpsPolicy | null = null;
      try { opsPol = loadOverlapOpsPolicy(); } catch { opsPol = null; }
      stallReceipts = [];
      try {
        const stall = deps.trainStall?.(ctx.now) ?? null;
        if (stall && deps.restartTrain) {
          stallReceipts = recoverStalledTrain({ ...stall, now: ctx.now, stallMin: pn('stall_min'), restart: () => deps.restartTrain!(ctx.now) }).receipts;
        }
      } catch { stallReceipts = []; }
      const earlyTriggers = lastOverlap && opsPol ? earlyIntegrationPlan(lastOverlap.map, opsPol) : [];
      const semanticKpi = lastOverlap && opsPol
        ? semanticConflictCardKpi({
            cases: lastOverlap.ports.cases().map(c => ({ id: c.id, state: c.open ? 'open' : 'resolved' })),
            landRows: rows,
            nowMs,
            ops: opsPol,
          })
        : null;
      return {
        kpi: churn.length,
        subjects: [
          ...open.map(l => ({ id: laneKey(l), kind: 'hot-lane', summary: `${l.file} · ${l.prs.map(n => `#${n}`).join(',')} · churn ${l.churn} · train order ${l.order.map(n => `#${n}`).join('→')}` })),
          ...done.map(p => ({ id: laneKey(p), kind: 'pin-done', summary: `runtime pin ${p.file} (${p.prs.map(n => `#${n}`).join('→')}) · lane closed` })),
          ...items.map(i => ({ id: i.target, kind: i.action, summary: i.why.slice(0, 160) })),
        ],
        facts: [`lands ${recent.filter(r => r.event === 'landed' && !r.synthetic).length} in ${pn('churn_window_min')} min`, `lanes ${lastLanes.length} · pinned ${pinned.size}${deps.putPin ? ` (runtime ${lastRuntime.length}/${pn('pins_active_max')})` : ''}`, 'body = land-steward train manager ⊕ policies.yaml ⊕ runtime pins',
          ...senseFact,
          ...(lastOverlap && lc ? [`feature overlap · nodes ${lastOverlap.map.nodes.length} · strong ${lc.strong} · medium ${lc.medium} · weak ${lc.weak} · abandon-suspect ${lastOverlap.map.suspects.length}${earlyTriggers.length ? ` · early-integrate ${earlyTriggers.length}` : ''}${lastOverlap.unmeasured.length ? ` · unmeasured ${lastOverlap.unmeasured.join(',')}` : ''}`] : deps.overlap && !(sensed && !sensed.think) ? ['feature overlap map unreadable'] : []),
          ...gapFacts,
          ...(semanticKpi ? [semanticKpi.line] : []),
          ...stallReceipts.map(r => r.line)],
      };
    },
    // SUPERVISORS-EXECUTE-NOT-PROPOSE: a churning unpinned lane → apply-pin (within the free pin slots) · a closed lane → release-pin
    plan: (obs, ctx) => {
      if (!deps.putPin) return [...obs.subjects.filter(s => (s.kind === 'hot-lane' || s.kind === 'pin-done') && (() => { const l = lastLanes.find(x => laneKey(x) === s.id); return !l || !ctx.state.acted[pinSentKey(l)]; })())
        .map(s => ({ action: 'propose-pin', target: s.id, why: s.summary })),
        ...[...overlapItems.values()].filter(i => i.action !== 'serialize-pair').map(i => ({ action: i.action, target: i.target, why: i.why }))];
      const free = Math.max(0, pn('pins_active_max') - lastRuntime.length);
      // serialize-pair pins take the same slots as hot-lane pins (pins_active_max)
      const serial = [...overlapItems.values()].filter(i => i.action === 'serialize-pair').length;
      const hot = obs.subjects.filter(s => s.kind === 'hot-lane').slice(0, Math.max(0, free - serial));
      return [...obs.subjects.filter(s => s.kind === 'pin-done').map(s => ({ action: 'release-pin', target: s.id, why: s.summary })),
          ...[...overlapItems.values()].filter(i => i.action !== 'serialize-pair' || free > 0).map(i => ({ action: i.action, target: i.target, why: i.why })),
        ...hot.map(s => ({ action: 'apply-pin', target: s.id, why: s.summary })),
        ];
    },
    actions: {
      ...Object.fromEntries(OVERLAP_ACTIONS.map(id => [id, overlapAction(id)])),
      'apply-pin': {
        describe: '핫파일 차선 하나에 기차 순서 핀을 직접 건다(런타임 핀 · TTL pin_ttl_min · 동시 pins_active_max · land-graph 가 다음 틱에 이 순서로 착지 · TC 에 FYI 한 줄 · 되돌림 release-pin)',
        run(target, ctx) {
          const lane = lastLanes.find(l => laneKey(l) === target);
          if (!lane || lane.order.length < 2) return { ok: false, line: `${target}: 지금 보이는 핫파일 차선이 아니다(열린 PR 2개 미만)` };
          const nowMs = ctx.now.getTime();
          if (!deps.putPin) return { ok: false, line: `${target}: 런타임 핀 문 없음 — propose-pin 으로` };
          if ((deps.runtimePins?.(nowMs) ?? lastRuntime).length >= pn('pins_active_max')) return { ok: false, line: `${target}: 런타임 핀 상한 ${pn('pins_active_max')} — 핀 하나가 풀리면 다음 틱` };
          const until = new Date(nowMs + pn('pin_ttl_min') * 60_000).toISOString();
          deps.putPin({ file: lane.file, prs: lane.order, by: ctx.card.address, at: ctx.now.toISOString(), until }, nowMs);
          const seq = lane.order.map(n => `#${n}`).join('→');
          // FYI, not a request: nobody has to act for the pin to work (mail failure never undoes the pin)
          const id = deps.post(`train-pin-applied:${lane.file}:${lane.order.join('-')}`, 'TC',
            `[기차 매니저 · 핀 적용 · 회신 불필요] 핫파일 차선 ${lane.file} — 같은 파일 충돌 거부 ${lane.churn}건(${pn('churn_window_min')}분) · 착지 순서 ${seq} 핀을 걸었다(런타임 · ~${until.slice(11, 16)}Z 자동 해제). 되돌림: @loop:train-manager «release-pin ${target}» · 영구로 두려면 policies.yaml lane_order.pins PR`, 'info');
          return { ok: true, line: `${target} 핀 적용 ${seq} · ~${until.slice(11, 16)}Z${id ? ` · FYI TC ${cardLabel(id)}` : ''}`, ref: pinKey(lane.file), undo: `release-pin ${target}`, before: `unpinned · churn ${lane.churn}`, after: `pinned ${seq} until ${until}` };
        },
      },
      'release-pin': {
        describe: '런타임 핀 하나를 푼다(apply-pin 의 되돌림 · 차선이 닫혔을 때 자동 · 정책 팩 핀은 안 건드림)',
        run(target, ctx) {
          const file = target.startsWith('lane:') ? target.slice('lane:'.length) : target;
          if (!deps.releasePin?.(file, ctx.now.getTime())) return { ok: true, line: `${target}: 런타임 핀 없음(이미 만료·해제)` };
          return { ok: true, line: `${target} 런타임 핀 해제`, ref: pinKey(file), undo: `apply-pin ${target}` };
        },
      },
      'propose-pin': {
        describe: '착지 집사 정책 팩(graphs/loop-agents/land-steward/policies.yaml)에 넣을 차선 핀 하나를 TC 에 제안한다(우편 한 통 · 아무것도 쓰지 않음)',
        run(target, ctx) {
          const lane = lastLanes.find(l => laneKey(l) === target);
          if (!lane) return { ok: false, line: `${target}: 지금 보이는 차선이 아니다` };
          const yaml = `  - { file: ${lane.file}, prs: [${lane.order.join(', ')}] }`;
          const id = deps.post(`train-pin:${lane.file}:${lane.order.join('-')}`, 'TC',
            `[기차 매니저 → TC] 핫파일 차선 ${lane.file} 에 같은 파일 충돌 거부 ${lane.churn}건(${pn('churn_window_min')}분) — 정책 팩 lane_order.pins 에 이 줄을 넣으면 land-graph 가 이 순서로 착지한다:\n${yaml}\n(graphs/loop-agents/land-steward/policies.yaml · PR 로 · 순서 = 기차 순서 ${lane.order.map(n => `#${n}`).join('→')})`);
          if (id === false) return { ok: false, line: `${target} 핀 제안 우편 실패 — 다음 틱에 다시(쿨다운 뒤) · 실패는 사건으로 남는다` };
          ctx.state.acted[pinSentKey(lane)] = ctx.now.toISOString();
          return id === null ? { ok: true, line: `${target} 핀 제안 이미 보냄` } : { ok: true, line: `${target} 핀 제안 → TC ${cardLabel(id)}`, ref: postedMsgRef(id) };
        },
      },
    },
  };
}

// Publish each node before its done fingerprint. Never settle cases from a partial map.
// An interrupted walk leaves sense uncommitted, so the next observation resumes it.
async function trainOverlapTick(o: LiveOverlapOpts & { complete?: boolean; stateRoot: string; nowMs: number },
  report: (line: string) => void, now = Date.now) {
  if (!o.openPrs || (!o.openPrs.length && !o.complete)) { report('Train overlap skipped: empty PR snapshot'); return null; }
  const ids = new Set(o.openPrs.map(p => p.number));
  if (ids.size !== o.openPrs.length || o.openPrs.some(p => !Number.isSafeInteger(p.number) || p.number <= 0 || !p.headRefOid)) {
    report('Train overlap refused: missing or duplicate PR identity');
    return null;
  }
  const start = now();
  const live = require('../../kit/feature-overlap/live.js') as typeof import('../../kit/feature-overlap/live.js');
  const policy = loadTickBudgetPolicy(AGENT_ID);
  const home = join(o.stateRoot, 'loop-agents', AGENT_ID);
  const file = join(home, 'tick-progress.json');
  const path = (key: string) => join(home, 'overlap-nodes', key + '.json');
  const remainingMs = () => Math.min(tickTimeoutMs(policy.budgetMs), policy.budgetMs - (now() - start));
  const walk = live.prepareOverlapWalk(o, remainingMs);
  const prev = readTickProgress(file);
  const nodes = new Map<string, FeatureNode>();
  let invalid = false;
  const items = walk.cars.map(({ measure, ...facts }) => {
    const key = String(facts.p.number);
    const fingerprint = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
    if (prev?.done[key] === fingerprint) {
      const saved = readJson<{ fingerprint: string; node: FeatureNode }>(path(key));
      // The map's symbol cap can leave ready heads unmeasured. Give them a slot on the next think.
      const needsSymbols = facts.present && facts.stage !== 'pr-opened' && o.gitSnapshot && !saved?.node?.symbols;
      if (!needsSymbols && saved?.fingerprint === fingerprint && saved.node?.id === 'pr:' + key) nodes.set(key, saved.node);
      else { delete prev.done[key]; invalid = true; }
    }
    return { key, fingerprint, measure, rank: facts.stage === 'landing-queue' ? 0 : 1, since: facts.p.createdAt };
  });
  if (prev) {
    const current = new Set(items.map(i => i.key));
    for (const key of Object.keys(prev.done)) if (!current.has(key) && /^\d+$/.test(key)) {
      try { unlinkSync(path(key)); } catch { /* cache already gone */ }
    }
    if (invalid) writeTickProgress(file, prev);
  }
  const result = await runBudgetedTick({ items, file, policy: { ...policy, budgetMs: remainingMs() }, now, tickId: new Date(o.nowMs).toISOString(),
    work({ key, fingerprint, measure }) {
      const node = measure();
      writeJsonAtomic(path(key), { fingerprint, node });
      nodes.set(key, node);
    },
    onError: (item) => report('Train observation failed for PR ' + item.key + ' — retry next tick'),
  });
  report(`Train overlap: dirty ${result.dirty}, completed ${result.processed.length}, deferred ${result.deferred}, heartbeat ${result.progress.heartbeatAt}`);
  const pressure = backPressureLine(AGENT_ID, result);
  if (pressure) report(pressure);
  // Train sense wakes on open/head change and heartbeat. Prefer the measured head, even if metadata lags a push.
  try {
    const inventory = o.openPrs.map(p => {
      const n = nodes.get(String(p.number));
      return n?.head ? { ...p, headRefOid: n.head, files: n.files.map(path => ({ path })) } : p;
    });
    syncInventory(o.stateRoot, inventory, !!o.complete, new Date(o.nowMs));
  } catch (e) { report('Overlap inventory unavailable: ' + String(e)); }
  if (nodes.size !== items.length) return null;
  const map = remainingMs() > 0 ? walk.finish(items.map(i => nodes.get(i.key)!)) : null;
  if (remainingMs() <= 0) {
    report('Train overlap map deferred until next tick');
    return null;
  }
  return map;
}

type TrainSnapshot = Pick<LiveOverlapOpts, 'gitSnapshot'> & {
  complete?: boolean;
  repo: string | null;
  prs: PrInfo[]; openPrs: NonNullable<LiveOverlapOpts['openPrs']>;
};

export function liveDeps(stateRoot: string, card?: AgentCard, devices: {
  verifier?: import('../../land-graph/train/main-red-kpi.js').MainVerifier;
  failureHelpers?: import('../../kit/failure-inbox/index.js').Helpers;
  managerDoors?: import('../../land-graph/train/manager-act.js').ManagerDoors;
  snapshot?: () => TrainSnapshot; git?: LiveOverlapOpts['git']; now?: () => number;
} = {}): TrainManagerDeps {
  let snapshot: TrainSnapshot | null = null;
  return {
    clock: devices.now,
    async refusals(now) {
      const { managerLedgerTick, liveManagerDoors } = await import('../../land-graph/train/manager-act.js');
      const heads = new Map(snapshot?.openPrs.map(p => [p.number, p.headRefOid]) ?? []);
      return managerLedgerTick(stateRoot, now, devices.managerDoors ?? liveManagerDoors(stateRoot, now,
        async pr => { const h = heads.get(pr); return h && /^[a-f0-9]{40}$/i.test(h) ? h : null; }));
    },
    async mainRed(now, prs) {
      const { verifyMainTick } = await import('../../land-graph/train/main-red-kpi.js');
      const { mainVerifier } = await import('../../land-graph/train/live.js');
      return verifyMainTick(stateRoot, now, devices.verifier ?? mainVerifier(stateRoot, prs ?? [], snapshot?.repo ?? undefined), false, AbortSignal.timeout(Math.max(1, tickTimeoutMs(loadTickBudgetPolicy(AGENT_ID).budgetMs))));
    },
    registerDevTaskGap: () => registerLiveDevTaskGap(stateRoot),
    readLedger() { try { return readTailRows(join(stateRoot, 'land-graph/ledger.jsonl'), managerTailBytes(stateRoot)) as unknown as LedgerRow[]; } catch { return null; } },
    async listPrs() {
      try {
        snapshot = devices.snapshot ? devices.snapshot() : (require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js')).readLandTickSnapshot(stateRoot, undefined, undefined, { cachedOnly: true });
        return snapshot.prs;
      } catch { snapshot = null; return null; }
    },
    policy() { try { return loadLandPolicy(); } catch { return null; } },
    post: (key, to, body, kind = 'info') => livePostResult(stateRoot, card, AGENT_ID)(key, to, body, kind),
    runtimePins(nowMs) { try { return (require('../../kit/lane-pins/index.js') as typeof import('../../kit/lane-pins/index.js')).readRuntimePins(stateRoot, nowMs); } catch { return null; } },
    putPin(pin, nowMs) { (require('../../kit/lane-pins/index.js') as typeof import('../../kit/lane-pins/index.js')).putRuntimePin(stateRoot, pin, nowMs); },
    releasePin(file, nowMs) { return (require('../../kit/lane-pins/index.js') as typeof import('../../kit/lane-pins/index.js')).releaseRuntimePin(stateRoot, file, nowMs); },
    // HOMEOSTASIS-MEASURE-TO-ACTION-1: the real queue · lock · ledgers; restart = a request row (kit/train-stall/live.ts — never a kickstart)
    trainStall() { try { return (require('../../kit/train-stall/live.js') as typeof import('../../kit/train-stall/live.js')).liveTrainStall(stateRoot); } catch { return null; } },
    restartTrain(now = new Date()) { return (require('../../kit/train-stall/live.js') as typeof import('../../kit/train-stall/live.js')).requestTrainRestart(stateRoot, now); },
    sense: {
      read: () => readSenseState(join(stateRoot, 'loop-agents', AGENT_ID, 'train-sense.json')),
      write: (st) => writeSenseState(join(stateRoot, 'loop-agents', AGENT_ID, 'train-sense.json'), st),
      greens() {
        try {
          const dir = (require('../../kit/receipt/index.js') as typeof import('../../kit/receipt/index.js')).pregateLaneDir('PREGATE-GREEN',
            (require('../../knowledge/docs-roots.js') as typeof import('../../knowledge/docs-roots.js')).defaultSeatStateRoot());
          return existsSync(dir) ? readdirSync(dir) : [];
        } catch { return []; }
      },
    },
    async overlap(nowMs, report) {
      try {
        const live = require('../../kit/feature-overlap/live.js') as typeof import('../../kit/feature-overlap/live.js');
        const policy = (require('../../kit/feature-overlap/index.js') as typeof import('../../kit/feature-overlap/index.js')).loadOverlapPolicy();
        let r: ReturnType<typeof live.liveOverlapMap> | null;
        if (!snapshot) { report('Train overlap refused: PR snapshot unavailable'); return null; }
        try { r = await trainOverlapTick({
          stateRoot, nowMs, policy, openPrs: snapshot.openPrs, complete: snapshot.complete, gitSnapshot: snapshot.gitSnapshot,
          ...(devices.git ? { git: devices.git } : {}),
          ...(snapshot.repo ? { repo: snapshot.repo } : {}),
        }, report, devices.now); }
        catch (e) { hotSplit(stateRoot, policy, e instanceof Error ? e : new Error(String(e)), null, nowMs); throw e; }
        if (!r) return null;
        hotSplit(stateRoot, policy, r.map, r.version, nowMs);
        const post = livePostResult(stateRoot, card, AGENT_ID);
        return { map: r.map, policy, unmeasured: r.unmeasured, ports: live.liveOverlapActPorts({ stateRoot, version: r.version, by: card?.address ?? 'TRAIN-MANAGER', mail: (key, to, body) => post(key, to, body, 'request') }) };
      } catch { return null; }
    },
  };
}

/** HOT-FILE-SPLIT-FROM-OVERLAP: the map this tick computed (or why it could not be read) → the heat ledger · split events ·
 *  the split refactor cell (kit/feature-overlap/hot-split.ts · receipts in logs.db). Never throws into the tick. */
function hotSplit(stateRoot: string, policy: OverlapPolicy, map: OverlapMap | Error, version: string | null, nowMs: number): void {
  try {
    const live = require('../../kit/feature-overlap/live.js') as typeof import('../../kit/feature-overlap/live.js');
    const hs = require('../../kit/feature-overlap/hot-split.js') as typeof import('../../kit/feature-overlap/hot-split.js');
    hs.hotSplitTick(live.liveHotSplitIo({ stateRoot, version, map }), policy.hotFileSplit, new Date(nowMs));
  } catch { /* the heat ledger is observation — the pins and the map actions go on */ }
}
