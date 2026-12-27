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
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { holdPublicCopy, releasePublicCopy } from '../release-loop/public-hold.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { deriveCadenceClock, deriveClockFromPublishAt, loadReleaseCadencePolicy } from '../kit/release-cadence/index.js';
import {
  desktopReleaseWarning, compareTable, configuredMode, createRun, criticalPath, loadRun, createRehearsal,
  markDone, enterQuickSurgery, noGoWith, skipStep, rehearsalKey, rehearsalReceiptPath, releaseHome,
  resumeFrom, runDir, saveRun, stepsFor, tickRelease, type ExecDeps, type PlanOptions, type ReleaseClock,
} from '../release-loop/release-graph-exec.js';
import { defaultExecDeps, fail, out, readConfig, seatState, virtualClock, type ReleaseGraphCliDeps } from './release-graph-cli-runtime.js';
import { clearCutCommit, nameCutCommit } from '../release-loop/cut-commit.js';
import { registerGraphTick } from './release-graph-cli-tick.js';

export { defaultExecDeps, readGraphConfig, type ReleaseGraphConfig, type ReleaseGraphCliDeps } from './release-graph-cli-runtime.js';
export { recordReleaseStageSignal, scheduleGraphTick, splitLiveReleaseRuns } from './release-graph-cli-tick.js';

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
        out({ ok: !summary.hardStop, receipt: rehearsalReceiptPath(version, stateRoot), ...summary }, o.json, () => printTable(key, stateRoot, d.planOptions));
      } catch (e) { fail(e, o.json); }
    });

  graph.command('remeasure <version> <step>').description('Remeasure a receipt-holding rehearsal step before the cut and update the receipt')
    .action(async (version: string, step: string) => {
      try {
        const stateRoot = root();
        const d = exec(stateRoot);
        const key = rehearsalKey(version);
        let summary = await tickRelease(key, d, step);
        while (!summary.done && !summary.hardStop) {
          await (deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms))))(30_000); // Use the foreground watch's 30s cadence while detached steps finish.
          summary = await tickRelease(key, d);
        }
        if (summary.hardStop) throw new Error(`remeasure stopped: ${summary.hardStop.reason}`);
        console.log(`Remeasurement recorded: ${rehearsalReceiptPath(version, stateRoot)}; inspect the receipt for the result.`);
      } catch (e) { fail(e, false); }
    });

  graph.command('mark <version> <step>').description('사람·REL 이 손으로 한 단계 표시 — 그래프는 거기서 이어 간다')
    .requiredOption('--by <seat>', '누가').requiredOption('--ref <ref>', 'msg#… · 영수 경로').option('--json')
    .action((version: string, step: string, o: { by: string; ref: string; json?: boolean }) => {
      try { const d = exec(root()); const s = markDone(root(), version, step, o.by, o.ref, d.now(), d.planOptions); out({ ok: true, version, step, steps: s.steps }, o.json, () => printTable(version, root(), d.planOptions)); }
      catch (e) { fail(e, o.json); }
    });

  graph.command('cut-from <version> [commit]').description('Name the commit the cut takes: the one whose app a person looked at. It must be on main, measured green, and its apps must build')
    .requiredOption('--by <seat>', 'who names it').option('--reason <text>', 'why this commit').option('--clear', 'the cut takes the newest measured commit again').option('--json')
    .action((version: string, commit: string | undefined, o: { by: string; reason?: string; clear?: boolean; json?: boolean }) => {
      try {
        const d = exec(root()), from = loadRun(root(), version)?.steps.cut?.cutFrom;
        if (from) throw new Error(`${version} was already cut from ${from.slice(0, 12)}`);
        if (o.clear) { clearCutCommit(root(), version); out({ ok: true, version, cutFrom: null }, o.json, () => console.log(`The cut of ${version} takes the newest measured commit.`)); return; }
        const row = nameCutCommit(root(), d.planOptions!.repo!, version, commit ?? '', o.by, o.reason ?? '', d.now());
        out({ ok: true, version, cutFrom: row }, o.json, () => console.log(`The cut of ${version} takes ${row.sha.slice(0, 12)}. Landings go on.`));
      } catch (e) { fail(e, o.json); }
    });

  graph.command('hold-public <version>').description('Keep this version out of the public repository and npm. The desktop updates and our own servers still get it. --clear lets it out: only the held steps run again')
    .requiredOption('--by <seat>', 'who holds it').option('--reason <text>', 'why').option('--clear', 'no longer held').option('--json')
    .action((version: string, o: { by: string; reason?: string; clear?: boolean; json?: boolean }) => {
      try {
        const run = loadRun(root(), version), home = run ? dirname(run.prepDir) : releaseHome(version);
        if (o.clear) {
          const again = releasePublicCopy(home, run);
          if (run && again.length) saveRun(root(), run);
          out({ ok: true, version, held: null, again }, o.json, () => console.log(`${version} is no longer held.${again.length ? ` These steps run again: ${again.join(', ')}` : ''}`));
          return;
        }
        const st = run?.steps.publish?.status;
        if (st === 'done' || st === 'running') throw new Error(`${version}: publish is ${st}; it cannot be held any more`);
        const held = holdPublicCopy(home, o.by, o.reason ?? '', new Date());
        out({ ok: true, version, held }, o.json, () => console.log(`${version} stays out of the public repository and npm. The desktop updates go on.`));
      } catch (e) { fail(e, o.json); }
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

  registerGraphTick(graph, deps, root, exec);
}
