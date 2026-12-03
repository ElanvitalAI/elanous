// LOOP-AGENT v3 executor kind `memory-steward.observe` — out-of-turn sleep-time memory consolidation & canary recall verification
// (MEMORY-STEWARD-LOOP · 0.4.2 P0).
//
// S: coordinator seat memories (OP · BRD · TC · JUD) accumulate duplicate cards, superseded directives, and expired cards;
//    without an out-of-turn steward, MEMORY.md overflows its cap and stale cards leak into recall.
// C: a new supervisor is a plugin — an agent.yaml instance on a shared kind, no agent-specific TS (대표 11-28 08:4x). Any agent.yaml
//    whose body entry node is `memory-steward.observe` gets this body (src/loop-agent/registry.ts registerKindBody); its vocabulary
//    is graphs/policies/<agent.yaml memory_steward.pack | id>.yaml and its numbers are its `policies:`.
// A: observe = read pack + policies + inspect seat memory hygiene (dedup · superseded · expired · cap) → plan = `consolidate` per
//    target seat + `alert-card` to L0 if canary_recall_hit_rate < min or consolidation fails → actions = `consolidate` (lock + read +
//    dedup/invalidate/archive + cap-bounded MEMORY.md rewrite + rollback on error + canary recall quiz) · `alert-card`.
//
// 세 얼굴: 관측 = <home>/memory-steward.json (per-seat counts · canary_recall_hit_rate · stale_cards · failures) ⊕ tick report
//   / 판단 근거 = policy thresholds from agent.yaml (canary_recall_hit_rate_min · stale_cards_max · core_block caps)
//   / 수복과 인계 = atomic lock + crash recovery + rollback on write failure; unrecovered breach → one L0 card.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { agentHome } from '../memory.js';
import { pn } from '../policy-context.js';
import { seatMemoryDir } from '../../seat-memory/seat-memory.js';
import {
  computeStewardKpi, consolidateSeatMemory, foldSeatResultIntoState, inspectSeatHygieneWithSeries, memoryStewardPolicy,
  parseMemoryStewardPack, readStewardState, seriesRetentionOf, writeStewardState,
  type CanaryQuestion, type MemoryStewardPack, type MemoryStewardPolicy, type MemoryStewardState,
  type SeatConsolidationResult, type StewardFsOps,
} from '../../kit/memory-steward/index.js';

export const MEMORY_STEWARD_KIND = 'memory-steward.observe';
const REPO = resolve(import.meta.dir, '../../..');

export interface MemoryStewardDeps {
  /** The pack (throws when unreadable or refused — the runtime records observe-error, subject-lost after N). */
  pack(): MemoryStewardPack;
  /** Resolve a seat id to its seat-memory directory. */
  seatDir(seat: string): string;
  /** Optional custom canary questions per seat (absent → auto-generated from surviving cards). */
  canaryQuestions?(seat: string): readonly CanaryQuestion[] | undefined;
  /** Optional filesystem override for deterministic fault injection (read/write failure). */
  fsForSeat?(seat: string): StewardFsOps | undefined;
  /** Optional commit fault injection hook. */
  beforeCommit?(seat: string, stage: 'card' | 'archive' | 'index', file: string): void;
  /** Mail to the L0 (deduped by key · null = already sent · false = failed). */
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
}

/** The pack name of an agent on this kind: agent.yaml `memory_steward.pack`, else its id. */
export function memoryStewardPackOf(id: string, defsRoot = join(REPO, 'graphs', 'loop-agents')): string {
  try {
    const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(defsRoot, id, 'agent.yaml'), 'utf8')) as {
      memory_steward?: { pack?: unknown };
    } | null;
    const n = doc?.memory_steward?.pack;
    return typeof n === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(n) ? n : id;
  } catch {
    return id;
  }
}

export function createMemoryStewardBody(env: BodyEnv, deps: MemoryStewardDeps = liveMemoryStewardDeps(env)): AgentBody {
  const home = agentHome(env.stateRoot, env.card.id);
  let pack: MemoryStewardPack | null = null;
  let policy: MemoryStewardPolicy | null = null;
  let st: MemoryStewardState = readStewardState(home);
  let pendingSeats: string[] = [];
  let tickResults: SeatConsolidationResult[] = [];

  const observe = (ctx: { now: Date }): Observation => {
    pack = deps.pack();
    policy = memoryStewardPolicy(pn);
    st = readStewardState(home, pack.stateFile);
    // Breach episode: the L0 card is keyed on the episode start, so a breach that lasts 23 ticks is ONE card, not 23
    // (12-03: 23 identical «기억 위생 경고» to COS, all unacked). Recovery closes the episode; the next breach opens a new one.
    const breached = isBreached(st, policy);
    const nextSince = breached ? (st.breachSince ?? st.lastRunAt ?? ctx.now.toISOString()) : null;
    if ((st.breachSince ?? null) !== nextSince) {
      st.breachSince = nextSince;
      writeStewardState(home, st, pack.stateFile);
    }
    tickResults = [];
    const series = seriesRetentionOf(pack, policy);
    const targetSeats = pack.seats.slice(0, Math.max(1, Math.floor(policy.maxSeatsPerTick)));
    const inspections = targetSeats.map(seat => inspectSeatHygieneWithSeries(seat, deps.seatDir(seat), ctx.now.getTime(), { ...policy!, ...(series ? { series } : {}) }));
    pendingSeats = inspections.filter(i => i.needsConsolidation).map(i => i.seat);
    const totalStale = inspections.reduce((s, i) => s + i.staleTotal, 0);
    const subjects: Subject[] = inspections
      .filter(i => i.needsConsolidation)
      .map(i => ({
        id: i.seat,
        kind: 'seat-memory',
        summary: `${i.seat} cards=${i.scanned} dup=${i.duplicates} sup=${i.superseded} exp=${i.expired}${i.indexOverCap ? ' over-cap' : ''}`,
      }));
    return {
      kpi: st.kpi.canary_recall_hit_rate,
      subjects,
      facts: [
        `대상 자리 ${targetSeats.join(',')} · 정리 예정 ${pendingSeats.join(',') || '없음'} · 발견 stale ${totalStale}`,
        `직전 KPI canary=${st.kpi.canary_recall_hit_rate} stale=${st.kpi.stale_cards} cap=${st.kpi.core_block_within_cap} failed=${st.kpi.seats_failed}`,
      ],
    };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => {
    const out: PlannedAction[] = pendingSeats.map(seat => ({
      action: 'consolidate',
      target: seat,
      why: `${seat} 자리 수면 정리(중복 합치기·대체/만료 정리·상한 재작성·카나리 검증)`,
    }));
    if (policy && isBreached(st, policy)) {
      out.push({
        action: 'alert-card',
        target: `breach:${st.breachSince ?? st.lastRunAt ?? 'init'}`,
        why: `카나리 적중률 ${st.kpi.canary_recall_hit_rate} 또는 실패 자리 ${st.kpi.seats_failed} — L0 보고`,
      });
    }
    return out;
  };

  const actions: AgentBody['actions'] = {
    consolidate: {
      describe: '대상 자리 기억을 턴 밖에서 수면 정리한다 — 중복 합치기(N→1)·대체/만료 무효화 및 격리·상한 내 MEMORY.md 재작성·카나리 회상 검증(실패 시 롤백)',
      run: (target, ctx): ActionResult => {
        if (!pack || !policy) return { ok: false, line: `${target}: pack/policy not observed` };
        const dir = deps.seatDir(target);
        const fsOverride = deps.fsForSeat?.(target);
        const questions = deps.canaryQuestions?.(target);
        const res = consolidateSeatMemory({
          seat: target,
          dir,
          pack,
          policy,
          now: ctx.now,
          ...(questions ? { questions } : {}),
          ...(fsOverride ? { fs: fsOverride } : {}),
          ...(deps.beforeCommit ? { beforeCommit: (stage, file) => deps.beforeCommit!(target, stage, file) } : {}),
        });
        tickResults.push(res);
        st = readStewardState(home, pack.stateFile);
        foldSeatResultIntoState(st, res, ctx.now);
        if (tickResults.length > 0) {
          const tickKpi = computeStewardKpi(tickResults);
          st.kpi = {
            ...st.kpi,
            canary_recall_hit_rate: tickKpi.canary_recall_hit_rate,
            stale_cards: tickKpi.stale_cards,
            core_block_within_cap: tickKpi.core_block_within_cap,
          };
        }
        writeStewardState(home, st, pack.stateFile);
        if (!res.ok) {
          const detail = res.errors.map(e => `${e.stage}:${e.message}`).join('; ') || res.skipped || 'failed';
          return {
            ok: false,
            line: `${target} 정리 실패(${detail})${res.rolledBack ? ' · 롤백 완료(기존 카드 보존)' : ' · 기존 카드 보존'}`,
          };
        }
        return {
          ok: true,
          line: `${target} 정리 완료 · dup-${res.deduplicated} sup-${res.supersededArchived} exp-${res.expiredArchived} ser-${res.seriesArchived ?? 0} active=${res.activeSurviving} canary=${res.canary.hits}/${res.canary.total} (${res.canary.hitRate}) stale=${res.staleRemaining} cap=${res.coreBlockWithinCap ? 'ok' : 'over'}${res.recoveredCrash ? ' crash-recovered' : ''}`,
          undo: `아카이브 ${pack.archiveDir} 에서 복원 가능`,
        };
      },
    },
    'alert-card': {
      describe: '카나리 적중률 미달 또는 정리 실패 발생 시 L0 에 상태 카드 한 통 보고',
      run: (target): ActionResult => {
        if (!pack) return { ok: false, line: `${target}: pack not observed` };
        st = readStewardState(home, pack.stateFile);
        const body = [
          `[${env.card.name}] 기억 위생 경고 (${target})`,
          `canary_recall_hit_rate=${st.kpi.canary_recall_hit_rate} · stale_cards=${st.kpi.stale_cards} · cap_ok=${st.kpi.core_block_within_cap} · failed=${st.kpi.seats_failed}`,
          ...st.failures.slice(-3).map(f => `- ${f.seat} (${f.stage}): ${f.message}`),
        ].join('\n');
        const id = deps.post(`${env.card.id}:${target}`, env.card.supervisor, body, pack.cardKind);
        if (id === false) return { ok: false, line: `${env.card.supervisor} 우편 실패` };
        return {
          ok: true,
          line: `${env.card.supervisor} 카드 ${id === null ? '이미 있음' : `#${id}`}`,
          ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}),
          undo: '없음 — 상태 보고 한 통',
        };
      },
    },
  };

  return { observe, plan, actions };
}

function isBreached(st: MemoryStewardState, policy: MemoryStewardPolicy): boolean {
  return st.kpi.seats_failed > 0 || st.kpi.canary_recall_hit_rate < policy.canaryRecallHitRateMin;
}

export function liveMemoryStewardDeps(env: BodyEnv): MemoryStewardDeps {
  return {
    pack() {
      const name = memoryStewardPackOf(env.card.id);
      const r = parseMemoryStewardPack(readFileSync(join(REPO, 'graphs', 'policies', `${name}.yaml`), 'utf8'));
      if (!r.pack) throw new Error(`memory-steward pack ${name} refused: ${r.errors.slice(0, 3).join(' · ')}`);
      return r.pack;
    },
    seatDir: (seat) => seatMemoryDir(seat),
    post: (key, to, body, kind) =>
      (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, env.card, env.card.id)(key, to, body, kind),
  };
}
