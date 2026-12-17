/**
 * `elanous release graph …` — operator surface of the release graph executor (src/release-loop/release-graph-exec.ts).
 *
 *   plan <v>                 step DAG · needs · would-run commands · critical path vs serial (manual) minutes
 *   run <v> [--resume X]     create the run (first time: --rehearsal-at/--cut-at/--publish-at) and tick once (--watch: until done)
 *   mark <v> <step|L-n>      a human/REL did it — the DAG continues from there (--by · --ref required)
 *   nogo <v>                 explicit NO-GO (CEO/REL/OP/security) — the only non-mechanical hard stop
 *   status <v>               «graph would-run vs REL actual» per step
 *   board [<v>]              interactive Release Board (TUI) · --replay <scenario> = test universe
 *   tick                     one tick over every run (the trigger-registry graph graphs/release-rocket/release-rocket.yaml calls this)
 *
 * Live admission requires mode=live and a matching version. A published run can finish under its recorded successor.
 */
import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { releaseGraphConfigPath } from '../release-loop/release-graph-knob.js';
import { defaultConditionProbes } from '../loops/trigger-conditions.js';
import { readSchedule } from '../release-loop/feature-store.js';
import { dispatchScheduledGraph } from '../release-loop/scheduled-graph-dispatch.js';
import { announceBoardFlip, flipBoardAfterPublish } from '../release-loop/current-board.js';
import { nextReleaseAfter } from '../release-loop/release-next.js';
import { rolloverAtCutBoard } from '../release-loop/cut-rollover.js';
import { deriveCadenceClock, deriveClockFromPublishAt, loadReleaseCadencePolicy } from '../kit/release-cadence/index.js';
import {
  desktopReleaseWarning, compareTable, configuredMode, createRun, criticalPath, cutWorktree, defaultDetect, defaultHandCut, defaultStart, hasWouldRunSteps, listRuns, loadRun, createRehearsal, markDone, enterQuickSurgery, noGoWith, partitionReleaseRuns, readLedger, skipStep, pidAlive, rehearsalKey, rehearsalReceiptPath,
  releaseHome, releaseRunnableSince, resumeFrom, runDir, stepsFor, tickRelease, type ExecDeps, type PlanOptions, type PlanPaths, type ReleaseClock, type RunState,
} from '../release-loop/release-graph-exec.js';
import { releaseSignalOf, stageSignals } from '../kit/stage-slots/index.js';
import { liveReleaseSlots, readStageSignals, recordStageSignal, stageSignalsPath } from '../kit/stage-slots/live.js';
import { readStage } from '../kit/stage-ledger/index.js';

function readConfig(): Record<string, unknown> | null {
  const path = releaseGraphConfigPath();
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : null; } catch { return null; }
}

/** RELEASE-GRAPH-TAIL-STEPS-FIX: the tail hosts come from config (`release.graph.{pregateHost,pagesHost,railHosts}`), never flags. */
const GRAPH_STRING_KEYS = ['cli', 'cwd', 'pregateHost', 'pagesHost', 'railHosts'] as const;
export type ReleaseGraphConfig = Partial<Record<(typeof GRAPH_STRING_KEYS)[number], string>>;

/** Pure reader of `release.graph` (blank or non-string values are ignored = the step default). */
export function readGraphConfig(config: Record<string, unknown> | null): ReleaseGraphConfig {
  const g = (config as { release?: { graph?: Record<string, unknown> } } | null)?.release?.graph;
  const out: ReleaseGraphConfig = {};
  for (const key of GRAPH_STRING_KEYS) {
    const value = g?.[key];
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

function graphConfig(): ReleaseGraphConfig { return readGraphConfig(readConfig()); }

function seatState(): string { return process.env.ELANOUS_SEAT_STATE ?? join(homedir(), 'elanous-hq', 'seat-state'); }

/** Partition active run entries into live (checked against `state.version`, so `<v>-rehearsal` inherits its release version's live mode) vs shadow. */
export function splitLiveReleaseRuns(
  entries: ReadonlyArray<{ version: string; state: RunState }>,
  modeOf: (version: string, state: RunState) => 'live' | 'shadow',
): { liveEntries: Array<{ version: string; state: RunState }>; shadowVersions: string[] } {
  const liveEntries: Array<{ version: string; state: RunState }> = [];
  const shadowVersions: string[] = [];
  for (const entry of entries) {
    if (modeOf(entry.state.version, entry.state) === 'live') liveEntries.push(entry);
    else shadowVersions.push(entry.version);
  }
  return { liveEntries, shadowVersions };
}

/** STAGE-SLOTS-BY-PRESSURE (`release` stage): emit one `release` signal row per real tick pass (fail-open). */
export function recordReleaseStageSignal(
  stateRoot: string,
  runs: ReadonlyArray<{ version: string; state: RunState }>,
  waiting: number,
  capOverride: number | null,
  nowMs: number,
  waitMinutes?: readonly number[],
): boolean {
  try {
    const sigPath = stageSignalsPath(stateRoot);
    const sinceMs = stageSignals(readStageSignals(sigPath), 'release').at(-1)?.at ?? nowMs - 5 * 60_000;
    let done = 0;
    let rehearsalRed = 0;
    let rollback = 0;
    for (const { version, state } of runs) {
      const ledgerRows = readLedger(stateRoot, version);
      const hasHardStop = ledgerRows.some((e) => e.kind === 'hard-stop');
      for (const ev of ledgerRows) {
        const atMs = Date.parse(ev.at);
        if (!Number.isFinite(atMs) || atMs <= sinceMs || atMs > nowMs) continue;
        if (ev.kind === 'finished' && ev.hardStop === null && state.kind !== 'rehearsal') done++;
        else if (ev.kind === 'rehearsal-receipt') {
          if (ev.ok === true) done++;
          else if (ev.ok === false && !hasHardStop) rehearsalRed++;
        } else if (ev.kind === 'hard-stop') {
          if (state.kind === 'rehearsal') rehearsalRed++;
          else rollback++;
        }
      }
    }
    try {
      for (const r of readStage(stateRoot, 'rail')) {
        const atMs = Date.parse(r.at);
        if (r.phase === 'result' && (r.path === 'rollback' || r.meta?.kind === 'rollback') && r.outcome !== 'refused' && Number.isFinite(atMs) && atMs > sinceMs && atMs <= nowMs) rollback++;
      }
    } catch { /* no rail ledger */ }
    const refused: Record<string, number> = {};
    if (rehearsalRed > 0) refused['rehearsal-red'] = rehearsalRed;
    if (rollback > 0) refused.rollback = rollback;
    const cap = capOverride ?? 1;
    return recordStageSignal(releaseSignalOf({ waiting, cap, done, refused, waitMinutes }, new Date(nowMs)), { path: sigPath });
  } catch { return false; }
}

export interface ReleaseGraphCliDeps {
  exec?: (stateRoot: string) => Partial<ExecDeps>; stateRoot?: string;
  graphConfig?: () => { mode?: unknown; version?: unknown } | undefined;
  schedule?: (version: string) => ReturnType<typeof readSchedule>;
  heartbeat?: (event: { name: string; saw: number; everyMin: number; last?: string; err?: string }) => void;
}

/** One scheduler step. All side effects are supplied by the caller for isolated tests. */
export async function scheduleGraphTick(input: {
  stateRoot: string; version?: string; d: ExecDeps;
  schedule: (version: string) => ReturnType<typeof readSchedule>;
}): Promise<string> {
  const { stateRoot, version, d } = input;
  if (!version || d.mode(version) !== 'live') return 'none';
  const hasRun = !!loadRun(stateRoot, version);
  // An existing run does not depend on the schedule store remaining available.
  let schedule: ReturnType<typeof readSchedule> = null;
  if (!hasRun) {
    try { schedule = input.schedule(version); }
    catch (error) {
      d.post('OP', 'alert', `🔴 release graph ${version}: no run; cannot read schedule: ${error instanceof Error ? error.message : String(error)}`);
      return 'red';
    }
  }
  const outcome = await dispatchScheduledGraph({
    mode: 'live', version, now: d.now(), hasRun,
    schedule, claimPath: join(stateRoot, 'release-graph', 'schedule-claims.sqlite'),
    red: async (v, reason) => { d.post('OP', 'alert', `🔴 release graph ${v}: ${reason}`); },
    // RELEASE-CUT-TRIGGER-OWNER: this tick is the release manager's countdown executor (graphs/release-rocket · supervised by
    // loop:release-rocket) — a run it opens at the cut time is the release manager's, recorded as such.
    create: async (v, clock) => { createRun(stateRoot, { version: v, quick: true, clock, profile: 'quick-surgery', by: 'release-rocket' }, d.now()); },
  });
  if (outcome === 'already-claimed' && !loadRun(stateRoot, version)) {
    d.post('OP', 'alert', `🔴 release graph ${version}: creation claim exists without a run; reconcile before retry`);
    return 'red';
  }
  return outcome;
}

export function defaultExecDeps(stateRoot: string, over: Partial<ExecDeps> = {}): ExecDeps {
  const cfg = graphConfig();
  const repo = cfg.cwd ?? join(homedir(), 'elanous-hq', 'repo.git');
  const planOptions: PlanOptions & PlanPaths = { seatState: seatState(), repo, instanceRoot: effectiveInstanceRoot(), ...(cfg.cli ? { cli: cfg.cli } : {}),
    ...(cfg.pregateHost ? { pregateHost: cfg.pregateHost } : {}), ...(cfg.pagesHost ? { pagesHost: cfg.pagesHost } : {}), ...(cfg.railHosts ? { railHosts: cfg.railHosts } : {}) };
  return {
    now: () => new Date(),
    stateRoot,
    mode: (v, state) => configuredMode(v, readConfig(), state),
    graphConfigPath: releaseGraphConfigPath(),
    probes: defaultConditionProbes(),
    detect: defaultDetect({ seatState: seatState(), repo }),
    start: defaultStart(repo),
    alive: pidAlive,
    // RELEASE-STEP-HEAL: the network probe a network-class retry waits on — the same remote the cut/publish steps talk to.
    networkUp: () => spawnSync('git', ['-C', repo, 'ls-remote', '--exit-code', '-q', 'origin', 'HEAD'], { timeout: 20_000, stdio: 'ignore' }).status === 0,
    post: (to, kind, body) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore();
      try { return `msg#${store.post({ from: 'release-graph', to, kind, body } as Parameters<typeof store.post>[0]).id}`; } finally { store.close(); }
    },
    planOptions,
    // CURRENT-RELEASE-ONE-SOURCE: the one current-board record (release ledger root) + one bus/fact announcement per flip.
    // RELEASE-CUT-TRIGGER-OWNER ④a: the next board is the next SCHEDULED version (0.3.40 → 0.4.1), not +1 (the 11-30 cut
    // copied 3 cells to a 0.3.41 board nobody reads); +1 only when no later row is scheduled. RELEASE-LINE-SINGLE-SOURCE: the
    // same `nextReleaseAfter` the dev bump uses (policy transition → schedule → +1) — one answer for flip · rollover · bump.
    rolloverAtCut: (version) => [...rolloverAtCutBoard({ from: version, to: nextReleaseAfter(version).version, by: 'release-graph' }).moved],
    // RELEASE-CUT-TRIGGER-OWNER ③: a hand cut already in place (cut.sha ⊕ its worktree) is adopted, never cut twice. The
    // worktree is the one the cut step would create — from the plan paths actually in use (an override's repo wins).
    handCut: (v, st) => defaultHandCut({ worktree: (x) => cutWorktree(x, over.planOptions ?? planOptions) })(v, st),
    flipBoard: (published, input) => {
      const r = flipBoardAfterPublish({ published, to: nextReleaseAfter(published).version, by: input.by, cause: input.cause, now: input.now });
      const announced = r.kind === 'flipped' ? announceBoardFlip(r.record, { stateRoot }) : undefined;
      return { kind: r.kind, current: r.record.current, previous: r.record.previous, ...(r.kind === 'refused' ? { reason: r.reason } : {}), ...(announced ? { announced } : {}) };
    },
    // RELEASE-ROSTER-NEXT-AUTO: the next board's cell ids — a pre-written rank id that moved off it is reported at the flip.
    boardCells: (version) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
      return listChecklist(version).items.map((item) => item.id);
    },
    // RELEASE-PRESIGNED-AUTO: the same kit gate critpath uses, fed from this run's own cut (cut.json) and the critpath
    // dry-run ledger the `prepare` step wrote (binding ⊕ dryRunPass). No prepare yet → no binding → not a GO.
    preAuthGo: async (version, profile, opts) => {
      const home = releaseHome(version);
      const read = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; } };
      const cut = read<{ sha?: string }>(join(home, 'cut.json'))?.sha?.trim().toLowerCase();
      const crit = read<{ binding?: { version: string; cutSha: string; notesSha256: string }; dryRunPass?: { cutSha: string; notesSha256: string; at: string } }>(join(home, 'critpath.json'));
      const run = loadRun(stateRoot, version);
      if (!crit?.binding || !run) return { ok: false, reason: 'no critpath dry-run binding yet' };
      // Terra r1: bind to what publish ships — the prepared folder's own source commit (release.json) — and to this run's
      // version and notes bytes; the cut file is the run's cut. Any mismatch fails the cut-head condition (closed).
      const prepared = read<{ version?: string; sourceCommit?: string }>(join(run.prepDir, 'release.json'));
      if (crit.binding.version !== version || prepared?.version !== version) return { ok: false, reason: `critpath binding/prepare is for ${crit.binding.version}/${prepared?.version ?? 'none'}, not ${version}` };
      const { createHash } = await import('node:crypto');
      let notesSha = '';
      try { notesSha = createHash('sha256').update(readFileSync(run.notesFile)).digest('hex'); } catch { notesSha = ''; }
      if (notesSha !== crit.binding.notesSha256) return { ok: false, reason: `notes changed since the dry run (${notesSha.slice(0, 12) || 'unreadable'} ≠ ${crit.binding.notesSha256.slice(0, 12)})` };
      const { defaultPreAuthDeps } = await import('./release-critpath-cli.js');
      const { preAuthUseLine } = await import('../kit/release-preauth/index.js');
      const preparedCommit = prepared?.sourceCommit?.trim().toLowerCase() ?? '';
      if (preparedCommit !== crit.binding.cutSha) return { ok: false, reason: `prepared ${preparedCommit.slice(0, 12) || 'none'} ≠ dry-run cut ${crit.binding.cutSha.slice(0, 12)}` };
      const r = await (await defaultPreAuthDeps()).gate({ binding: crit.binding, preparedCommit, branchHead: cut ?? new Error('cut.json missing'),
        notesFile: run.notesFile, ...(crit.dryRunPass ? { dryRunPass: crit.dryRunPass } : {}), modes: profile === 'normal' ? ['auto'] : ['auto', 'surgery'] },
        { record: opts.record, by: `release-graph:${version}:go` });
      return r.ok ? { ok: true, id: r.use.preAuthId, mode: r.use.mode, line: preAuthUseLine(r.use) } : { ok: false, reason: r.reasons.join('; ') };
    },
    ...over,
  };
}

/**
 * The rehearsal = an instance run of the release graph's rehearsal subgraph. Every attempt is its own instance:
 * the previous attempt moves to `<v>-rehearsal#<n>` (history kept, the release run `<v>` never touched) and the
 * next tick starts a new one at `<v>-rehearsal`.
 */
export function archiveRehearsal(stateRoot: string, version: string): string | null {
  const dir = runDir(stateRoot, rehearsalKey(version));
  if (!existsSync(dir)) return null;
  let n = 1;
  while (existsSync(`${dir}#${n}`)) n++;
  renameSync(dir, `${dir}#${n}`);
  return `${dir}#${n}`;
}

/** `--at` replays the countdown on a virtual clock — shadow only, so a replay can never execute a release step. */
function virtualClock(d: ExecDeps, version: string, at?: string): ExecDeps {
  if (!at) return d;
  if (Number.isNaN(Date.parse(at))) throw new Error(`--at must be an ISO time: ${at}`);
  if (d.mode(version.replace(/-rehearsal$/, ''), loadRun(d.stateRoot, version) ?? undefined) === 'live') throw new Error('--at is shadow-only; this version is configured live');
  const fixed = new Date(at);
  return { ...d, mode: () => 'shadow', now: () => fixed, probes: { ...d.probes, now: () => fixed } };
}

function out(value: unknown, json?: boolean, human?: () => void): void {
  if (json) process.stdout.write(`${JSON.stringify(value)}\n`);
  else if (human) human();
  else console.log(JSON.stringify(value, null, 2));
}

function fail(e: unknown, json?: boolean): void {
  const message = e instanceof Error ? e.message : String(e);
  if (json) process.stdout.write(`${JSON.stringify({ outcome: 'error', ok: false, error: message })}\n`); else console.error(`⛔ release graph: ${message}`);
  process.exitCode = 1;
}

function printTable(version: string, stateRoot: string, opts?: PlanOptions): void {
  const state = loadRun(stateRoot, version);
  if (!state) { console.log(`no run for ${version}`); return; }
  const kst = (iso: string | null) => iso ? new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(5, 16).replace('T', ' ') : '—';
  const warning = desktopReleaseWarning(state);
  if (warning) console.log(warning);
  console.log(`release graph ${version} · ${state.quick ? 'quick' : 'full'} · ${state.profile ?? 'quick-surgery'} · run by ${state.createdBy ?? 'hand'} · ${state.hardStop ? `HARD STOP: ${state.hardStop.reason}` : state.done ? 'finished' : 'open'}`);
  console.log('phase | step | status | graph would-run/start (KST) | REL actual (KST) | Δmin | by | warnings');
  for (const r of compareTable(state, opts)) console.log(`${r.phase} | ${r.step} | ${r.status} | ${kst(r.graphAt)} | ${kst(r.relActual)} | ${r.deltaMin ?? '—'} | ${r.by ?? '—'} | ${r.warnings}`);
}

export function registerReleaseGraphCommands(release: Command, deps: ReleaseGraphCliDeps = {}): void {
  const graph = release.command('graph').description('발사 카운트다운 그래프 — 손 퀵패스 순서를 그대로 걷는 DAG · 기본 그림자 · 실행은 config release.graph.mode=live + version 일치 때만');
  const root = () => deps.stateRoot ?? effectiveInstanceRoot();
  const exec = (stateRoot: string) => defaultExecDeps(stateRoot, deps.exec?.(stateRoot) ?? {});

  graph.command('plan <version>').description('단계·needs·실행 명령·크리티컬 패스(기대 분) — 읽기 전용')
    .option('--rehearsal-at <iso>').option('--cut-at <iso>').option('--publish-at <iso>').option('--demo-at <iso>')
    .option('--from-cadence', '주기 YAML(graphs/policies/release-cadence.yaml) 에서 시각 유도')
    .option('--cadence <yaml>', '발행 주기 YAML 경로')
    .option('--full', 'L-0…L-9 전체(기본 = 퀵패스)').option('--json')
    .action((version: string, o: { rehearsalAt?: string; cutAt?: string; publishAt?: string; demoAt?: string; fromCadence?: boolean; cadence?: string; full?: boolean; json?: boolean }) => {
      try {
        const existing = loadRun(root(), version);
        const cadence = o.fromCadence || o.cadence ? loadReleaseCadencePolicy(o.cadence) : undefined;
        let clock: ReleaseClock;
        if (existing?.clock) {
          clock = existing.clock;
        } else if (cadence) {
          const derived = o.publishAt
            ? deriveClockFromPublishAt(cadence, o.publishAt, { rehearsalAt: o.rehearsalAt, cutAt: o.cutAt, demoAt: o.demoAt })
            : deriveCadenceClock(cadence, exec(root()).now());
          clock = {
            rehearsalAt: o.rehearsalAt ?? derived.rehearsalAt,
            hardRehearsalAt: derived.hardRehearsalAt,
            cutAt: o.cutAt ?? derived.cutAt,
            publishAt: o.publishAt ?? derived.publishAt,
            ...(o.demoAt ? { demoAt: o.demoAt } : {}),
          };
        } else {
          clock = { rehearsalAt: o.rehearsalAt ?? '', cutAt: o.cutAt ?? '', publishAt: o.publishAt ?? '', ...(o.demoAt ? { demoAt: o.demoAt } : {}) };
        }
        const files = existing ?? { notesFile: join(releaseHome(version), `notes-${version}-final.md`), prepDir: join(releaseHome(version), 'critpath-prepared') };
        const planOpts = { ...exec(root()).planOptions, ...(cadence ? { cadence } : {}) };
        const steps = stepsFor(existing ?? { ...files, version, clock, quick: !o.full }, planOpts);
        const cp = criticalPath(steps);
        const value = { version, quick: !o.full, ...(cadence ? { clock } : {}), steps: steps.map(s => ({ id: s.id, phase: s.phase, needs: s.needs, host: s.host, hard: s.hard, always: !!s.always, expectMin: s.expectMin, clock: s.clock ?? null, cmd: s.cmd, checks: s.checks.map(c => c.id) })), criticalPath: cp };
        out(value, o.json, () => {
          for (const s of value.steps) console.log(`${s.phase} ${s.id}${s.hard ? ' [hard]' : ''} ← ${s.needs.join(',') || '—'} @${s.host}${s.clock ? ` clock ${s.clock.anchor}${s.clock.offsetMin >= 0 ? '+' : ''}${s.clock.offsetMin}m` : ''}\n    ${s.cmd ?? '(gate · checks only)'}${s.checks.length ? `\n    advisory: ${s.checks.join(', ')}` : ''}`);
          console.log(`critical path: ${cp.path.join(' → ')} = ${cp.minutes} min of work (serial sum ${cp.serialMinutes} min)`);
        });
      } catch (e) { fail(e, o.json); }
    });

  graph.command('run <version>').description('런 만들기(처음엔 시각 필수 또는 --from-cadence) ⊕ 한 틱 · --resume 단계/L-n 부터 · --watch 끝날 때까지')
    .option('--rehearsal-at <iso>').option('--cut-at <iso>').option('--publish-at <iso>').option('--demo-at <iso>')
    .option('--from-cadence', '주기 YAML(graphs/policies/release-cadence.yaml) 에서 시각 유도')
    .option('--cadence <yaml>', '발행 주기 YAML 경로')
    .option('--notes-file <md>', '공개 노트(기본 ~/.elanous/release/<v>/notes-<v>-final.md · 없으면 release/<v>-draft.md → release/next.md)')
    .option('--prep-dir <dir>', 'prepare 산출 폴더(기본 <instance>/release/<v>/critpath-prepared)')
    .option('--quick', '퀵패스(기본)').option('--quick-surgery', '공식 퀵 서저리 발행(기본 프로필) — 비크리티컬 거부는 경고 · 병렬 · mark/skip 사유')
    .option('--normal', '가드 런 — 비크리티컬 거부도 멈춤 · 발행 60분 전 멈춰 있으면 스스로 quick-surgery 로 전환').option('--full', 'L-0…L-9 전체')
    .option('--resume <step>', '이 단계(또는 L-n)와 후손만 다시 — 기록된 상태 보존 · 실패·죽은 pid 단계만 재실행 · 완료 표시는 실제 완료만 · 정지 해제')
    .option('--resume-mark-rest', '⚠ 위험(옛 의미): --resume 과 함께 — 나머지 미완료 단계를 «완료(resume)» 로 표시 (11-28 함정 · 손 완료 영수가 있을 때만)')
    .option('--by <seat>', '--resume 기록자', 'OP')
    .option('--watch', '끝·정지까지 30초마다 틱')
    .option('--at <iso>', '가상 시각(그림자 전용 · 시험 우주 예행) — live 에서는 거부')
    .option('--json')
    .action(async (version: string, o: { rehearsalAt?: string; cutAt?: string; publishAt?: string; demoAt?: string; fromCadence?: boolean; cadence?: string; notesFile?: string; prepDir?: string; full?: boolean; resume?: string; by: string; watch?: boolean; at?: string; json?: boolean; quickSurgery?: boolean; normal?: boolean; resumeMarkRest?: boolean }) => {
      try {
        const stateRoot = root();
        if (o.quickSurgery && o.normal) throw new Error('--quick-surgery and --normal are exclusive');
        const cadence = o.fromCadence || o.cadence ? loadReleaseCadencePolicy(o.cadence) : undefined;
        const baseDeps = virtualClock(exec(stateRoot), version, o.at);
        const d: ExecDeps = cadence ? { ...baseDeps, planOptions: { ...baseDeps.planOptions, cadence } } : baseDeps;
        if (!loadRun(stateRoot, version)) {
          let clock: ReleaseClock;
          if (cadence) {
            const derived = o.publishAt
              ? deriveClockFromPublishAt(cadence, o.publishAt, { rehearsalAt: o.rehearsalAt, cutAt: o.cutAt, demoAt: o.demoAt })
              : deriveCadenceClock(cadence, d.now());
            clock = {
              rehearsalAt: o.rehearsalAt ?? derived.rehearsalAt,
              hardRehearsalAt: derived.hardRehearsalAt,
              cutAt: o.cutAt ?? derived.cutAt,
              publishAt: o.publishAt ?? derived.publishAt,
              ...(o.demoAt ? { demoAt: o.demoAt } : {}),
            };
          } else {
            if (!o.cutAt || !o.publishAt) throw new Error('first run needs --cut-at and --publish-at (and --rehearsal-at)');
            clock = { rehearsalAt: o.rehearsalAt ?? o.cutAt, cutAt: o.cutAt, publishAt: o.publishAt, ...(o.demoAt ? { demoAt: o.demoAt } : {}) };
          }
          createRun(stateRoot, { version, quick: !o.full, clock,
            ...(o.notesFile ? { notesFile: o.notesFile } : {}), ...(o.prepDir ? { prepDir: o.prepDir } : {}), profile: o.normal ? 'normal' : 'quick-surgery', by: o.by }, d.now());
          // The rehearsal is the dry-run subset of the same DAG; the tick fires it at --rehearsal-at (or cadence rehearsalAt).
          if (o.rehearsalAt || cadence) createRehearsal(stateRoot, { version, clock: loadRun(stateRoot, version)!.clock }, d.now());
        }
        else if (o.quickSurgery) enterQuickSurgery(stateRoot, version, o.by, d.now(), d.planOptions);
        if (o.resumeMarkRest && !o.resume) throw new Error('--resume-mark-rest needs --resume <step>');
        if (o.resume) resumeFrom(stateRoot, version, o.resume, o.by, d.now(), d.planOptions, { markRest: !!o.resumeMarkRest });
        let summary = await tickRelease(version, d);
        while (o.watch && !summary.done && !summary.hardStop) {
          await new Promise(r => setTimeout(r, 30_000)); // Source: tick grain for a foreground watch; steps run detached.
          summary = await tickRelease(version, d);
        }
        const warning = desktopReleaseWarning(loadRun(stateRoot, version)!);
        out({ warning, ok: !summary.hardStop && !warning, ...summary }, o.json, () => printTable(version, stateRoot, d.planOptions));
      } catch (e) { fail(e, o.json); }
    });

  graph.command('rehearse <version>').description('예행 = 같은 DAG 의 dry-run 부분(push·publish·tag·rail·update-all 없음) · 끝나면 영수 rehearsal-receipt.json(실발행엔 권고 입력)')
    .option('--rehearsal-at <iso>', '예행 시각(기본 지금 · 트리거 틱이 이 시각에 발사)').option('--watch', '끝날 때까지 30초마다 틱').option('--fresh', '진행 중인 예행도 <v>-rehearsal#<n> 으로 보관하고 새 인스턴스로 발사(끝난 예행은 기본으로 새 인스턴스 · 실발행 run 은 건드리지 않음)').option('--json')
    .action(async (version: string, o: { rehearsalAt?: string; watch?: boolean; fresh?: boolean; json?: boolean }) => {
      try {
        const stateRoot = root();
        const d = exec(stateRoot);
        const prev = loadRun(stateRoot, rehearsalKey(version));
        if (prev && (prev.done || o.fresh)) archiveRehearsal(stateRoot, version); // rerun = new instance
        const at = o.rehearsalAt ?? d.now().toISOString();
        const release = loadRun(stateRoot, version);
        createRehearsal(stateRoot, { version, clock: release ? { ...release.clock, rehearsalAt: at } : { rehearsalAt: at, cutAt: at, publishAt: at } }, d.now());
        const key = rehearsalKey(version);
        let summary = await tickRelease(key, d);
        while (o.watch && !summary.done) {
          await new Promise(r => setTimeout(r, 30_000)); // Source: tick grain for a foreground watch; steps run detached.
          summary = await tickRelease(key, d);
        }
        out({ ok: !summary.hardStop, receipt: rehearsalReceiptPath(version), ...summary }, o.json, () => printTable(key, stateRoot, d.planOptions));
      } catch (e) { fail(e, o.json); }
    });

  graph.command('mark <version> <step>').description('사람·REL 이 손으로 한 단계 표시 — 그래프는 거기서 이어 간다')
    .requiredOption('--by <seat>', '누가').requiredOption('--ref <ref>', 'msg#… · 영수 경로').option('--json')
    .action((version: string, step: string, o: { by: string; ref: string; json?: boolean }) => {
      try { const d = exec(root()); const s = markDone(root(), version, step, o.by, o.ref, d.now(), d.planOptions); out({ ok: true, version, step, steps: s.steps }, o.json, () => printTable(version, root(), d.planOptions)); }
      catch (e) { fail(e, o.json); }
    });

  graph.command('skip <version> <step>').description('퀵 서저리 — 단계를 사유와 함께 건너뜀(의존 단계는 충족으로 본다) · 그 단계가 멈춤 원인이면 멈춤 해제')
    .requiredOption('--by <seat>', '누가').requiredOption('--reason <text>', '왜 건너뛰나(영수에 남는다)').option('--json')
    .action((version: string, step: string, o: { by: string; reason: string; json?: boolean }) => {
      try { const d = exec(root()); const s = skipStep(root(), version, step, o.by, o.reason, d.now(), d.planOptions); out({ ok: true, version, step, hardStop: s.hardStop ?? null, steps: s.steps }, o.json, () => printTable(version, root(), d.planOptions)); }
      catch (e) { fail(e, o.json); }
    });

  graph.command('nogo <version>').description('명시 NO-GO(CEO·REL·OP·보안) — 유일한 비기계 정지')
    .requiredOption('--by <seat>').requiredOption('--reason <text>')
    .option('--security <kind>', 'security-4 finding: boundary | auth | secret | destructive').option('--json')
    .action((version: string, o: { by: string; reason: string; security?: string; json?: boolean }) => {
      try {
        if (o.security && !['boundary', 'auth', 'secret', 'destructive'].includes(o.security)) throw new Error('--security must be boundary|auth|secret|destructive');
        const s = noGoWith(root(), version, o.by, o.reason, new Date(), o.security); out({ ok: true, hardStop: s.hardStop }, o.json);
      } catch (e) { fail(e, o.json); }
    });

  graph.command('status <version>').description('«그래프 would-run vs REL 실제» 단계별 표').option('--json')
    .action((version: string, o: { json?: boolean }) => {
      try {
        const s = loadRun(root(), version);
        if (!s) throw new Error(`no run for ${version}`);
        const planOpts = exec(root()).planOptions;
        out({ warning: desktopReleaseWarning(s), version, runId: version, createdBy: s.createdBy ?? null, kind: s.kind ?? 'release', instance: Number(/#(\d+)$/.exec(version)?.[1] ?? 0) || (s.kind === 'rehearsal' ? 'latest' : null), mode: configuredMode(s.version, readConfig(), s), hardStop: s.hardStop ?? null, done: !!s.done, rows: compareTable(s, planOpts), runDir: runDir(root(), version) }, o.json, () => printTable(version, root(), planOpts));
      } catch (e) { fail(e, o.json); }
    });

  graph.command('board [version]').description('Release Board — interactive TUI of the release graph (↑↓ Enter · m/s/r for OP/REL with confirmation · p preview · ? help)')
    .option('--replay <scenario>', 'test universe + synthetic events through the real graph code (demo · clean · critical-stop · slow-lane)')
    .option('--seed <n>', 'replay seed', '1').option('--speed <n>', 'replay speed multiplier', '1')
    .option('--run <key>', 'pin a run instance (e.g. 0.3.36-rehearsal); default follows the newest')
    .option('--as <seat>', 'who you are for m/s/r (default $ELANOUS_TRACK / $ELANOUS_SEAT)')
    .option('--once', 'print one frame and exit (also when stdout is not a terminal)')
    .option('--width <n>').option('--height <n>')
    .action(async (version: string | undefined, o: { replay?: string; seed: string; speed: string; run?: string; as?: string; once?: boolean; width?: string; height?: string }) => {
      try {
        const { runReleaseBoard, defaultTrafficRoots } = await import('./release-board-cli.js');
        const stateRoot = root();
        const role = (o.as ?? process.env.ELANOUS_TRACK ?? process.env.ELANOUS_SEAT ?? '').trim().toUpperCase() || null;
        await runReleaseBoard({
          ...(version ? { version } : {}), stateRoot, mode: (v) => configuredMode(v, readConfig()),
          universe: getElanousConfigDirOverride() ? 'test' : 'operating', trafficRoots: defaultTrafficRoots(seatState(), stateRoot),
          planOptions: exec(stateRoot).planOptions, role,
          ...(o.replay ? { replay: o.replay } : {}), seed: Number(o.seed) || 1, speed: Number(o.speed) || 1,
          ...(o.run ? { run: o.run } : {}), ...(o.once ? { once: true } : {}),
          ...(o.width ? { width: Number(o.width) } : {}), ...(o.height ? { height: Number(o.height) } : {}),
        });
      } catch (e) { fail(e); }
    });

  graph.command('tick').description('모든 런 한 틱(트리거 그래프 graphs/release-rocket/release-rocket.yaml 이 2분마다 부른다)')
    .option('--at <iso>', '가상 시각(그림자 전용)').option('--json')
    .action(async (o: { at?: string; json?: boolean }) => {
      try {
        const stateRoot = root();
        const d = exec(stateRoot);
        const config = deps.graphConfig ? deps.graphConfig() : (readConfig() as { release?: { graph?: { mode?: unknown; version?: unknown } } } | null)?.release?.graph;
        // Virtual-clock replays never create live runs or post live alerts.
        let scheduleOutcome = 'none';
        if (!o.at && config?.mode === 'live') {
          if (typeof config.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(config.version)) {
            d.post('OP', 'alert', `🔴 release graph: invalid configured live version ${String(config.version)}`);
            scheduleOutcome = 'red';
          } else scheduleOutcome = await scheduleGraphTick({ stateRoot, version: config.version, d, schedule: deps.schedule ?? (v => readSchedule(v)) });
        }
        const nowMs = d.now().getTime();
        const activeEntries: Array<{ version: string; state: RunState }> = [];
        for (const v of listRuns(stateRoot)) {
          const s = loadRun(stateRoot, v);
          const vd = virtualClock(d, v, o.at);
          // A finished run keeps ticking until publish + 4h so REL's later hand steps still land in the comparison table.
          if (!s) continue;
          const promotesShadow = vd.mode(s.version, s) === 'live' && hasWouldRunSteps(s);
          if (s.done && !promotesShadow && vd.now().getTime() > Date.parse(s.clock.publishAt) + 4 * 3600_000) continue;
          activeEntries.push({ version: v, state: s });
        }
        const liveMode = !o.at && config?.mode === 'live';
        const { liveEntries, shadowVersions } = liveMode
          ? splitLiveReleaseRuns(activeEntries, (v, state) => d.mode(v, state))
          : { liveEntries: [], shadowVersions: [] as string[] };
        const releaseSlots = !o.at ? liveReleaseSlots({ now: nowMs, stateRoot }) : null;
        const part = liveMode
          ? partitionReleaseRuns(liveEntries, releaseSlots?.cap ?? null, nowMs, d.planOptions)
          : { alwaysTick: [], admitted: activeEntries.map((e) => e.version), waiting: [] as string[] };
        const toTick = [...shadowVersions, ...part.alwaysTick, ...part.admitted];
        const results = [];
        for (const v of toTick) {
          results.push(await tickRelease(v, virtualClock(d, v, o.at)));
        }
        if (!o.at) {
          const signalNowMs = Math.max(nowMs, d.now().getTime());
          const signalEntries = liveMode ? liveEntries : activeEntries;
          const refreshed = signalEntries.map(({ version }) => ({ version, state: loadRun(stateRoot, version) })).filter((x): x is { version: string; state: RunState } => !!x.state);
          const waiting = new Set(part.waiting);
          const waitMinutes = liveEntries.filter(({ version }) => waiting.has(version)).flatMap(({ state }) => {
            const since = releaseRunnableSince(state, nowMs, d.planOptions);
            return since === null || since > nowMs ? [] : [(nowMs - since) / 60_000];
          });
          recordReleaseStageSignal(stateRoot, refreshed, part.waiting.length, releaseSlots?.cap ?? null, signalNowMs, waitMinutes);
        }
        mkdirSync(join(stateRoot, 'release-graph'), { recursive: true });
        // Goal file for the trigger registry (file-mtime): proves the tick ran this window.
        writeFileSync(join(stateRoot, 'release-graph', 'last-tick.json'), `${JSON.stringify({ at: d.now().toISOString(), runs: results.map(r => ({ version: r.version, mode: r.mode, events: r.events.length, done: r.done, hardStop: r.hardStop })) })}\n`);
        const beat = deps.heartbeat ?? (await import('../kit/heartbeat/index.js')).beatSafe;
        beat({ name: 'release-graph-tick', saw: results.length, everyMin: 5, last: d.now().toISOString() });
        out({ outcome: scheduleOutcome === 'red' ? 'red' : 'ok', ok: scheduleOutcome !== 'red', scheduleOutcome, runs: results.map(r => ({ version: r.version, mode: r.mode, events: r.events.map(e => `${e.kind}${e.step ? `:${e.step}` : ''}`), done: r.done, hardStop: r.hardStop })) }, o.json);
      } catch (e) { (deps.heartbeat ?? (await import('../kit/heartbeat/index.js')).beatSafe)({ name: 'release-graph-tick', saw: 0, everyMin: 5, err: e instanceof Error ? e.message : String(e) }); fail(e, o.json); }
    });
}
