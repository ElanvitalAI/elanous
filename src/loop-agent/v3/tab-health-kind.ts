// LOOP-AGENT v3 executor kind `tab-health.observe` — HAND-TAB-NORMALIZE (대표 11-30 05:2x «손탭 정상화 … 누가 책임소재를 쥐고
// 있는지 명확하게 어싸인하고 액션이 없지 않도록»). A whole body as ONE shared kind (no per-agent TS): any graph body whose kind
// is this one keeps its seats' tabs healthy with its own policies — today graphs/triggers/hand-tab-health.yaml, owned by
// loop:dsp (its agent.yaml supervises: hand-tab-health · KPI hand_tab_healthy).
//
// observe = the fed snapshot rows (src/fed-observe: els panes ⊕ log queue depths ⊕ last turns ⊕ unread mail ⊕ hand pool) →
//   kit/tab-health judge → one kit/case-ledger case per unhealthy tab (domain hand-tab · the episode memory) → KPI = unhealthy
//   tabs older than tab_sustain_min (null when the rows cannot be read — never 0).
// plan = kit/tab-health planTabs: restart (same session · ≤ tab_restarts_per_tick · working hands never) → the one «eln work
//   next» wake once the restarted tab is alive → tab_restarts_before_incident restarts that did not help → ONE incident
//   (owner GUARDIAN · coordinator OP) → a healthy tab closes its case.
// doors (existing only): live TUI → seat-control migrate (same pane · same session · current install · its in-place watcher
//   carries the draft and queued lines) · exited pane → the same session reopened with --resume in the same workspace/folder
//   (els pane close ⊕ els new — no work-release ritual: the cell, worktree and session stay the hand's) · wake → OP's wake door
//   (shared wake ledger · opSeatWake) · incident → kit/incident.
//
// 세 얼굴: 관측 = the rows ⊕ the case ledger (eln loop body hand-tab-health status · `eln loop owners` detect→act) / 판단 근거 =
//   the graph's body.policies through pn() / 수복과 인계 = the ladder above · every door is a port (sims inject them).
import { updateHelperTitle, updateHelperWorkspace } from '../../seat/update-helper-pane.js';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { pn } from '../policy-context.js';
import { moveCase, noteCase, openCase, readCases, type Case } from '../../kit/case-ledger/index.js';
import { debug } from '../../debug/log.js';
import { classKo, judgeTabs, kpiIncidentDue, planLlm, planTabs, quotaWait, readScreenSignatures, reasonKo, sustainedUnhealthy, tabPolicy, TAB_CLASSES, type LlmEpisode, type LlmStep, type ScreenSignatures, type TabClass, type TabEpisode, type TabRow, type TabStep, type TabVerdict } from '../../kit/tab-health/index.js';

export const TAB_HEALTH_KIND = 'tab-health.observe';
/** How a tab was restarted · remote-migrate = a hand on another els host moved in place by that host's own update-seat. */
export type RestartMode = 'migrate' | 'exit-resume' | 'fresh-handoff' | 'remote-migrate';
export const TAB_CASE_DOMAIN = 'hand-tab';

export interface TabHealthDeps {
  /** The seat rows (fed snapshot SeatRow) · null = not readable this tick. */
  rows(now: Date): Promise<readonly TabRow[] | null> | readonly TabRow[] | null;
  /** HAND-TAB-HEAL-STEWARD: optional seat-state folder / manifest registration preparation before restart. */
  ensureSeatState?(seat: string, now: Date): Promise<{ ok: boolean; created?: boolean; line: string }> | { ok: boolean; created?: boolean; line: string };
  /** Restart one tab on its own session (re-reads the live pane first · falls back to exit+resume or fresh+HANDOFF). */
  restart(seat: string, v: TabVerdict, now: Date): Promise<{ ok: boolean; line: string; mode?: RestartMode }> | { ok: boolean; line: string; mode?: RestartMode };
  /** The one «eln work next» wake after a restart. */
  wake(seat: string, now: Date): Promise<{ ok: boolean; line: string; workNextRc?: number }> | { ok: boolean; line: string; workNextRc?: number };
  /** One incident for a tab the restarts did not heal (owner = GUARDIAN / RUN-DOCTOR · coordinator = OP).
   *  opts (HAND-LLM-ERROR-AUTO-RESUME): another key / owner (provider switch · KPI streak · credits). */
  incident(seat: string, detail: string, now: Date, opts?: { key?: string; owner?: string }): { ok: boolean; line: string; ref?: string };
  /** HAND-LLM-ERROR-AUTO-RESUME: each hand pane's screen (seat → plain text) for the seats asked · null = not readable. */
  screens?(seats: readonly string[], now: Date): Promise<ReadonlyMap<string, string> | null> | ReadonlyMap<string, string> | null;
  /** The screen signatures pack (graphs/policies/hand-tab-screen.yaml) · null = classes from reasons only. */
  signatures?(): ScreenSignatures | null;
  /** Type one resume line into an llm-error-stopped tab (remote panes = the els do path — the owner control door refuses them). */
  resume?(seat: string, text: string, now: Date): Promise<{ ok: boolean; line: string }> | { ok: boolean; line: string };
  /** One card to OP (deduped by key in the mail store) — the KPI streak and the credits-mode hands. */
  card?(key: string, to: string, body: string, now: Date): { ok: boolean; line: string };
  /** ACP-PARITY-RESUME-RESET: the subscription brains (payers) a quota-exhausted hand may move to — read from the mix policy
   *  (graphs/policies/llm/mix.yaml payers minus pacing.spill_to and «mixed») · never a paid metered API. */
  subscriptionBrains?(): readonly string[];
}

const caseId = (seat: string) => `tab:${seat}`;
const llmCaseId = (seat: string) => `llm:${seat}`;
const KPI_CASE = 'kpi:hand_tab_healthy';
const CREDITS_CASE = 'credits:hands';
const llmEpisodeOf = (c: Case): LlmEpisode => ({
  seat: c.id.replace(/^llm:/u, ''),
  resumes: Array.isArray(c.meta.resumes) ? (c.meta.resumes as unknown[]).filter((x): x is string => typeof x === 'string') : [],
  proposed: c.meta.proposed === true,
  ...(typeof c.meta.quotaSeenAt === 'string' ? { quotaSeenAt: c.meta.quotaSeenAt } : {}),
  ...(typeof c.meta.quotaResetAt === 'string' ? { quotaResetAt: c.meta.quotaResetAt } : {}),
  ...(c.meta.handoffProposed === true ? { handoffProposed: true } : {}),
});
type MetaStep = { readonly action: 'kpi-incident' | 'credits-card'; readonly seat: string; readonly why: string };
const meta = (c: Case) => c.meta as { restarts?: number; lastRestartAt?: string | null; restartOk?: boolean; woke?: boolean; unreadAtWake?: number | null; workNextRc?: number | null };
export const episodeOf = (c: Case): TabEpisode => ({
  seat: c.id.replace(/^tab:/u, ''), detectedAt: c.detectedAt, state: c.state,
  restarts: meta(c).restarts ?? 0, lastRestartAt: meta(c).lastRestartAt ?? null, restartOk: meta(c).restartOk === true, woke: meta(c).woke === true,
  ...(meta(c).unreadAtWake !== undefined ? { unreadAtWake: meta(c).unreadAtWake ?? null } : {}),
  ...(meta(c).workNextRc !== undefined ? { workNextRc: meta(c).workNextRc ?? null } : {}),
});

export function createTabHealthBody(env: BodyEnv, deps: TabHealthDeps = liveTabHealthDeps(env)): AgentBody {
  const by = `loop:${env.card.id}`;
  const owner = env.card.address;
  let verdicts: TabVerdict[] = []; let steps: TabStep[] = []; let llmSteps: LlmStep[] = []; let metaSteps: MetaStep[] = [];
  let sig: ScreenSignatures | null = null; let kpiNow: number | null = null; let creditsSeats: string[] = [];
  const allCases = () => readCases(env.stateRoot, TAB_CASE_DOMAIN);
  const cases = () => allCases().filter(c => c.id.startsWith('tab:'));
  const caseById = (id: string) => allCases().find(c => c.id === id) ?? null;

  const observe = async (ctx: { now: Date }): Promise<Observation> => {
    const p = tabPolicy(pn);
    const raw = await deps.rows(ctx.now);
    if (!raw) { verdicts = []; steps = []; llmSteps = []; metaSteps = []; return { kpi: null, subjects: [], facts: ['손탭 줄(fed snapshot) 읽기 실패 → 모름'] }; }
    // HAND-LLM-ERROR-AUTO-RESUME: the screen of every idle hand pane (a working pane needs no reading) → the screen class
    try { sig = deps.signatures ? deps.signatures() : null; } catch { sig = null; }
    let rows: readonly TabRow[] = raw;
    if (sig && deps.screens) {
      const want = raw.filter(r => r.role === 'hand' && r.pane !== 'NO-PANE' && r.pane !== 'EXITED' && r.pane !== 'WORKING' && r.screen === undefined).map(r => r.seat.toUpperCase());
      let screens: ReadonlyMap<string, string> | null = null;
      try { screens = want.length ? await deps.screens(want, ctx.now) : null; } catch { screens = null; }
      if (screens) rows = raw.map(r => (r.screen === undefined && screens!.has(r.seat.toUpperCase()) ? { ...r, screen: screens!.get(r.seat.toUpperCase())! } : r));
    }
    verdicts = judgeTabs(rows, p, ctx.now, sig);
    for (const v of verdicts.filter(x => x.reasons.length && !x.working)) {
      openCase(env.stateRoot, { domain: TAB_CASE_DOMAIN, id: caseId(v.seat), subject: `${v.seat} 손탭`, owner, slaMin: p.sustainMin, by,
        why: v.bgDeadlineExceeded ? `bg 이주 지연 기한 초과(${v.reasons.map(r => reasonKo[r]).join(' · ')})` : v.reasons.map(r => reasonKo[r]).join(' · '),
        meta: { reasons: v.reasons, restarts: 0, restartOk: false, woke: false, lastRestartAt: null } }, ctx.now);
    }
    // the llm-error ladder: one case per stopped tab (llm:<SEAT>) · a tab no longer stopped closes its case
    const llmSick = new Set(verdicts.filter(v => v.reasons.includes('llm-error') && !v.working).map(v => v.seat));
    for (const seat of llmSick) {
      const v = verdicts.find(x => x.seat === seat)!;
      const quota = v.cls === 'quota-exhausted';
      const c = openCase(env.stateRoot, { domain: TAB_CASE_DOMAIN, id: llmCaseId(seat), subject: `${seat} ${quota ? '구독 창 소진' : 'LLM 오류 멈춤'}`, owner, slaMin: p.sustainMin, by,
        why: quota ? `구독 창 소진(화면)${v.quotaResetAt ? ` — 재개 ${v.quotaResetAt}` : ''}` : 'Could not process 로 멈춤(화면)',
        meta: { resumes: [], proposed: false, ...(quota ? { quotaSeenAt: ctx.now.toISOString(), ...(v.quotaResetAt ? { quotaResetAt: v.quotaResetAt } : {}) } : {}) } }, ctx.now);
      // ACP-PARITY-RESUME-RESET: an open case remembers when the window was first seen closed and the latest reset it named
      if (quota && c && c.state !== 'resolved') {
        const add: Record<string, unknown> = {};
        if (typeof c.meta.quotaSeenAt !== 'string') add.quotaSeenAt = ctx.now.toISOString();
        if (v.quotaResetAt && c.meta.quotaResetAt !== v.quotaResetAt) add.quotaResetAt = v.quotaResetAt;
        if (Object.keys(add).length) noteCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, { by, why: `구독 창 소진${v.quotaResetAt ? ` — 재개 ${v.quotaResetAt}` : ' — 재개 시각 모름'}`, meta: add }, ctx.now);
      }
    }
    const llmOpen = allCases().filter(c => c.id.startsWith('llm:') && c.state !== 'resolved');
    for (const c of llmOpen.filter(c => !llmSick.has(c.id.slice(4)))) moveCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, 'resolved', { by, why: `LLM 오류 화면 사라짐 — 이어가기 ${llmEpisodeOf(c).resumes.length}회` }, ctx.now);
    const llmEpisodes = llmOpen.filter(c => llmSick.has(c.id.slice(4))).map(llmEpisodeOf);
    llmSteps = planLlm(verdicts, llmEpisodes, p, ctx.now);
    // observable: every quota-exhausted hand's wait decision (debug.log tab-health · `eln logs --category tab-health`)
    const quotaWaiting = new Set<string>();
    for (const v of verdicts.filter(x => x.cls === 'quota-exhausted' && llmSick.has(x.seat))) {
      const q = quotaWait(v, llmEpisodes.find(e => e.seat === v.seat), p, ctx.now);
      if (!q) continue;
      const waiting = ctx.now.getTime() < Date.parse(q.dueAt);
      if (waiting) quotaWaiting.add(v.seat);
      debug.log('tab-health', waiting ? 'quota-wait' : 'quota-due', { seat: v.seat, source: q.source, resetAt: q.resetAt, dueAt: q.dueAt, handoff: q.handoff });
    }
    if (quotaWaiting.size) verdicts = verdicts.map(v => (quotaWaiting.has(v.seat) ? { ...v, quotaWaiting: true } : v));
    // resumes did not hold (switch proposed) → the tab joins the restart ladder (same session · current build)
    const exhausted = new Set(llmEpisodes.filter(e => e.proposed).map(e => e.seat));
    if (exhausted.size) verdicts = verdicts.map(v => (exhausted.has(v.seat) ? { ...v, llmExhausted: true } : v));
    const episodes = cases().filter(c => c.state !== 'resolved').map(episodeOf);
    steps = planTabs(verdicts, episodes, p, ctx.now);
    const sick = verdicts.filter(v => v.reasons.length);
    const deferred = verdicts.filter(v => v.bgDeferred).length;
    const subjects: Subject[] = sick.map(v => ({ id: v.seat, kind: v.reasons[0]!, summary: `${v.seat} ${v.reasons.map(r => reasonKo[r]).join(' · ')}${v.working ? ' (일하는 중 — 손대지 않음)' : v.bgDeadlineExceeded ? ' (bg 지연 기한 초과 — HITL)' : ''}` }));
    const kpi = sustainedUnhealthy(verdicts, episodes, p, ctx.now);
    kpiNow = kpi;
    // KPI streak → ONE incident (+ OP card) after kpi_breach_ticks_incident breaching ticks · recovers → the case closes
    metaSteps = [];
    let kc = caseById(KPI_CASE);
    let kpiMax: number | null = null;
    try { kpiMax = pn('hand_tab_healthy_max'); } catch { kpiMax = env.card.kpi.target; }
    if (kpi !== null && kpiMax !== null && kpi > kpiMax) {
      if (!kc || kc.state === 'resolved') kc = openCase(env.stateRoot, { domain: TAB_CASE_DOMAIN, id: KPI_CASE, subject: 'hand_tab_healthy 위반 연속', owner, slaMin: p.sustainMin, by, why: `KPI ${kpi} > ${kpiMax}`, meta: { breachTicks: 1 } }, ctx.now);
      else if (kc.state !== 'escalated' && !kpiIncidentDue(Number(kc.meta.breachTicks ?? 0), p)) kc = noteCase(env.stateRoot, TAB_CASE_DOMAIN, KPI_CASE, { by, why: `KPI ${kpi} > ${kpiMax}`, meta: { breachTicks: Number(kc.meta.breachTicks ?? 0) + 1 } }, ctx.now) ?? kc;
      if (kc && kc.state !== 'escalated' && kpiIncidentDue(Number(kc.meta.breachTicks ?? 0), p)) metaSteps.push({ action: 'kpi-incident', seat: 'hand_tab_healthy', why: `hand_tab_healthy ${kpi} > ${kpiMax} 가 ${String(kc.meta.breachTicks)}틱 연속` });
    } else if (kpi !== null && kc && kc.state !== 'resolved') {
      moveCase(env.stateRoot, TAB_CASE_DOMAIN, KPI_CASE, 'resolved', { by, why: `KPI ${kpi} — 위반 끝` }, ctx.now);
    }
    // credits-mode hands: no action on the tab — one OP card per changed set (deduped) · none left → the case closes
    creditsSeats = verdicts.filter(v => v.cls === 'credits-mode').map(v => v.seat).sort();
    const cc = caseById(CREDITS_CASE);
    const creditsKey = creditsSeats.join(',');
    if (creditsSeats.length && (!cc || cc.state === 'resolved' || cc.meta.seats !== creditsKey)) metaSteps.push({ action: 'credits-card', seat: 'credits', why: `유료 크레딧 손 ${creditsSeats.length} — 깨우지 않음 · OP 결정` });
    else if (!creditsSeats.length && cc && cc.state !== 'resolved') moveCase(env.stateRoot, TAB_CASE_DOMAIN, CREDITS_CASE, 'resolved', { by, why: '유료 크레딧 손 없음' }, ctx.now);
    const byReason = new Map<string, number>();
    for (const v of sick) for (const r of v.reasons) byReason.set(r, (byReason.get(r) ?? 0) + 1);
    const byClass = new Map<TabClass, string[]>();
    for (const v of verdicts) if (v.cls) byClass.set(v.cls, [...(byClass.get(v.cls) ?? []), v.seat]);
    const facts = [
      `손탭 ${verdicts.length} · 아픈 탭 ${sick.length}${byReason.size ? ` (${[...byReason].map(([r, n]) => `${reasonKo[r as keyof typeof reasonKo]} ${n}`).join(' · ')})` : ''}${deferred ? ` · bg 대기 ${deferred}` : ''} · ${p.sustainMin}분 넘게 ${kpi ?? '?'}`,
      `분류 ${TAB_CLASSES.filter(c => byClass.has(c)).map(c => `${classKo[c]} ${byClass.get(c)!.length}`).join(' · ') || '없음'}${sig ? '' : ' (화면 안 읽음)'}`,
      ...(['llm-error-stopped', 'quota-exhausted', 'credits-mode', 'waiting-hq', 'no-work'] as const).filter(c => byClass.has(c)).map(c => `${classKo[c]}: ${byClass.get(c)!.join(', ')}`),
      `사다리 ${[...steps, ...llmSteps, ...metaSteps].map(s => `${s.action}:${s.seat}`).join(', ') || '없음'} · 열린 사건 ${episodes.filter(e => e.state === 'escalated').length}`,
    ];
    return { kpi, subjects, facts, patterns: sick.flatMap(v => v.reasons.slice(0, 1).map(r => ({ key: `tab:${r}`, lesson: `${reasonKo[r]} 손탭이 반복된다 — 재기동 문보다 상류(build 배포·감시 연결)를 본다.` }))) };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => [...metaSteps, ...llmSteps, ...steps].map(s => ({ action: s.action, target: s.seat, why: s.why }));
  const verdictOf = (seat: string) => verdicts.find(v => v.seat === seat) ?? null;
  const caseOf = (seat: string) => cases().find(c => c.id === caseId(seat)) ?? null;

  const actions: AgentBody['actions'] = {
    'restart-resume': {
      describe: '아픈 손탭을 같은 세션으로 다시 띄운다(seat-state 준비 → 살아 있는 TUI = seat-control migrate · 문 실패/닫힌 탭 = exit+resume · 세션 없음 = 새 세션+HANDOFF) — 반납 의식 없음 · 일하는 손·bg 진행 손 제외',
      async run(seat, ctx): Promise<ActionResult> {
        const v = verdictOf(seat); const c = caseOf(seat);
        if (!v || !c || !v.reasons.length) return { ok: false, line: `${seat}: 방금 판정에 아픈 탭이 아니다` };
        if (v.working || v.bgDeferred) return { ok: false, line: `${seat}: 일하는 중 또는 bg 진행 중 — 재기동하지 않는다` };
        if (deps.ensureSeatState) {
          const prep = await deps.ensureSeatState(seat, ctx.now);
          if (!prep.ok) return { ok: false, line: `${seat}: seat-state 준비 실패 — ${prep.line}` };
        }
        const r = await deps.restart(seat, v, ctx.now);
        if (c.state === 'escalated') {
          // tab_escalated_retry_min: the incident stays open · one more same-session restart is noted on it (no new episode)
          noteCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, { by, why: `사건 뒤 재시도 재기동 — ${r.line}`.slice(0, 300), meta: { lastRestartAt: ctx.now.toISOString(), restartOk: r.ok, ...(r.mode ? { restartMode: r.mode } : {}) } }, ctx.now);
          return { ok: r.ok, line: `${seat}: 사건 뒤 재시도 — ${r.line}`, ref: `case:${TAB_CASE_DOMAIN}/${c.id}` };
        }
        const restarts = episodeOf(c).restarts + 1;
        moveCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, 'acting', { by, why: `재기동 ${restarts}회 — ${r.line}`.slice(0, 300), meta: { restarts, lastRestartAt: ctx.now.toISOString(), restartOk: r.ok, woke: false, ...(r.mode ? { restartMode: r.mode } : {}) } }, ctx.now);
        return { ok: r.ok, line: `${seat}: ${r.line}`, ref: `case:${TAB_CASE_DOMAIN}/${c.id}`, ...(r.ok ? { undo: '없음 — 같은 세션 재기동(상태 그대로 · 다음 틱이 확인)' } : {}) };
      },
    },
    'wake-work-next': {
      describe: '재기동 뒤 살아난 손탭에 «eln work next» 깨움 한 번(OP 깨움 문 · 공유 깨움 원장 · 미읽음/rc readback 기록)',
      async run(seat, ctx): Promise<ActionResult> {
        const c = caseOf(seat); const v = verdictOf(seat);
        if (!c || c.state === 'resolved') return { ok: false, line: `${seat}: 열린 사건이 없다` };
        const r = await deps.wake(seat, ctx.now);
        if (r.ok) {
          noteCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, {
            by,
            why: `work next 깨움 — ${r.line}`.slice(0, 300),
            meta: { woke: true, ...(v?.unreadCount !== undefined ? { unreadAtWake: v.unreadCount } : {}), ...(r.workNextRc !== undefined ? { workNextRc: r.workNextRc } : {}) },
          }, ctx.now);
        }
        return { ok: r.ok, line: `${seat}: ${r.line}` };
      },
    },
    incident: {
      describe: '재기동 ‹tab_restarts_before_incident›회 실패 또는 bg 지연 기한 초과 — 사건 한 건(GUARDIAN/RUN-DOCTOR · 조율 OP)',
      run(seat, ctx): ActionResult {
        const c = caseOf(seat); const v = verdictOf(seat);
        if (!c || !v) return { ok: false, line: `${seat}: 열린 사건이 없다` };
        const ep = episodeOf(c);
        const detail = v.bgDeadlineExceeded
          ? `${seat} 손탭 — bg 작업 실행 중 이주 지연 기한 초과(강제 종료 없음 · HITL 필요 · 사유 ${v.reasons.map(r => reasonKo[r]).join(' · ')}) · 확인: eln fed snapshot · els ls`
          : `${seat} 손탭 — 재기동 ${ep.restarts}회에도 ${v.reasons.map(r => reasonKo[r]).join(' · ')} (세션 ${v.session ?? '모름'} · pane ${v.pane}) · 후속: run-doctor 점검 · 확인: eln fed snapshot · els ls`;
        const r = deps.incident(seat, detail, ctx.now);
        if (r.ok) moveCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, 'escalated', { by, why: r.line.slice(0, 300), ...(r.ref ? { refs: [r.ref] } : {}) }, ctx.now);
        return { ok: r.ok, line: `${seat}: ${r.line}`, ...(r.ref ? { ref: r.ref } : {}) };
      },
    },
    'resume-llm': {
      describe: 'LLM 오류(Could not process)로 멈춘 손탭에 이어가기 한 줄(원격 pane = els do 경로) — 백오프 · 틱당 상한 · 유료 크레딧 손 제외',
      async run(seat, ctx): Promise<ActionResult> {
        const v = verdictOf(seat); const c = caseById(llmCaseId(seat));
        if (!v || !v.reasons.includes('llm-error') || v.cls === 'credits-mode' || v.working) return { ok: false, line: `${seat}: 방금 판정에 LLM 오류 멈춤이 아니다` };
        if (!c || c.state === 'resolved') return { ok: false, line: `${seat}: 열린 LLM 사건이 없다` };
        if (!deps.resume || !sig) return { ok: false, line: `${seat}: 이어가기 문 없음` };
        const r = await deps.resume(seat, sig.resumeText, ctx.now);
        const resumes = [...llmEpisodeOf(c).resumes, ctx.now.toISOString()];
        moveCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, 'acting', { by, why: `이어가기 ${resumes.length}회 — ${r.line}`.slice(0, 300), meta: { resumes } }, ctx.now);
        return { ok: r.ok, line: `${seat}: ${r.line}`, ref: `case:${TAB_CASE_DOMAIN}/${c.id}` };
      },
    },
    'propose-provider-switch': {
      describe: '같은 손이 ‹tab_llm_fail_window_min›분 안 ‹tab_llm_fail_max›회 이어가기에도 LLM 오류 — 공급자 전환 제안 사건 한 건(RUN-DOCTOR · 조율 OP)',
      run(seat, ctx): ActionResult {
        const c = caseById(llmCaseId(seat)); const v = verdictOf(seat);
        if (!c || !v) return { ok: false, line: `${seat}: 열린 LLM 사건이 없다` };
        const ep = llmEpisodeOf(c);
        const detail = `${seat} 손탭 — 이어가기 ${ep.resumes.length}회에도 «Could not process the request» 반복 · 공급자 전환 제안(자리 모델 교체 /model 또는 provider 전환 · 유료 크레딧 전환은 대표 결정) · 확인: els peek · eln fed snapshot`;
        const r = deps.incident(seat, detail, ctx.now, { key: `hand-llm:${seat}`, owner: 'RUN-DOCTOR' });
        if (r.ok) noteCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, { by, why: r.line.slice(0, 300), meta: { proposed: true } }, ctx.now);
        return { ok: r.ok, line: `${seat}: ${r.line}`, ...(r.ref ? { ref: r.ref } : {}) };
      },
    },
    'propose-brain-handoff': {
      describe: '구독 창이 ‹tab_quota_handoff_min›분 넘게 닫힌 손 — 다른 구독 두뇌(mix.yaml 구독 payer · 유료 종량 API 금지)로 이관 제안 사건 한 건(RUN-DOCTOR · 조율 OP) + OP 카드 · 재개 시각 뒤 이어가기는 그대로',
      run(seat, ctx): ActionResult {
        const c = caseById(llmCaseId(seat)); const v = verdictOf(seat);
        if (!c || !v || v.cls !== 'quota-exhausted') return { ok: false, line: `${seat}: 열린 구독 창 소진 사건이 없다` };
        const ep = llmEpisodeOf(c);
        const q = quotaWait(v, ep, tabPolicy(pn), ctx.now);
        let brains: readonly string[] = [];
        try { brains = deps.subscriptionBrains?.() ?? []; } catch { brains = []; }
        const detail = `${seat} 손탭 — 구독 창 소진 · ${q?.resetAt ? `재개 ${q.resetAt}` : '재개 시각 모름'} · 다음 이어가기 ${q?.dueAt ?? '모름'} · 이관 후보(구독 두뇌만 · 유료 종량 API 금지): ${brains.join(', ') || '없음 — 재개 시각까지 대기'} · 확인: els peek · eln usage`;
        const r = deps.incident(seat, detail, ctx.now, { key: `hand-quota:${seat}:${ep.quotaSeenAt ?? ''}`, owner: 'RUN-DOCTOR' });
        const card = deps.card?.(`hand-quota:${seat}:${ep.quotaSeenAt ?? ''}`, 'OP', `[손탭 건강 · RUN-DOCTOR] ${detail}`, ctx.now);
        debug.log('tab-health', 'quota-handoff-proposed', { seat, resetAt: q?.resetAt ?? null, dueAt: q?.dueAt ?? null, brains, incident: r.ok, card: card?.ok ?? false });
        if (r.ok) noteCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, { by, why: `이관 제안 — ${r.line}`.slice(0, 300), meta: { handoffProposed: true } }, ctx.now);
        return { ok: r.ok, line: `${seat}: ${r.line}${card ? ` · OP 카드 ${card.line}` : ''}`, ...(r.ref ? { ref: r.ref } : {}) };
      },
    },
    'kpi-incident': {
      describe: 'hand_tab_healthy 위반이 ‹tab_kpi_breach_ticks_incident›틱 연속 — 사건 한 건(RUN-DOCTOR · 조율 OP) + OP 카드 한 장(중복 0)',
      run(_target, ctx): ActionResult {
        const kc = caseById(KPI_CASE);
        if (!kc || kc.state === 'resolved' || kc.state === 'escalated') return { ok: false, line: 'KPI 위반 사건 대상 없음(닫힘 또는 이미 올림)' };
        const counts = TAB_CLASSES.map(c => [c, verdicts.filter(v => v.cls === c).length] as const).filter(([, n]) => n > 0).map(([c, n]) => `${classKo[c]} ${n}`).join(' · ');
        const detail = `hand_tab_healthy ${kpiNow ?? '?'} (목표 ≤ ${env.card.kpi.target}) 가 ${String(kc.meta.breachTicks)}틱 연속 — 분류 ${counts} · 확인: eln loop body hand-tab-health status · els grep "Could not process"`;
        const r = deps.incident('hand_tab_healthy', detail, ctx.now, { key: `hand-tab-kpi:${kc.detectedAt.slice(0, 16)}`, owner: 'RUN-DOCTOR' });
        const card = deps.card?.(`hand-tab-kpi:${kc.detectedAt}`, 'OP', `[손탭 건강 · RUN-DOCTOR] ${detail}`, ctx.now);
        if (r.ok) moveCase(env.stateRoot, TAB_CASE_DOMAIN, KPI_CASE, 'escalated', { by, why: `${r.line}${card ? ` · OP 카드 ${card.line}` : ''}`.slice(0, 300), ...(r.ref ? { refs: [r.ref] } : {}) }, ctx.now);
        return { ok: r.ok, line: `KPI 사건 ${r.line}${card ? ` · OP 카드 ${card.line}` : ''}`, ...(r.ref ? { ref: r.ref } : {}) };
      },
    },
    'credits-card': {
      describe: '유료 크레딧 상태(Now using usage credits) 손 — 탭에는 손대지 않고 OP 카드 한 장(손 목록이 바뀔 때만)',
      run(_target, ctx): ActionResult {
        const key = creditsSeats.join(',');
        if (!key) return { ok: false, line: '유료 크레딧 손 없음' };
        const body = `[손탭 건강 · RUN-DOCTOR] 유료 크레딧 상태 손 ${creditsSeats.length}: ${creditsSeats.join(', ')} — 깨우지 않았다(행동 0) · 계속 쓸지·공급자 전환·쉼은 대표/OP 결정`;
        const card = deps.card ? deps.card(`hand-tab-credits:${key}`, 'OP', body, ctx.now) : { ok: false, line: '카드 문 없음' };
        if (!card.ok) return { ok: false, line: `OP 카드 실패 — ${card.line}` };
        const cc = caseById(CREDITS_CASE);
        if (!cc || cc.state === 'resolved') {
          openCase(env.stateRoot, { domain: TAB_CASE_DOMAIN, id: CREDITS_CASE, subject: '유료 크레딧 손', owner: 'OP', slaMin: 0, by, why: body.slice(0, 200), meta: { seats: key } }, ctx.now);
          moveCase(env.stateRoot, TAB_CASE_DOMAIN, CREDITS_CASE, 'escalated', { by, why: `OP 카드 ${card.line}`, meta: { seats: key } }, ctx.now);
        } else noteCase(env.stateRoot, TAB_CASE_DOMAIN, CREDITS_CASE, { by, why: `손 목록 바뀜 — OP 카드 ${card.line}`, meta: { seats: key } }, ctx.now);
        return { ok: true, line: `OP 카드 ${card.line} (${creditsSeats.join(', ')})` };
      },
    },
    recover: {
      describe: '정상으로 돌아온 손탭의 사건을 닫는다(기록)',
      run(seat, ctx): ActionResult {
        const c = caseOf(seat);
        if (!c || c.state === 'resolved') return { ok: true, line: `${seat}: 이미 닫힘` };
        moveCase(env.stateRoot, TAB_CASE_DOMAIN, c.id, 'resolved', { by, why: `정상 — 재기동 ${episodeOf(c).restarts}회${meta(c).woke ? ' · work next 깨움' : ''}` }, ctx.now);
        return { ok: true, line: `${seat}: 정상 — 사건 닫음` };
      },
    },
  };
  return { observe, plan, actions };
}

// ── live doors (the existing ones) ───────────────────────────────────────────────────────────────────────────────────
const stripResume = (cmd: readonly string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < cmd.length; i++) {
    const a = cmd[i]!;
    if (a === '--resume' || a === '-r') { i += 1; continue; }
    if (a.startsWith('--resume=')) continue;
    out.push(a);
  }
  return out;
};

const seatOfWorkdir = (workdir: string | undefined): string | null => {
  if (!workdir) return null;
  const m = /\/seats\/([A-Za-z][A-Za-z0-9_-]{0,63})\/?$/u.exec(workdir);
  return m ? m[1]!.toUpperCase() : null;
};

/** Write a structured HANDOFF file when a tab must reopen without a resumable session id (edge d). */
export function writeTabHandoff(stateRoot: string, seat: string, v: TabVerdict, now: Date): string {
  const dir = join(stateRoot, seat);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'HANDOFF.md');
  const body = [
    `# HANDOFF — ${seat} (${now.toISOString()})`,
    '',
    `- 사유: ${v.reasons.map(r => reasonKo[r]).join(' · ') || '손탭 정상화'}`,
    `- 이전 pane 상태: ${v.pane} · 이전 세션: 없음(새 세션 기동)`,
    '- 다음 행동: `eln msg list --to ' + seat + '` 확인 후 `eln work next`로 배정 칸 이어받기.',
    '',
  ].join('\n');
  writeFileSync(file, body, 'utf8');
  return file;
}

/** A hand pane as `els ls` lists it (this host + the registered hosts) — only what the restart door needs. */
export interface ListedHandPane { readonly address: string; readonly host?: string; readonly reach?: string; readonly cwd?: string; readonly state?: string }

/** HAND-IDLE-ROOT (대표 12-03 16:2x «minih, mbp 손들은 일을 잘 하고 있나요?»): the hand pane of `seat` on ANOTHER els host, or null
 *  when the seat's live pane is on this host (reach local) or not listed. Exited panes are skipped (the exit+resume door owns them). */
export function remoteHandPane(panes: readonly Record<string, unknown>[], seat: string): ListedHandPane | null {
  const up = seat.toUpperCase();
  const p = panes.find(x => String(x.seat ?? '').toUpperCase() === up && String(x.state ?? '') !== 'exited');
  if (!p || typeof p.address !== 'string') return null;
  const reach = typeof p.reach === 'string' ? p.reach : undefined;
  if (!reach || reach === 'local') return null;
  return { address: p.address, ...(typeof p.host === 'string' ? { host: p.host } : {}), reach, ...(typeof p.cwd === 'string' ? { cwd: p.cwd } : {}), ...(typeof p.state === 'string' ? { state: p.state } : {}) };
}

export interface RemoteMigratePorts {
  /** `els new …` → the opened pane's address (JSON stdout) or a refusal line. */
  open(args: readonly string[]): Promise<{ ok: boolean; address?: string; line: string }> | { ok: boolean; address?: string; line: string };
  /** `els read <address>` → screen text · null = unreadable. */
  read(address: string): Promise<string | null> | string | null;
  /** `els pane close <address>` — the one-shot helper pane only. */
  close(address: string): Promise<void> | void;
  sleep(ms: number): Promise<void>;
}

/** The one-shot command on the hand's host: that host's own in-place move (same pane · same session · current install). Run in the
 *  seat folder so seat control authorizes the seat itself (sender = target · src/seat/seat-control.ts) — no OP identity crosses hosts. */
export const remoteMigrateArgs = (seat: string, pane: ListedHandPane): string[] => [
  'new', '--host', String(pane.host), '--ws', updateHelperWorkspace, '--cwd', String(pane.cwd), '--title', updateHelperTitle(seat), '--raw', '--',
  'els', 'update-seat', seat, '--in-place',
];

/** HAND-IDLE-ROOT: restart a hand on another els host. The old door read only this host (seat-control manifest ⊕ the local els
 *  socket) — every minih/mbp/gcp3 hand answered «대상 탭을 els 목록에서 찾지 못했다» (12-03: 19 sick tabs · 0 actions · 50 seats
 *  parked after 3 failures). Now: `els new --host <host>` runs `els update-seat <SEAT> --in-place` on that host → its result line
 *  (seat-control JSON) is read back → the helper pane is closed. accepted/waiting = ok (the TUI moves at its turn boundary). */
export async function remoteSeatMigrate(seat: string, pane: ListedHandPane, ports: RemoteMigratePorts, opts: { waitMs?: number; pollMs?: number } = {}): Promise<{ ok: boolean; line: string; mode: 'remote-migrate' }> {
  const mode = 'remote-migrate' as const;
  if (!pane.host || !pane.cwd) return { ok: false, mode, line: `원격 손 pane 에 host/cwd 가 없다(${pane.address})` };
  const opened = await ports.open(remoteMigrateArgs(seat, pane));
  if (!opened.ok || !opened.address) return { ok: false, mode, line: `${pane.host} els new 실패 — ${opened.line}`.slice(0, 200) };
  const waitMs = opts.waitMs ?? 60_000; const pollMs = opts.pollMs ?? 2_000;
  let result: { status?: string; reason?: string } | null = null;
  const deadline = Date.now() + waitMs;
  const timedOut = Symbol('remote read timeout');
  try {
    for (let waited = 0; waited <= waitMs && !result; waited += pollMs) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const text = await Promise.race([
        Promise.resolve(ports.read(opened.address)),
        // Bound a stalled remote screen read by the remaining deadline so other hands can proceed.
        new Promise<typeof timedOut>(resolve => { timer = setTimeout(() => resolve(timedOut), Math.max(0, deadline - Date.now())); }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      if (text === timedOut) break;
      const match = text?.match(/\{"status":"[^"]+"[^\n]*\}/u);
      if (match) {
        try { result = JSON.parse(match[0]); } catch { /* wait for a complete result */ }
      }
      // wait-reason: the update runs on another machine and only its pane tells when it is done
      if (!result) await ports.sleep(pollMs);
    }
  } catch {
    return { ok: false, mode, line: `${pane.host} update-seat ${seat} 응답을 읽지 못했다` };
  } finally {
    try { await ports.close(opened.address); } catch { /* the helper is hidden from the sidebar */ }
  }
  if (!result) return { ok: false, mode, line: `${pane.host} update-seat ${seat} 결과 없음(${Math.round(waitMs / 1000)}초)` };
  const line = `${pane.host} update-seat ${seat} ${result.status ?? '?'}${result.reason ? `(${result.reason})` : ''} — 같은 세션 · 턴 경계 이전`;
  return { ok: result.status === 'success', mode, line };
}

/** seat → host-addressed pane (`host:ws/tab/pane`) for every hand pane `els ls` lists (this host + the registered hosts). */
async function handPaneAddresses(): Promise<Map<string, string> | null> {
  const { execFile } = await import('node:child_process');
  const { installedBin } = await import('../../instance/cli-bin.js');
  const raw = await new Promise<string | null>(res => execFile(installedBin('els'), ['ls'], { encoding: 'utf8', timeout: 60_000, maxBuffer: 32 << 20 }, (err, stdout) => res(err ? null : String(stdout))));
  if (!raw) return null;
  try {
    const panes = (JSON.parse(raw) as { panes?: Array<Record<string, unknown>> }).panes ?? [];
    const out = new Map<string, string>();
    for (const p of panes) {
      const seat = String(p.seat ?? '').toUpperCase();
      if (!seat || String(p.state ?? '') === 'exited') continue;
      const address = typeof p.address === 'string' ? p.address : `${String(p.ws)}/${String(p.tab)}/${String(p.pane)}`;
      if (!out.has(seat)) out.set(seat, address);
    }
    return out;
  } catch { return null; }
}

/** `els ls` (every registered host) → the seat's pane when it lives on another host · null = local / not listed / unreadable. */
async function remoteHandPaneLive(seat: string): Promise<ListedHandPane | null> {
  const { execFile } = await import('node:child_process');
  const { installedBin } = await import('../../instance/cli-bin.js');
  const raw = await new Promise<string | null>(res => execFile(installedBin('els'), ['ls'], { encoding: 'utf8', timeout: 60_000, maxBuffer: 32 << 20 }, (err, stdout) => res(err ? null : String(stdout))));
  if (!raw) return null;
  try { return remoteHandPane((JSON.parse(raw) as { panes?: Array<Record<string, unknown>> }).panes ?? [], seat); } catch { return null; }
}

function liveRemoteMigratePorts(): RemoteMigratePorts {
  const { execFile } = require('node:child_process') as typeof import('node:child_process');
  const { installedBin } = require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js');
  const els = installedBin('els');
  const run = (args: readonly string[], timeout: number) => new Promise<{ code: number; out: string; err: string }>(res =>
    execFile(els, [...args], { encoding: 'utf8', timeout, maxBuffer: 1 << 20 }, (e, stdout, stderr) => res({ code: e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0, out: String(stdout), err: String(stderr) })));
  return {
    async open(args) {
      const r = await run(args, 30_000);
      try { const j = JSON.parse(r.out) as { address?: unknown }; if (r.code === 0 && typeof j.address === 'string') return { ok: true, address: j.address, line: j.address }; } catch { /* refusal text below */ }
      return { ok: false, line: `rc=${r.code} ${(r.err || r.out).trim().slice(0, 140)}` };
    },
    async read(address) { const r = await run(['read', address], 15_000); return r.code === 0 ? r.out : null; },
    async close(address) { await run(['pane', 'close', address], 15_000); },
    sleep: ms => new Promise(res => setTimeout(res, ms)),
  };
}

async function migrateLocalHand(seat: string) {
  const { runSeatControl } = await import('../../cli/seat-control-cli.js');
  const { listPtyManifestRowsStrict } = await import('../../pty-shell/pty-manifest.js');
  const { requestRemotePtyControl } = await import('../../pty-shell/pty-control-ipc.js');
  return runSeatControl(seat, 'migrate', { sender: () => 'OP', rows: listPtyManifestRowsStrict,
    send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options) });
}

/** Ask els to restart in place at the turn boundary, preserving the session. */
export async function restartHandSession(seat: string, address: string): Promise<{ ok: boolean; line: string }> {
  const remote = await remoteHandPaneLive(seat);
  if (remote) {
    if (remote.address !== address) return { ok: false, line: `${seat} changed panes before restart` };
    const result = await remoteSeatMigrate(seat, remote, liveRemoteMigratePorts());
    return { ok: result.ok, line: result.ok ? `${seat} accepted a same-session restart` : `${seat} could not restart in place` };
  }
  const result = await migrateLocalHand(seat);
  return { ok: result.status === 'success', line: result.status === 'success'
    ? `${seat} accepted a same-session restart` : `${seat} could not restart in place` };
}

export function liveTabHealthDeps(env: BodyEnv): TabHealthDeps {
  return {
    async rows(now) {
      try {
        const { collectFedSources } = await import('../../fed-observe/sources-live.js');
        const { buildFedSnapshot } = await import('../../fed-observe/snapshot.js');
        const { sources } = await collectFedSources(now);
        if (!sources.panes) return null;
        const base = buildFedSnapshot(sources).seats;
        let manifest: ReturnType<typeof import('../../pty-shell/pty-manifest.js').listPtyManifestRows> = [];
        try {
          const { listPtyManifestRows } = await import('../../pty-shell/pty-manifest.js');
          manifest = listPtyManifestRows().filter(r => r.alive);
        } catch { /* manifest optional */ }
        return base.map((row): TabRow => {
          if (row.role !== 'hand' || row.pane === 'NO-PANE') return row;
          const seat = row.seat.toUpperCase();
          const seatStateExists = existsSync(join(env.stateRoot, seat));
          const tui = manifest.find(m => m.kind === 'tui' && ((m.seat ?? '').toUpperCase() === seat || seatOfWorkdir(m.workdir) === seat));
          const seatRegistered = tui ? (tui.seat ?? '').trim().toUpperCase() === seat : undefined;
          const bgChildren = tui ? manifest.filter(m => m.kind !== 'tui' && (m.parentPtyId === tui.id || (m.parentPid > 0 && m.parentPid === tui.ownerPid))) : [];
          const bgStartedAt = bgChildren.length ? new Date(Math.min(...bgChildren.map(c => c.startedAt))).toISOString() : null;
          return {
            ...row,
            seatStateExists,
            ...(seatRegistered !== undefined ? { seatRegistered } : {}),
            ...(bgChildren.length ? { activeBgTasks: bgChildren.length, bgStartedAt } : {}),
          };
        });
      } catch { return null; }
    },
    ensureSeatState(seat) {
      try {
        const dir = join(env.stateRoot, seat);
        const existed = existsSync(dir);
        mkdirSync(dir, { recursive: true });
        return { ok: true, created: !existed, line: existed ? 'seat-state 확인됨' : `seat-state/${seat} 생성` };
      } catch (e) {
        return { ok: false, line: e instanceof Error ? e.message.slice(0, 120) : String(e) };
      }
    },
    async restart(seat, v, now) {
      try {
        mkdirSync(join(env.stateRoot, seat), { recursive: true });
        if (v.pane !== 'EXITED') {
          // HAND-IDLE-ROOT: a hand on another els host — that host's own update-seat (the local doors below cannot see it)
          const remote = await remoteHandPaneLive(seat);
          if (remote) return await remoteSeatMigrate(seat, remote, liveRemoteMigratePorts());
          const { listPtyManifestRowsStrict, stampPtyManifestSeat } = await import('../../pty-shell/pty-manifest.js');
          // Stamp blank manifest seat for tabs booted without seat-state/<SEAT> so migrate door can reach them.
          try {
            const unseated = listPtyManifestRowsStrict().filter(r => r.kind === 'tui' && r.alive && !(r.seat ?? '').trim() && seatOfWorkdir(r.workdir) === seat);
            if (unseated.length === 1) stampPtyManifestSeat(unseated[0]!.id, seat);
          } catch { /* fall through to migrate / exit+resume */ }
          // OP's door (DSP's L0) — seat-control authorizes OP · same pane, same session, current install
          const r = await migrateLocalHand(seat);
          if (r.status === 'success') return { ok: true, mode: 'migrate', line: 'seat-control migrate 수락(다음 턴 경계 · 같은 세션)' };
          // migrate door unavailable (e.g. seat-not-running / blank manifest seat) → fall through to exit+resume reopen
        }
        // exited pane or migrate fallback: reopen the same session (or fresh + HANDOFF when no session id) in the same workspace and folder
        const { requestEls } = await import('../../els/client.js');
        const { elsSocketPath } = await import('../../els/protocol.js');
        const listed = await requestEls(elsSocketPath(), { op: 'ls' });
        if (listed.exitCode !== 0) return { ok: false, line: 'els ls 실패 — 탭을 다시 볼 수 없다' };
        const panes = (JSON.parse(listed.message) as { panes?: Array<Record<string, unknown>> }).panes ?? [];
        const pane = panes.find(p => String(p.seat ?? '').toUpperCase() === seat && (v.pane === 'EXITED' ? p.state === 'exited' : p.state !== 'exited'))
          ?? panes.find(p => String(p.seat ?? '').toUpperCase() === seat);
        if (!pane) return { ok: false, line: '대상 탭을 els 목록에서 찾지 못했다' };
        const { sessionIdOfCommand } = await import('../../steward/space/activity.js');
        const session = v.session ?? sessionIdOfCommand(pane.fgCommand) ?? sessionIdOfCommand(pane.command);
        const command = Array.isArray(pane.command) ? pane.command.map(String) : [];
        if (!command.length) return { ok: false, line: '이어 열 명령 없음' };
        const { spawnSync } = await import('node:child_process');
        const { installedBin } = await import('../../instance/cli-bin.js');
        const els = installedBin('els');
        // 출처: #40910 — els pane close / els new subprocess timeout bounds
        const elsNewOpts = { encoding: 'utf8' as const, timeout: 60_000 };
        const closed = spawnSync(els, ['pane', 'close', String(pane.address)], { encoding: 'utf8', timeout: 30_000 }); // one exact pane close · absolute els (cron PATH)
        if (closed.status !== 0) return { ok: false, line: `els pane close rc=${closed.status} ${String(closed.stderr).trim().slice(0, 100)}` };
        if (session) {
          const opened = spawnSync(els, ['new', '--ws', String(pane.workspace ?? 'HND'), '--cwd', String(pane.cwd), '--title', seat, '--', ...stripResume(command), '--resume', session], elsNewOpts);
          return opened.status === 0
            ? { ok: true, mode: 'exit-resume', line: `탭을 세션 ${session.slice(0, 8)} 로 다시 엶` }
            : { ok: false, line: `els new rc=${opened.status} ${String(opened.stderr).trim().slice(0, 100)}` };
        }
        // Edge (d): no resumable session id → write HANDOFF.md and reopen fresh session
        writeTabHandoff(env.stateRoot, seat, v, now);
        const opened = spawnSync(els, ['new', '--ws', String(pane.workspace ?? 'HND'), '--cwd', String(pane.cwd), '--title', seat, '--', ...stripResume(command)], elsNewOpts);
        return opened.status === 0
          ? { ok: true, mode: 'fresh-handoff', line: '세션 ID 없음 — 새 세션 + HANDOFF.md 로 다시 엶' }
          : { ok: false, line: `els new rc=${opened.status} ${String(opened.stderr).trim().slice(0, 100)}` };
      } catch (e) { return { ok: false, line: `재기동 실패 — ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` }; }
    },
    async wake(seat, now) {
      try {
        const { opSeatWake } = await import('../../loops/op-next-action-live.js');
        const r = await opSeatWake(seat, ['손탭 재기동 끝 — eln work next 로 다음 일을 잡는다(칸이 있으면 이어서)'], { kind: 'request', cause: 'hand-tab-health', tag: 'DSP · 손탭 정상화', ref: `hand-tab:${seat}`, now: now.getTime() });
        // another waker inside the shared wake window = the hand was already woken (the one wake is satisfied)
        return { ok: true, line: r.posted ? `work next 깨움 ${r.line}` : `깨움 창 안 — ${r.line}` };
      } catch (e) { return { ok: false, line: `깨움 실패 — ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` }; }
    },
    incident(seat, detail, now, opts) {
      try {
        const live = require('../../kit/incident/live.js') as typeof import('../../kit/incident/live.js');
        const k = require('../../kit/incident/index.js') as typeof import('../../kit/incident/index.js');
        const io = live.liveIncidentIo(env.stateRoot, live.msgStoreMail(env.card.address));
        if (!io) return { ok: false, line: '사건 정책 읽기 실패' };
        // HAND-LLM-ERROR-AUTO-RESUME: the hand-tab fault owner is RUN-DOCTOR (대표 12-02 «손들 정상화 책임») · HITL stays OP
        const owner = opts?.owner ?? (detail.includes('HITL') ? 'OP' : 'RUN-DOCTOR');
        const key = opts?.key ?? `hand-tab:${seat}`;
        const r = k.raise(io, { key, owner, coordinator: 'OP', severity: 'P1', detail, by: `loop:${env.card.id}` }, now);
        return r.outcome === 'refused' ? { ok: false, line: `사건 거절 — ${r.error ?? '?'}` } : { ok: true, line: `사건 ${r.outcome} (${owner} · OP)`, ref: `incident:${key}` };
      } catch (e) { return { ok: false, line: `사건 실패 — ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` }; }
    },
    signatures: () => readScreenSignatures(),
    async screens(seats) {
      try {
        const addr = await handPaneAddresses();
        if (!addr) return null;
        const want = seats.filter(s => addr.has(s));
        const out = new Map<string, string>();
        const { execFile } = await import('node:child_process');
        const { installedBin } = await import('../../instance/cli-bin.js');
        const els = installedBin('els');
        // 출처: graphs/policies/els-dump.yaml pane_timeout_ms 와 같은 꼴 — 한 pane 읽기 상한(원격 창 하나가 틱을 붙잡지 않게)
        const PANE_READ_TIMEOUT_MS = 15_000; // not-policy: transport bound, same role as els dump's per-pane timeout
        const READS_IN_FLIGHT = 6; // not-policy: transport concurrency
        const queue = [...want];
        const worker = async (): Promise<void> => {
          for (let seat = queue.shift(); seat; seat = queue.shift()) {
            const text = await new Promise<string | null>(res => execFile(els, ['read', addr.get(seat)!], { encoding: 'utf8', timeout: PANE_READ_TIMEOUT_MS, maxBuffer: 1 << 20 }, (err, stdout) => res(err ? null : String(stdout))));
            if (text !== null) out.set(seat, text);
          }
        };
        await Promise.all(Array.from({ length: Math.min(READS_IN_FLIGHT, want.length) }, worker));
        return out;
      } catch { return null; }
    },
    async resume(seat, text) {
      try {
        const addr = await handPaneAddresses();
        const target = addr?.get(seat);
        if (!target) return { ok: false, line: 'els ls 에서 손 pane 주소를 찾지 못했다' };
        const { spawnSync } = await import('node:child_process');
        const { installedBin } = await import('../../instance/cli-bin.js');
        // els send: a host-addressed pane goes through the els do path (the owner control door refuses remote targets) ·
        // a local pane takes the verified send. From = OP (DSP/RUN-DOCTOR's L0 door) so the receiver sees who typed.
        const r = spawnSync(installedBin('els'), ['send', target, text], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, ELANOUS_TRACK: 'OP' } });
        return r.status === 0
          ? { ok: true, line: `이어가기 입력 ${target} — ${String(r.stdout).trim().slice(0, 80)}` }
          : { ok: false, line: `els send rc=${r.status} ${String(r.stderr || r.stdout).trim().slice(0, 100)}` };
      } catch (e) { return { ok: false, line: `이어가기 실패 — ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` }; }
    },
    card(key, to, body) {
      try {
        const live = require('../../kit/incident/live.js') as typeof import('../../kit/incident/live.js');
        const id = live.msgStoreMail(env.card.address)(key, to, body);
        return { ok: true, line: id !== null ? `#${id}` : '이미 보냄(중복 0)' };
      } catch (e) { return { ok: false, line: e instanceof Error ? e.message.slice(0, 120) : String(e) }; }
    },
    subscriptionBrains() {
      const mix = require('../../kit/resource-facts/llm-mix.js') as typeof import('../../kit/resource-facts/llm-mix.js');
      return subscriptionBrainsOf(mix.loadMix().policy);
    },
  };
}

/** The subscription payers a mix policy names (payers minus pacing.spill_to — the prepaid spill — and «mixed»), sorted. */
export function subscriptionBrainsOf(policy: { readonly payers: Readonly<Record<string, string>>; readonly pacing: { readonly spillTo: readonly string[] } } | null): string[] {
  if (!policy) return [];
  const prepaid = new Set(policy.pacing.spillTo);
  return [...new Set(Object.values(policy.payers))].filter(x => x !== 'mixed' && !prepaid.has(x)).sort();
}
