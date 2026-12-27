// release-rocket (발행 매니저 · L0 OP) — LOOP-AGENT v2 body (SUPERVISOR-REVIVE-1127 «발행 매니저(로켓)»).
//
// S: the release graph executor (graphs/release-rocket · src/release-loop/release-graph-exec.ts) ticks every started run
//    every 2 min, but nothing starts the rehearsal when 22:00 comes and nobody owns «the cut / publish is late» — REL has
//    no pane, so the milestone clock fell to OP by hand (11-26: the release run was never created).
// C: the times are already state (run clock · release_schedules row · OPS-RULES defaults 22:00 / 04:00 / 06:00), the
//    run states are files, and non-critical yellow cells are waived by OP before publish (OPS-RULES · 대표 11-22).
// Q: which reversible step keeps the milestones on time without the rocket cutting or publishing itself?
// A: per tick compute each milestone (rehearsal · cut · publish) due vs done; a rehearsal that is due and not started is
//    STARTED (createRehearsal — the dry-run subset: no push/publish/tag/rail · undo = archive it); within 2 h of publish,
//    non-critical yellow cells become ONE waiver proposal mail to OP (never a waiver write). A late cut/publish is the
//    L0's: the runtime cards OP once after escalate_after_min.
//
// RELEASE-CUT-TRIGGER-OWNER (0.4.1 P0 · 대표 11-30 05:2x «컷 한순간 전체가 0.4.1 일을 시작»): the 0.3.40 cut had no run because
//    nobody turned release.graph.version (it sat on 0.3.39 · «컷 실행·version 바꾸기» were in never_auto) — the cut is now
//    this agent's right: at the schedule cutAt, `start-cut-run` moves the knob to the cut version and opens the quick-surgery
//    run (createdBy release-rocket · src/release-loop/release-graph-knob.ts); once that run's cut is done (graph · or a hand cut
//    the graph adopted) and its rollover is through, `wake-after-cut` runs the existing idle-with-work wake once — hands pull
//    the next board (working version · WORK-NEXT-AFTER-CUT). Publish · NO-GO · waivers stay out of reach.
//
// 세 얼굴:
//   관측 = current version (release.graph.version → plan → schedule) · release run state ⊕ rehearsal run state · checklist ·
//          the cut-due version (schedule cutAt passed, not published, knob/run not on it) · the cut-wake marker
//   판단 근거 = KPI late_milestones ≤ 0 (grace 15 min) · clock source (run · schedule · OPS-RULES default)
//   수복과 인계 = start-rehearsal (undo: archive the rehearsal run) · start-cut-run (undo: knob back to `from` · archive the run)
//                · wake-after-cut (one pass · the wake door dedupes per seat) · propose-waiver (mail only) · late cut/publish → OP
import type { AgentCard } from '../card.js';
import { cardLabel, postedMsgRef } from '../posted-ref.js';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { livePost } from '../live.js';
import { pn } from '../policy-context.js';
// RELEASE-CUT-TRIGGER-OWNER: the cut-due rule, the wake marker and the wake trigger id live in the shared release door
// (src/release-loop/release-graph-knob.ts) — this body only routes them (PLUGIN-FIRST: no agent-specific functions here).
import { CUT_WAKE_TRIGGER, cutDueOf, cutWakeMarker, readGraphKnob, rehearsalDueOf, type CutDue, type RehearsalDue } from '../../release-loop/release-graph-knob.js';
import { hasWouldRunSteps } from '../../release-loop/release-graph-exec.js';
import { deriveCadenceClock, deriveClockFromPublishAt, evaluateCadenceWaiver, loadReleaseCadencePolicy } from '../../kit/release-cadence/index.js';

export const AGENT_ID = 'release-rocket';

export interface Clock { readonly rehearsalAt: string; readonly cutAt: string; readonly publishAt: string }
export type ClockSource = 'run' | 'schedule' | 'default';
export interface RunView {
  /** Effective graph mode for this run. */
  readonly mode?: import('../../release-loop/release-graph-exec.js').Mode;
  readonly exists: boolean; readonly done: boolean; readonly hardStop: string | null; readonly steps: Readonly<Record<string, string>>;
  /** The run's cut-time rollover (🟡 → next board) went through (absent = unknown). */
  readonly rolledOver?: boolean;
  /** Who opened the run (absent = unknown · `release-rocket` = this agent / its countdown executor). */
  readonly createdBy?: string | null;
}
export interface YellowCell { readonly id: string; readonly critical: boolean; readonly why: string }
export interface ReleaseView {
  readonly version: string;
  readonly published: boolean;
  readonly clock: Clock | null;
  readonly clockSource: ClockSource | null;
  readonly run: RunView | null;
  readonly rehearsal: RunView | null;
  /** Open yellow cells (null = checklist unreadable). */
  readonly yellow: readonly YellowCell[] | null;
  /** RELEASE-CUT-TRIGGER-OWNER: the cut-due version (null = none · absent = not measured). */
  readonly cutDue?: CutDue | null;
  /** REHEARSAL-STARTS-BY-ITSELF: the next scheduled release whose rehearsal is due (null = none · absent = not measured). */
  readonly rehearsalDue?: RehearsalDue | null;
  /** false = this version's cut-wake not sent yet · true = sent · absent = not measured (never acts). */
  readonly cutWoken?: boolean;
  /** RELEASE-ROCKET-TICK-WATCHDOG: minutes since the countdown executor last wrote release-graph/last-tick.json (null = never · absent = not measured). */
  readonly tickAgeMin?: number | null;
}

export interface ReleaseRocketDeps {
  /** The release in play (null = unreadable → KPI unknown). */
  readRelease(now: Date): ReleaseView | null;
  /** Create the rehearsal run (the release-rocket trigger ticks it). */
  startRehearsal(version: string, clock: Clock, now: Date): { ok: boolean; line: string };
  /** Archive the rehearsal run (undo of startRehearsal); returns the archive path or null. */
  archiveRehearsal(version: string): string | null;
  post(key: string, to: string, body: string): number | string | null;
  /** Knob → `version` ⊕ the quick-surgery run (createdBy release-rocket). Absent = not wired (the action fails, L0 escalates). */
  startCutRun?(version: string, clock: Clock, now: Date): { ok: boolean; line: string; from?: string | null };
  /** One pass of the existing idle-with-work wake for `version`'s cut (marker first — never twice). */
  wakeAfterCut?(version: string, now: Date): { ok: boolean; line: string };
  /** RELEASE-ROCKET-TICK-WATCHDOG: one countdown tick through the executor's own door (`release graph tick` · detached). */
  kickTick?(version: string, now: Date): { ok: boolean; line: string };
}

/** RELEASE-ROCKET-TICK-WATCHDOG: an open run whose executor tick went quiet past tick_stale_min (0.4.10: 74 min · 2 h 15 min gaps). */
function tickStalled(v: ReleaseView): boolean {
  if (!v.run?.exists || v.run.done || v.tickAgeMin === undefined) return false;
  return v.tickAgeMin === null || v.tickAgeMin >= pn('tick_stale_min');
}

/** Another version's cut or publish is currently running (rehearsal waits). */
function isRehearsalBlocked(v: ReleaseView, rehDue: RehearsalDue | null): string | null {
  if (!rehDue) return null;
  if (rehDue.blockedByRun) return rehDue.blockedByRun;
  if (v.cutDue && v.cutDue.version !== rehDue.version) return v.cutDue.version;
  if (v.version !== rehDue.version && v.run?.exists && !v.run.done && !v.published) return v.version;
  return null;
}

export type MilestoneId = 'rehearsal' | 'cut' | 'publish';
export interface Milestone { readonly id: MilestoneId; readonly dueAt: string; readonly state: 'done' | 'started' | 'pending' | 'late' | 'skipped'; readonly why: string }

const startedStatus = (s: string | undefined, mode: RunView['mode']) =>
  s === 'running' || s === 'done' || s === 'skipped' || (mode === 'shadow' && s === 'would-run');

/** Milestones of a release view at `now` — pure. */
export function milestones(v: ReleaseView, now: Date): Milestone[] {
  if (!v.clock) return [];
  const t = now.getTime(); const graceMs = pn('grace_min') * 60_000;
  const pub = Date.parse(v.clock.publishAt);
  const out: Milestone[] = [];
  // rehearsal: started = a rehearsal run exists; irrelevant once publish has passed or the version is published — and once the
  // release run is open past the cut time (RELEASE-CUT-TRIGGER-OWNER: a dry-run after the real cut only competes with it).
  {
    const due = Date.parse(v.clock.rehearsalAt);
    const cutPassedWithRun = !!v.run?.exists && t >= Date.parse(v.clock.cutAt);
    const state: Milestone['state'] = v.rehearsal?.done ? 'done' : v.rehearsal?.exists ? 'started'
      : v.published || t >= pub || cutPassedWithRun ? 'skipped' : t >= due + graceMs ? 'late' : 'pending';
    out.push({ id: 'rehearsal', dueAt: v.clock.rehearsalAt, state, why: state === 'late' ? `예행 ${pn('grace_min')}분 넘게 안 시작` : state });
  }
  // cut and publish are judged only on a named clock (run · schedule) — the default clock only drives the rehearsal.
  if (v.clockSource !== 'default') {
    const cutDue = Date.parse(v.clock.cutAt);
    const cutStep = v.run?.steps.cut;
    const cutState: Milestone['state'] = v.published || cutStep === 'done' ? 'done' : startedStatus(cutStep, v.run?.mode) ? 'started'
      : t >= cutDue + graceMs ? 'late' : 'pending';
    out.push({ id: 'cut', dueAt: v.clock.cutAt, state: cutState, why: cutState === 'late' ? (v.run?.exists ? `컷 단계 ${cutStep ?? '없음'}` : '발행 런 없음') : cutState });
    const pubState: Milestone['state'] = v.published ? 'done' : v.run?.done ? 'done' : t >= pub + graceMs ? 'late' : v.run?.exists ? 'started' : 'pending';
    out.push({ id: 'publish', dueAt: v.clock.publishAt, state: pubState, why: pubState === 'late' ? `발행 안 됨${v.run?.hardStop ? ` · hard stop: ${v.run.hardStop}` : ''}` : pubState });
  }
  return out;
}

export function createBody(env: BodyEnv, deps: ReleaseRocketDeps = liveDeps(env.stateRoot, env.card)): AgentBody {
  let last: ReleaseView | null = null;
  return {
    observe(ctx): Observation {
      const v = deps.readRelease(ctx.now);
      last = v;
      if (!v) return { kpi: null, subjects: [], facts: ['발행 판(현재 버전·런 상태)을 읽지 못함 — KPI 모름'] };
      // a newer version's cut has come while the knob still names this one → this view is superseded: its own milestones
      // (rehearsal · waiver · publish) are moot — only the cut-due version counts (test universe 11-30: a stale 0.9.39 knob
      // planned start-rehearsal:0.9.39 next to start-cut-run:0.9.40).
      const superseded = !!v.cutDue && v.cutDue.version !== v.version;
      const ms = superseded ? [] : milestones(v, ctx.now);
      const facts: string[] = [`판 ${v.version}${v.published ? ' (발행 완료)' : ''} · 시각 출처 ${v.clockSource ?? '없음'}`];
      if (v.clock) facts.push(`예행 ${v.clock.rehearsalAt} · 컷 ${v.clock.cutAt} · 발행 ${v.clock.publishAt}`);
      else facts.push('시각 모름(런·일정·기본값 없음)');
      if (v.run) facts.push(`발행 런 ${v.run.exists ? (v.run.done ? '끝' : '진행') : '없음'}${v.run.hardStop ? ` · hard stop ${v.run.hardStop}` : ''}`);
      if (v.rehearsal?.exists) facts.push(`예행 런 ${v.rehearsal.done ? '끝' : '진행'}`);
      if (v.yellow) {
        const nc = v.yellow.filter(c => !c.critical);
        facts.push(`노랑 칸 ${v.yellow.length} (크리티컬 ${v.yellow.length - nc.length} · 면제 후보 ${nc.length})`);
      } else facts.push('체크리스트를 읽지 못함 — 면제 제안 없음');
      const due = v.cutDue ?? null;
      const rehDue = v.rehearsalDue ?? null;
      const rehBlockedBy = isRehearsalBlocked(v, rehDue);
      if (due) {
        facts.push(`컷 시각 지남 · ${due.version} (컷 ${due.clock.cutAt}) — release.graph.version ${due.graphVersion ?? '없음'}${due.hasRun ? '' : ' · 런 없음'}${due.handCut ? ` · 손 컷 있음(cut.sha ${due.handCut} — 그래프가 이어받음)` : ''}`);
        if (due.graphMode !== 'live') facts.push(`release.graph.mode=${due.graphMode ?? '없음'} — 컷 런 자동 시작 안 함(모드는 OP 손잡이)`);
      }
      if (rehDue) {
        facts.push(rehBlockedBy
          ? `다음 판 예행 대기 · ${rehDue.version} (예행 ${rehDue.clock.rehearsalAt}) — ${rehBlockedBy} 컷/발행 진행 중`
          : `다음 판 예행 시각 · ${rehDue.version} (예행 ${rehDue.clock.rehearsalAt} · 컷 ${rehDue.clock.cutAt})`);
      }
      if (tickStalled(v)) facts.push(`발행 그래프 틱 정지 — 마지막 틱 ${v.tickAgeMin === null ? '없음' : `${Math.round(v.tickAgeMin!)}분 전`} (기준 ${pn('tick_stale_min')}분) · 열린 런 ${v.version}`);
      if (v.run?.exists && v.run.steps.cut === 'done') facts.push(`컷 끝 · 이월 ${v.run.rolledOver === true ? '됨' : v.run.rolledOver === false ? '아직' : '모름'} · 깨움 ${v.cutWoken === true ? '보냄' : v.cutWoken === false ? '아직' : '모름'}${v.run.createdBy ? ` · 런 주인 ${v.run.createdBy}` : ''}`);
      const subjects: Subject[] = ms.map(m => ({ id: `${v.version}:${m.id}`, kind: `milestone-${m.state}`, summary: `${m.id} ${m.dueAt} · ${m.why}`,
        ageMin: Math.max(0, (ctx.now.getTime() - Date.parse(m.dueAt)) / 60_000) }));
      const late = ms.filter(m => m.state === 'late');
      // a cut-due version the view is not on yet (stale knob) whose cut is late counts as one late milestone (the L0 escalates it)
      const dueLate = superseded && !!due && ctx.now.getTime() >= Date.parse(due.clock.cutAt) + pn('grace_min') * 60_000;
      if (dueLate) subjects.push({ id: `${due!.version}:cut`, kind: 'milestone-late', summary: `cut ${due!.clock.cutAt} · 런 없음(release.graph.version ${due!.graphVersion ?? '없음'})`, ageMin: Math.max(0, (ctx.now.getTime() - Date.parse(due!.clock.cutAt)) / 60_000) });
      const rehDueLate = !!rehDue && !rehBlockedBy && (superseded || rehDue.version !== v.version)
        && ctx.now.getTime() >= Date.parse(rehDue.clock.rehearsalAt) + pn('grace_min') * 60_000;
      if (rehDueLate) subjects.push({ id: `${rehDue!.version}:rehearsal`, kind: 'milestone-late', summary: `rehearsal ${rehDue!.clock.rehearsalAt} · 예행 ${pn('grace_min')}분 넘게 안 시작`, ageMin: Math.max(0, (ctx.now.getTime() - Date.parse(rehDue!.clock.rehearsalAt)) / 60_000) });
      const patterns = late.map(m => ({ key: `late:${m.id}`, lesson: `${m.id} 이정표가 늦는 일이 반복된다(${m.why}) — 그 단계의 선행 조건을 시각 전에 미리 본다.` }));
      return { kpi: v.clock || due || rehDue ? late.length + (dueLate ? 1 : 0) + (rehDueLate ? 1 : 0) : null, subjects, facts, ...(patterns.length ? { patterns } : {}) };
    },
    plan(_obs, ctx): PlannedAction[] {
      if (!last) return [];
      const out: PlannedAction[] = [];
      const due = last.cutDue ?? null;
      if (due && due.graphMode === 'live')
        out.push({ action: 'start-cut-run', target: due.version, why: `컷 시각 ${due.clock.cutAt} 지남 · release.graph.version ${due.graphVersion ?? '없음'}${due.hasRun ? '' : ' · 런 없음'}` });
      if (tickStalled(last))
        out.push({ action: 'kick-tick', target: last.version, why: `열린 런 ${last.version} · 마지막 틱 ${last.tickAgeMin === null ? '없음' : `${Math.round(last.tickAgeMin!)}분 전`} ≥ ${pn('tick_stale_min')}분 — 실행기 자기 문으로 한 틱` });
      if (!last.published && last.run?.exists && last.run.steps.cut === 'done' && last.run.rolledOver !== false && last.cutWoken === false)
        out.push({ action: 'wake-after-cut', target: last.version, why: `${last.version} 컷 끝 · 이월 ${last.run.rolledOver ? '됨' : '모름'} · 손 전원 다음 판으로 한 번 깨움` });
      const rehDue = last.rehearsalDue ?? null;
      const rehBlockedBy = isRehearsalBlocked(last, rehDue);
      if (rehDue && !rehBlockedBy)
        out.push({ action: 'start-rehearsal', target: rehDue.version, why: `예행 시각 ${rehDue.clock.rehearsalAt} 도래 · 예행 런 없음` });
      if (!last.clock || (due && due.version !== last.version)) return out; // superseded view: nothing else for the old version
      const ms = milestones(last, ctx.now);
      if (ms.some(m => m.id === 'rehearsal' && m.state === 'late') && rehDue?.version !== last.version)
        out.push({ action: 'start-rehearsal', target: last.version, why: `예행 시각 ${last.clock.rehearsalAt} + ${pn('grace_min')}분 지남 · 예행 런 없음` });
      const pub = Date.parse(last.clock.publishAt); const t = ctx.now.getTime();
      const nc = (last.yellow ?? []).filter(c => !c.critical);
      if (!last.published && nc.length && t >= pub - pn('waiver_window_min') * 60_000 && t < pub)
        out.push({ action: 'propose-waiver', target: last.version, why: `발행 ${Math.round((pub - t) / 60_000)}분 전 · 크리티컬 아닌 노랑 ${nc.length}` });
      return out;
    },
    actions: {
      'start-cut-run': {
        describe: '컷 시각이 온 판으로 release.graph.version 을 옮기고 퀵 서저리 발행 런을 연다(createdBy release-rocket · 손 컷이 있으면 그래프가 이어받음 · 되돌림: 손잡이를 이전 판으로 · 런 보관) — 발행·NO-GO 는 하지 않음',
        run(target, ctx): ActionResult {
          const due = last?.cutDue ?? null;
          if (!due || due.version !== target) return { ok: false, line: `${target}: 컷 시각이 온 판이 아니다` };
          if (due.graphMode !== 'live') return { ok: false, line: `${target}: release.graph.mode=${due.graphMode ?? '없음'} — 모드는 OP 손잡이(바꾸지 않음)` };
          if (!deps.startCutRun) return { ok: false, line: `${target}: 컷 런 문이 배선되지 않음` };
          const r = deps.startCutRun(target, due.clock, ctx.now);
          const from = r.from !== undefined ? r.from : due.graphVersion;
          return { ok: r.ok, line: r.line, ref: `release-graph:${target}`,
            ...(r.ok ? { undo: `release.graph.version ${from ?? '(없음)'} 으로 되돌림 · 런 보관(release-graph/${target} → .bak) — 컷 단계가 이미 돌았으면 그 작업트리는 손으로` } : {}) };
        },
      },
      'kick-tick': {
        describe: '열린 발행 런의 실행기 틱이 멈췄을 때(tick_stale_min) 실행기 자기 문(release graph tick)으로 한 틱 — 단계·완료 표시는 실행기가 정한다(되돌릴 것 없음)',
        run(target, ctx): ActionResult {
          if (!last || last.version !== target || !tickStalled(last)) return { ok: false, line: `${target}: 틱이 멈춘 열린 런이 아니다` };
          if (!deps.kickTick) return { ok: false, line: `${target}: 틱 문이 배선되지 않음` };
          const r = deps.kickTick(target, ctx.now);
          return { ok: r.ok, line: r.line, ref: `release-graph:${target}`, undo: '틱 한 번 — 되돌릴 기록 없음(실행기 잠금이 겹친 틱을 막는다)' };
        },
      },
      'wake-after-cut': {
        describe: `컷이 끝난 판의 손·자리를 한 번 깨운다(기존 ${CUT_WAKE_TRIGGER} 문 한 틱 · 자리마다 30분 한 번 · 판마다 한 번)`,
        run(target, ctx): ActionResult {
          if (!last || last.version !== target || last.run?.steps.cut !== 'done') return { ok: false, line: `${target}: 컷이 끝난 지금 판이 아니다` };
          if (last.cutWoken !== false) return { ok: false, line: `${target}: 컷 깨움 이미 보냄` };
          if (!deps.wakeAfterCut) return { ok: false, line: `${target}: 깨움 문이 배선되지 않음` };
          const r = deps.wakeAfterCut(target, ctx.now);
          return { ok: r.ok, line: r.line, ref: `trigger:${CUT_WAKE_TRIGGER}`, undo: '깨움만 — 되돌릴 기록 없음(우편은 깨움 문이 자리마다 30분 한 번)' };
        },
      },
      'start-rehearsal': {
        describe: '시각이 지났는데 안 시작된 예행을 연다(dry-run 부분 · push·publish·tag·rail 없음 · 되돌림: 예행 런 보관)',
        run(target, ctx): ActionResult {
          if (!last) return { ok: false, line: `${target}: 발행 상태를 읽지 못함` };
          const forNext = last.rehearsalDue?.version === target ? last.rehearsalDue : null;
          if (forNext) {
            const blockedBy = isRehearsalBlocked(last, forNext);
            if (blockedBy) return { ok: false, line: `${target}: 다른 판(${blockedBy}) 컷/발행 진행 중 — 예행 대기` };
          } else {
            if (last.version !== target || !last.clock) return { ok: false, line: `${target}: 지금 판이 아니다` };
            if (last.rehearsal?.exists) return { ok: false, line: `${target}: 예행 런이 이미 있다` };
          }
          const clock = forNext ? forNext.clock : last.clock!;
          const r = deps.startRehearsal(target, clock, ctx.now);
          return { ok: r.ok, line: r.line, ref: `release-graph:${target}-rehearsal`, ...(r.ok ? { undo: `archiveRehearsal ${target} (release-graph/${target}-rehearsal → 보관 · 실발행 런은 안 건드림)` } : {}) };
        },
      },
      'archive-rehearsal': {
        describe: '예행 런을 보관한다(start-rehearsal 의 되돌림 · 실발행 런은 안 건드림)',
        run(target): ActionResult {
          if (!/^\d+\.\d+\.\d+$/u.test(target)) return { ok: false, line: `${target}: 버전(x.y.z)이 아니다` };
          const where = deps.archiveRehearsal(target);
          return where ? { ok: true, line: `${target}-rehearsal 보관 → ${where}`, ref: `release-graph:${target}-rehearsal` } : { ok: false, line: `${target}: 보관할 예행 런 없음` };
        },
      },
      'propose-waiver': {
        describe: '발행 2시간 안 · 크리티컬 아닌 노랑 칸 면제를 OP 에 제안한다(우편만 · 면제 기록은 하지 않음)',
        run(target, ctx): ActionResult {
          if (!last || last.version !== target) return { ok: false, line: `${target}: 지금 판이 아니다` };
          const nc = (last.yellow ?? []).filter(c => !c.critical);
          if (!nc.length) return { ok: false, line: `${target}: 면제 후보 없음` };
          const ids = nc.map(c => c.id);
          const id = deps.post(`release-waiver:${target}:${ids.slice().sort().join(',').slice(0, 300)}`, ctx.card.supervisor,
            `[${ctx.card.name} · 면제 제안] ${target} 발행 ${last.clock?.publishAt ?? '?'} 전 — 크리티컬 아닌 노랑 ${ids.length}: ${ids.slice(0, 12).join(', ')}${ids.length > 12 ? ` +${ids.length - 12}` : ''} · 크리티컬 ${(last.yellow ?? []).length - ids.length} 는 제외 · 결정은 OP: ELANOUS_TRACK=OP eln release checklist set <id> --disposition known-issue`);
          return { ok: id !== null, line: id !== null ? `면제 제안 우편 ${cardLabel(id)} (${ids.length} 칸)` : '면제 제안 이미 보냄(같은 칸 묶음)', ...(id !== null ? { ref: postedMsgRef(id) } : {}), undo: '제안만 — 기록된 면제 없음(OP 가 무시하면 끝)' };
        },
      },
    },
  };
}

// ── live ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Cadence YAML default clock around `now` (graphs/policies/release-cadence.yaml · local timezone alignment). */
export function defaultClock(now: Date): Clock {
  const cadence = loadReleaseCadencePolicy();
  const c = deriveCadenceClock(cadence, now, { graceMin: pn('grace_min'), useLocalTz: true });
  return { rehearsalAt: c.rehearsalAt, cutAt: c.cutAt, publishAt: c.publishAt };
}

type Exec = typeof import('../../release-loop/release-graph-exec.js');
const runView = (s: import('../../release-loop/release-graph-exec.js').RunState | null, mode: RunView['mode']): RunView =>
  s ? { exists: true, mode, done: !!s.done && (mode !== 'live' || !hasWouldRunSteps(s)), hardStop: s.hardStop ? s.hardStop.reason.slice(0, 120) : null, steps: Object.fromEntries(Object.entries(s.steps).map(([k, v]) => [k, v.status])),
    rolledOver: !!s.rolloverAtCutDone, createdBy: s.createdBy ?? null }
    : { exists: false, done: false, hardStop: null, steps: {} };


export function liveDeps(stateRoot: string, card?: AgentCard): ReleaseRocketDeps {
  const post = livePost(stateRoot, card, AGENT_ID);
  const exec = (): Exec => require('../../release-loop/release-graph-exec.js') as Exec;
  return {
    readRelease(now) {
      try {
        const { homedir } = require('node:os') as typeof import('node:os');
        const { join } = require('node:path') as typeof import('node:path');
        const cv = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
        // The rocket follows the release graph run being launched (release.graph.version), not the board: the board flips to
        // <v+1> at publish while <v>'s npm/verify tail still runs (CURRENT-RELEASE-ONE-SOURCE).
        const cur = cv.resolveCurrentVersion({ hqRoot: join(homedir(), 'elanous-hq'), graphVersion: cv.readReleaseGraphVersion(), boardVersion: null });
        const version = cur.version.replace(/-.*$/u, '');
        const x = exec();
        const knob = readGraphKnob();
        const mode = x.configuredMode(version, { release: { graph: knob } });
        const run = (() => { try { return x.loadRun(stateRoot, version); } catch { return null; } })();
        const reh = (() => { try { return x.loadRun(stateRoot, x.rehearsalKey(version)); } catch { return null; } })();
        let clock: Clock | null = null; let clockSource: ClockSource | null = null;
        if (run?.clock) { clock = { rehearsalAt: run.clock.rehearsalAt, cutAt: run.clock.cutAt, publishAt: run.clock.publishAt }; clockSource = 'run'; }
        else if (cur.schedule?.cutAt && cur.schedule.publishAt) {
          const derived = deriveClockFromPublishAt(loadReleaseCadencePolicy(), cur.schedule.publishAt, { cutAt: cur.schedule.cutAt });
          clock = { rehearsalAt: derived.rehearsalAt, cutAt: derived.cutAt, publishAt: derived.publishAt }; clockSource = 'schedule';
        } else if (!cur.published) { clock = defaultClock(now); clockSource = 'default'; }
        let yellow: YellowCell[] | null = null;
        try {
          const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
          const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
          const cadencePolicy = loadReleaseCadencePolicy();
          yellow = listChecklist(version, releaseLedgerRoot()).items.filter(i => i.status === 'yellow').map(i => {
            const evalResult = evaluateCadenceWaiver(cadencePolicy, { priority: i.priority, must: Boolean(i.must), disposition: i.disposition, reason: 'proposal' });
            return { id: i.id, critical: evalResult.critical, why: evalResult.why };
          });
        } catch { yellow = null; }
        // RELEASE-CUT-TRIGGER-OWNER: the cut-due version (schedule cutAt passed · not published · knob/run not on it).
        let cutDue: CutDue | null = null;
        let rehearsalDue: RehearsalDue | null = null;
        try {
          const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
          const { existsSync, readFileSync } = require('node:fs') as typeof import('node:fs');
          const ledgerRoot = releaseLedgerRoot();
          const rows = existsSync(join(ledgerRoot, 'release', 'features.sqlite'))
            ? (require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js')).readSchedules(ledgerRoot) : [];
          const hasRun = (v: string) => { try { return !!x.loadRun(stateRoot, v); } catch { return false; } };
          const published = (v: string) => cv.isPublishedVersion(v, ledgerRoot);
          cutDue = cutDueOf({ now, schedules: rows, graph: knob, hasRun, published,
            handCut: (v) => { try { return readFileSync(join(x.releaseHome(v), 'cut.sha'), 'utf8').trim().slice(0, 12) || null; } catch { return null; } } });
          rehearsalDue = rehearsalDueOf({ now, schedules: rows, hasRun, published,
            hasRehearsal: (v) => { try { return !!x.loadRun(stateRoot, x.rehearsalKey(v)); } catch { return false; } },
            otherRunning: (v) => {
              try {
                for (const k of x.listRuns(stateRoot)) {
                  if (k === v || k.endsWith('-rehearsal')) continue;
                  const r = x.loadRun(stateRoot, k);
                  if (r && !r.done && !published(r.version)) return r.version;
                }
              } catch { /* ignore */ }
              return null;
            } });
        } catch { cutDue = null; rehearsalDue = null; }
        const woken = (() => { try { return (require('node:fs') as typeof import('node:fs')).existsSync(cutWakeMarker(stateRoot, version)); } catch { return undefined; } })();
        // RELEASE-ROCKET-TICK-WATCHDOG: the executor's own heartbeat (rewritten by every tick · the trigger's goal file).
        const tickAgeMin = (() => { try { return (now.getTime() - (require('node:fs') as typeof import('node:fs')).statSync(join(stateRoot, 'release-graph', 'last-tick.json')).mtimeMs) / 60_000; } catch { return null; } })();
        return { version, published: cur.published, clock, clockSource, run: runView(run, mode), rehearsal: runView(reh, mode), yellow, cutDue, rehearsalDue, tickAgeMin, ...(woken !== undefined ? { cutWoken: woken } : {}) };
      } catch { return null; }
    },
    startRehearsal(version, clock, now) {
      try {
        const x = exec();
        const release = x.loadRun(stateRoot, version);
        const at = now.toISOString();
        x.createRehearsal(stateRoot, { version, clock: release ? { ...release.clock, rehearsalAt: at } : { ...clock, rehearsalAt: at } }, now);
        return { ok: true, line: `예행 런 ${version}-rehearsal 생성(${at.slice(11, 16)}Z) — release-rocket 틱(2분)이 진행` };
      } catch (e) { return { ok: false, line: `예행 생성 실패 — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
    },
    archiveRehearsal(version) {
      try { return (require('../../cli/release-graph-cli.js') as typeof import('../../cli/release-graph-cli.js')).archiveRehearsal(stateRoot, version); } catch { return null; }
    },
    post: (key, to, body) => post(key, to, body, 'request'),
    startCutRun(version, clock, now) {
      try {
        const knob = require('../../release-loop/release-graph-knob.js') as typeof import('../../release-loop/release-graph-knob.js');
        const r = knob.startCutRun({ stateRoot, version, clock, by: AGENT_ID, cause: `cut time ${clock.cutAt} (schedule) · RELEASE-CUT-TRIGGER-OWNER`, now });
        return { ok: true, from: r.from, line: `컷 런 ${version} ${r.created ? '열림' : '이미 있음'}(by ${r.createdBy ?? '?'} · quick-surgery) · release.graph.version ${r.knobChanged ? `${r.from ?? '없음'} → ${r.to}` : `${r.to} 그대로`} — 발행 그래프 틱(2분)이 컷 단계를 연다(손 컷이 있으면 이어받음)` };
      } catch (e) { return { ok: false, line: `컷 런 시작 실패 — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
    },
    kickTick(version) {
      try {
        const { spawnElanous } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
        const child = spawnElanous(['release', 'graph', 'tick', '--json'], { stateDir: stateRoot, detached: true, stdio: 'ignore' });
        child.unref();
        return { ok: true, line: `${version} 틱 정지 → eln release graph tick${child.pid ? ` (pid ${child.pid})` : ''} — 실행기가 다음 단계를 정한다` };
      } catch (e) { return { ok: false, line: `틱 실행 실패 — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
    },
    wakeAfterCut(version, now) {
      const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
      const { dirname } = require('node:path') as typeof import('node:path');
      const marker = cutWakeMarker(stateRoot, version);
      try { mkdirSync(dirname(marker), { recursive: true }); writeFileSync(marker, `${JSON.stringify({ at: now.toISOString(), by: AGENT_ID, trigger: CUT_WAKE_TRIGGER })}\n`, { flag: 'wx' }); }
      catch (e) { return { ok: false, line: (e as NodeJS.ErrnoException).code === 'EEXIST' ? `${version} 컷 깨움 이미 보냄` : `깨움 표식 쓰기 실패 — ${String(e).slice(0, 120)}` }; }
      try {
        const { spawnElanous } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
        const child = spawnElanous(['loop', 'trigger', 'tick', '--only', CUT_WAKE_TRIGGER], { stateDir: stateRoot, detached: true, stdio: 'ignore' });
        child.unref();
        return { ok: true, line: `${version} 컷 끝 → eln loop trigger tick --only ${CUT_WAKE_TRIGGER}${child.pid ? ` (pid ${child.pid})` : ''} — 일 있는 유휴 자리에 한 번씩(자리마다 30분 한 번)` };
      } catch (e) { return { ok: false, line: `깨움 실행 실패 — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
    },
  };
}
