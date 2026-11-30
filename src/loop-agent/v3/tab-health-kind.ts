// LOOP-AGENT v3 executor kind `tab-health.observe` — HAND-TAB-NORMALIZE (대표 11-30 05:2x «손탭 정상화 … 누가 책임소재를 쥐고
// 있는지 명확하게 어싸인하고 액션이 없지 않도록»). A whole body as ONE shared kind (no per-agent TS): any graph body whose kind
// is this one keeps its seats' tabs healthy with its own policies — today graphs/triggers/hand-tab-health.yaml, owned by
// loop:hand-steward (its agent.yaml supervises: hand-tab-health · KPI hand_tab_healthy).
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
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { pn } from '../policy-context.js';
import { moveCase, noteCase, openCase, readCases, type Case } from '../../kit/case-ledger/index.js';
import { judgeTabs, planTabs, reasonKo, sustainedUnhealthy, tabPolicy, type TabEpisode, type TabRow, type TabStep, type TabVerdict } from '../../kit/tab-health/index.js';

export const TAB_HEALTH_KIND = 'tab-health.observe';
export const TAB_CASE_DOMAIN = 'hand-tab';

export interface TabHealthDeps {
  /** The seat rows (fed snapshot SeatRow) · null = not readable this tick. */
  rows(now: Date): Promise<readonly TabRow[] | null> | readonly TabRow[] | null;
  /** HAND-TAB-HEAL-STEWARD: optional seat-state folder / manifest registration preparation before restart. */
  ensureSeatState?(seat: string, now: Date): Promise<{ ok: boolean; created?: boolean; line: string }> | { ok: boolean; created?: boolean; line: string };
  /** Restart one tab on its own session (re-reads the live pane first · falls back to exit+resume or fresh+HANDOFF). */
  restart(seat: string, v: TabVerdict, now: Date): Promise<{ ok: boolean; line: string; mode?: 'migrate' | 'exit-resume' | 'fresh-handoff' }> | { ok: boolean; line: string; mode?: 'migrate' | 'exit-resume' | 'fresh-handoff' };
  /** The one «eln work next» wake after a restart. */
  wake(seat: string, now: Date): Promise<{ ok: boolean; line: string; workNextRc?: number }> | { ok: boolean; line: string; workNextRc?: number };
  /** One incident for a tab the restarts did not heal (owner = GUARDIAN / RUN-DOCTOR · coordinator = OP). */
  incident(seat: string, detail: string, now: Date): { ok: boolean; line: string; ref?: string };
}

const caseId = (seat: string) => `tab:${seat}`;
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
  let verdicts: TabVerdict[] = []; let steps: TabStep[] = [];
  const cases = () => readCases(env.stateRoot, TAB_CASE_DOMAIN).filter(c => c.id.startsWith('tab:'));

  const observe = async (ctx: { now: Date }): Promise<Observation> => {
    const p = tabPolicy(pn);
    const rows = await deps.rows(ctx.now);
    if (!rows) { verdicts = []; steps = []; return { kpi: null, subjects: [], facts: ['손탭 줄(fed snapshot) 읽기 실패 → 모름'] }; }
    verdicts = judgeTabs(rows, p, ctx.now);
    for (const v of verdicts.filter(x => x.reasons.length && !x.working)) {
      openCase(env.stateRoot, { domain: TAB_CASE_DOMAIN, id: caseId(v.seat), subject: `${v.seat} 손탭`, owner, slaMin: p.sustainMin, by,
        why: v.bgDeadlineExceeded ? `bg 이주 지연 기한 초과(${v.reasons.map(r => reasonKo[r]).join(' · ')})` : v.reasons.map(r => reasonKo[r]).join(' · '),
        meta: { reasons: v.reasons, restarts: 0, restartOk: false, woke: false, lastRestartAt: null } }, ctx.now);
    }
    const episodes = cases().filter(c => c.state !== 'resolved').map(episodeOf);
    steps = planTabs(verdicts, episodes, p, ctx.now);
    const sick = verdicts.filter(v => v.reasons.length);
    const deferred = verdicts.filter(v => v.bgDeferred).length;
    const subjects: Subject[] = sick.map(v => ({ id: v.seat, kind: v.reasons[0]!, summary: `${v.seat} ${v.reasons.map(r => reasonKo[r]).join(' · ')}${v.working ? ' (일하는 중 — 손대지 않음)' : v.bgDeadlineExceeded ? ' (bg 지연 기한 초과 — HITL)' : ''}` }));
    const kpi = sustainedUnhealthy(verdicts, episodes, p, ctx.now);
    const byReason = new Map<string, number>();
    for (const v of sick) for (const r of v.reasons) byReason.set(r, (byReason.get(r) ?? 0) + 1);
    const facts = [
      `손탭 ${verdicts.length} · 아픈 탭 ${sick.length}${byReason.size ? ` (${[...byReason].map(([r, n]) => `${reasonKo[r as keyof typeof reasonKo]} ${n}`).join(' · ')})` : ''}${deferred ? ` · bg 대기 ${deferred}` : ''} · ${p.sustainMin}분 넘게 ${kpi ?? '?'}`,
      `사다리 ${steps.map(s => `${s.action}:${s.seat}`).join(', ') || '없음'} · 열린 사건 ${episodes.filter(e => e.state === 'escalated').length}`,
    ];
    return { kpi, subjects, facts, patterns: sick.flatMap(v => v.reasons.slice(0, 1).map(r => ({ key: `tab:${r}`, lesson: `${reasonKo[r]} 손탭이 반복된다 — 재기동 문보다 상류(build 배포·감시 연결)를 본다.` }))) };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => steps.map(s => ({ action: s.action, target: s.seat, why: s.why }));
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
          const { runSeatControl } = await import('../../cli/seat-control-cli.js');
          const { listPtyManifestRowsStrict, stampPtyManifestSeat } = await import('../../pty-shell/pty-manifest.js');
          const { requestRemotePtyControl } = await import('../../pty-shell/pty-control-ipc.js');
          // Stamp blank manifest seat for tabs booted without seat-state/<SEAT> so migrate door can reach them.
          try {
            const unseated = listPtyManifestRowsStrict().filter(r => r.kind === 'tui' && r.alive && !(r.seat ?? '').trim() && seatOfWorkdir(r.workdir) === seat);
            if (unseated.length === 1) stampPtyManifestSeat(unseated[0]!.id, seat);
          } catch { /* fall through to migrate / exit+resume */ }
          // OP's door (the hand steward's L0) — seat-control authorizes OP · same pane, same session, current install
          const r = await runSeatControl(seat, 'migrate', { sender: () => 'OP', rows: listPtyManifestRowsStrict, send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options) });
          if (r.status === 'success') return { ok: true, mode: 'migrate', line: 'seat-control migrate 수락(다음 턴 경계 · 같은 세션)' };
          // migrate door unavailable (e.g. seat-not-running / blank manifest seat) → fall through to exit+resume reopen
        }
        // exited pane or migrate fallback: reopen the same session (or fresh + HANDOFF when no session id) in the same workspace and folder
        const { requestEls } = await import('../../els/client.js');
        const { elsSocketPath } = await import('../../els/server.js');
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
    incident(seat, detail, now) {
      try {
        const live = require('../../kit/incident/live.js') as typeof import('../../kit/incident/live.js');
        const k = require('../../kit/incident/index.js') as typeof import('../../kit/incident/index.js');
        const io = live.liveIncidentIo(env.stateRoot, live.msgStoreMail(env.card.address));
        if (!io) return { ok: false, line: '사건 정책 읽기 실패' };
        const owner = detail.includes('HITL') ? 'OP' : 'GUARDIAN';
        const r = k.raise(io, { key: `hand-tab:${seat}`, owner, coordinator: 'OP', severity: 'P1', detail, by: `loop:${env.card.id}` }, now);
        return r.outcome === 'refused' ? { ok: false, line: `사건 거절 — ${r.error ?? '?'}` } : { ok: true, line: `사건 ${r.outcome} (${owner} · OP)`, ref: `incident:hand-tab:${seat}` };
      } catch (e) { return { ok: false, line: `사건 실패 — ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` }; }
    },
  };
}
