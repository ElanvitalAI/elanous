import { RELEASE_INITIAL_NODE_IDS } from '../../scripts/release-loop/release-node-ids.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { debugLogDir } from '../debug/log.js';
import { effectiveInstanceRoot, releaseLedgerRoot } from '../instance/resolve.js';
import { readOpChecklistGreen } from '../release-loop/checklist-readonly.js';
import { readSweepCertificate } from '../../scripts/release-loop/sweep-cert.js';
import { CliUserError } from './cli-user-error.js';

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const json = (text: string): Row | null => { try { return object(JSON.parse(text)); } catch { return null; } };

export type ReleaseGraphSnapshot =
  | {
      readonly kind: 'found';
      readonly path: string;
      readonly version: string;
      readonly done: boolean;
      readonly hardStop: { readonly reason: string; readonly step?: string; readonly by?: string; readonly at?: string } | null;
      readonly cutStatus: string | null;
      readonly cutAt: string | null;
      readonly publishStatus: string | null;
      readonly publicHeld?: boolean;
      /** Strictly the step currently in `running` status (never falls back to done/failed). */
      readonly runningStep: string | null;
      /** Most recent non-running finished/failed step (for diagnostic display only). */
      readonly lastCompletedStep: string | null;
      /** Alias for `runningStep` (kept for compatibility; never populated with done/failed). */
      readonly activeStep: string | null;
      readonly createdBy: string;
      readonly createdAt: string | null;
      readonly lastProgressAt: string | null;
    }
  | { readonly kind: 'absent'; readonly path: string }
  | { readonly kind: 'unreadable'; readonly path: string; readonly reason: string };

export interface ReleaseStatusResolution {
  readonly state: 'published' | 'cut-done' | 'running' | 'hard-stop' | 'pending' | 'conflict' | 'unknown';
  readonly label: string;
  readonly source: string;
  readonly conflict: string | null;
  readonly legacyDisposition: string | null;
}

export interface ReleaseStatusExtra {
  readonly graph?: ReleaseGraphSnapshot;
  readonly legacyReadErrors?: number;
}

/** RELEASE-STATUS-ONE-SOURCE: strictly read-only lookup of `<root>/release-graph/<version>/state.json`.
 *  Never creates files, mutates ledgers, or mistakes an unreadable/missing graph for «미시작». */
export function readReleaseGraphSnapshot(roots: readonly string[], version: string): ReleaseGraphSnapshot {
  const uniqueRoots = [...new Set(roots.filter(Boolean))];
  for (const root of uniqueRoots) {
    const versionDir = join(root, 'release-graph', version);
    const statePath = join(versionDir, 'state.json');
    if (existsSync(statePath)) {
      let raw: string;
      try { raw = readFileSync(statePath, 'utf8'); }
      catch { return { kind: 'unreadable', path: statePath, reason: 'state.json 읽기 실패' }; }
      let parsed: unknown;
      try { parsed = JSON.parse(raw); }
      catch { return { kind: 'unreadable', path: statePath, reason: 'state.json JSON 파싱 실패' }; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { kind: 'unreadable', path: statePath, reason: 'state.json 객체 형식 아님' };
      }
      const doc = parsed as Row;
      if (doc.kind === 'rehearsal') {
        return { kind: 'unreadable', path: statePath, reason: '예행(rehearsal) 상태가 실발행 경로에 있음' };
      }
      if (typeof doc.version === 'string' && doc.version !== version) {
        return { kind: 'unreadable', path: statePath, reason: `버전 불일치(${doc.version} ≠ ${version})` };
      }
      if (!doc.steps || typeof doc.steps !== 'object' || Array.isArray(doc.steps)) {
        return { kind: 'unreadable', path: statePath, reason: 'steps 필드 누락' };
      }
      const steps = doc.steps as Record<string, unknown>;
      const cut = object(steps.cut);
      const publish = object(steps.publish);
      const cutStatus = typeof cut.status === 'string' ? cut.status : null;
      const cutAt = typeof cut.endedAt === 'string' ? cut.endedAt
        : typeof cut.actualAt === 'string' ? cut.actualAt
        : typeof cut.startedAt === 'string' ? cut.startedAt : null;
      const publishStatus = typeof publish.status === 'string' ? publish.status : null;
      const hardStopRaw = doc.hardStop && typeof doc.hardStop === 'object' && !Array.isArray(doc.hardStop)
        ? object(doc.hardStop) : null;
      const hardStop = hardStopRaw
        ? {
            reason: String(hardStopRaw.reason ?? 'hard-stop'),
            ...(typeof hardStopRaw.step === 'string' ? { step: hardStopRaw.step } : {}),
            ...(typeof hardStopRaw.by === 'string' ? { by: hardStopRaw.by } : {}),
            ...(typeof hardStopRaw.at === 'string' ? { at: hardStopRaw.at } : {}),
          }
        : null;
      const stepEntries = Object.entries(steps).map(([id, value]) => ({ id, state: object(value) }));
      const runningStep = stepEntries.find(e => e.state.status === 'running')?.id ?? null;
      const lastCompletedStep = [...stepEntries].reverse().find(e => e.state.status === 'failed' || e.state.status === 'done')?.id ?? null;
      return {
        kind: 'found',
        path: statePath,
        version,
        done: doc.done === true,
        hardStop,
        cutStatus,
        cutAt,
        publishStatus,
        ...(publish.held ? { publicHeld: true } : {}),
        runningStep,
        lastCompletedStep,
        activeStep: runningStep,
        createdBy: typeof doc.createdBy === 'string' && doc.createdBy.trim() ? doc.createdBy.trim() : 'release-graph',
        createdAt: typeof doc.createdAt === 'string' ? doc.createdAt : null,
        lastProgressAt: typeof doc.lastProgressAt === 'string' ? doc.lastProgressAt : null,
      };
    }
    if (existsSync(versionDir)) {
      return { kind: 'unreadable', path: statePath, reason: 'state.json 부재(그래프 디렉터리 존재)' };
    }
  }
  return { kind: 'absent', path: join(uniqueRoots[0] ?? '', 'release-graph', version, 'state.json') };
}

/** Reconcile release manager graph (authoritative) with legacy release-loop ledger without misreporting «미시작». */
export function reconcileReleaseStatus(
  version: string,
  graph: ReleaseGraphSnapshot,
  legacyRun: Row | undefined,
  legacyReadErrors = 0,
): ReleaseStatusResolution {
  const legacyStatus = legacyRun ? String(legacyRun.status ?? 'unknown') : null;
  const legacyId = legacyRun ? String(legacyRun.runId ?? 'unknown') : null;
  const legacyTag = legacyRun ? `구 원장 release-loop(run ${legacyId} · ${legacyStatus})` : null;
  const dispositionForLegacy = (force: boolean): string | null => {
    if (!legacyRun) return null;
    if (legacyStatus === 'awaiting-approval' || force) {
      return `구 원장 run ${legacyId}(${legacyStatus}) 보존 · 자동 삭제·발행 금지 · 처분 담당 RELEASE-ROCKET`;
    }
    return null;
  };

  if (graph.kind === 'unreadable') {
    const readSuffix = legacyReadErrors > 0 ? ` · 구 원장 읽기 실패 ${legacyReadErrors}건` : '';
    if (legacyRun) {
      return {
        state: 'conflict',
        label: '미확인/충돌(그래프 읽기 실패)',
        source: `release-graph 읽기 실패(${graph.reason}) · ${legacyTag}${readSuffix}`,
        conflict: `원장 충돌: release-graph 읽기 실패(${graph.reason}) vs 구 원장 ${legacyStatus}`,
        legacyDisposition: dispositionForLegacy(true),
      };
    }
    return {
      state: 'unknown',
      label: '미확인(그래프 읽기 실패)',
      source: `release-graph 읽기 실패(${graph.reason}) · 구 원장 없음${readSuffix}`,
      conflict: null,
      legacyDisposition: null,
    };
  }

  if (graph.kind === 'found') {
    const graphSource = `정본 release-graph(${version}/state.json · by ${graph.createdBy})`;
    let graphState: 'published' | 'cut-done' | 'running' | 'hard-stop' | 'pending';
    let graphLabel: string;
    if (graph.hardStop) {
      graphState = 'hard-stop';
      graphLabel = `중단(hard-stop: ${graph.hardStop.reason})`;
    } else if (graph.done || graph.publishStatus === 'done') {
      graphState = 'published';
      graphLabel = graph.publicHeld ? '앱·서버 발행 완료 · 공개 저장소와 npm 은 미룸' : '발행 완료(컷 완료 · publish done)';
    } else if (graph.cutStatus === 'done') {
      graphState = 'cut-done';
      graphLabel = `컷 완료(publish ${graph.publishStatus ?? 'pending'}${graph.cutAt ? ` · cutAt ${graph.cutAt}` : ''})`;
    } else if (graph.cutStatus === 'running' || graph.runningStep) {
      graphState = 'running';
      graphLabel = `진행 중(step ${graph.runningStep ?? 'cut'})`;
    } else {
      graphState = 'pending';
      const lastSuffix = graph.lastCompletedStep ? ` · 마지막 ${graph.lastCompletedStep}` : '';
      graphLabel = `그래프 대기(cut ${graph.cutStatus ?? 'pending'}${lastSuffix})`;
    }

    const readSuffix = legacyReadErrors > 0 ? ` · 구 원장 읽기 실패 ${legacyReadErrors}건` : '';
    if (!legacyRun) {
      if (legacyReadErrors > 0) {
        return {
          state: 'conflict',
          label: `${graphLabel} · 원장 충돌(구 원장 읽기 실패)`,
          source: `${graphSource}${readSuffix}`,
          conflict: `원장 충돌: release-graph ${graphLabel} vs 구 원장 읽기 실패(${legacyReadErrors}건)`,
          legacyDisposition: null,
        };
      }
      return {
        state: graphState,
        label: graphLabel,
        source: `${graphSource} · 구 원장 없음`,
        conflict: null,
        legacyDisposition: null,
      };
    }

    const agrees = (graphState === 'published' && legacyStatus === 'done')
      || (graphState === 'running' && legacyStatus === 'running')
      || (graphState === 'hard-stop' && legacyStatus === 'failed');
    if (agrees) {
      return {
        state: graphState,
        label: graphLabel,
        source: `${graphSource} · 구 원장 일치(run ${legacyId})${readSuffix}`,
        conflict: null,
        legacyDisposition: null,
      };
    }

    return {
      state: 'conflict',
      label: `${graphLabel} · 원장 충돌(구 원장 ${legacyStatus})`,
      source: `${graphSource} · ${legacyTag}${readSuffix}`,
      conflict: `원장 충돌: release-graph ${graphLabel} vs 구 원장 ${legacyStatus}`,
      legacyDisposition: dispositionForLegacy(true),
    };
  }

  // graph.kind === 'absent': NEVER report «미시작» — mark «미확인(그래프 부재)» so cut/published releases are not restarted.
  const readSuffix = legacyReadErrors > 0 ? ` · 구 원장 읽기 실패 ${legacyReadErrors}건` : '';
  if (legacyRun) {
    return {
      state: 'unknown',
      label: `미확인(그래프 부재 · 구 원장 ${legacyStatus})`,
      source: `release-graph 부재 · ${legacyTag}${readSuffix}`,
      conflict: legacyReadErrors > 0 ? `원장 미확인: 구 원장 읽기 실패 ${legacyReadErrors}건` : null,
      legacyDisposition: dispositionForLegacy(false),
    };
  }
  return {
    state: 'unknown',
    label: legacyReadErrors > 0 ? '미확인(그래프 부재 · 구 원장 읽기 실패)' : '미확인(그래프 부재)',
    source: `release-graph 부재 · ${legacyReadErrors > 0 ? `구 원장 읽기 실패 ${legacyReadErrors}건` : '구 원장 없음'}`,
    conflict: null,
    legacyDisposition: null,
  };
}
function selectReleaseRun(version: string, runs: readonly Row[]): Row | undefined {
  const matchingRuns = runs.filter((r) => object(r.input).version === version);
  const fullRuns = matchingRuns.filter((r) => Array.isArray(r.nodes) && (
    r.nodes.some((n) => RELEASE_INITIAL_NODE_IDS.includes(String(object(n).nodeId))) ||
    (r.nodes.length === 0 && (!object(r.currentNode).nodeId || RELEASE_INITIAL_NODE_IDS.includes(String(object(r.currentNode).nodeId))))
  ));
  return [...fullRuns].sort((a, b) => {
    const aStarted = Date.parse(String(a.startedAt ?? ''));
    const bStarted = Date.parse(String(b.startedAt ?? ''));
    return (Number.isFinite(bStarted) ? bStarted : -Infinity) - (Number.isFinite(aStarted) ? aStarted : -Infinity);
  })[0];
}

function countValue(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function measuredCount(outputs: readonly Row[], ...keys: string[]): number | undefined {
  const values = outputs.flatMap((output) => keys.map((key) => output[key]));
  const lists = values.filter(Array.isArray) as unknown[][];
  if (lists.length) return new Set(lists.flat().filter((id): id is string => typeof id === 'string')).size;
  return values.map(countValue).filter((value): value is number => value !== undefined).at(-1);
}

function etaSummary(run: Row | undefined, outputs: readonly Row[], now: number): string {
  const source = [run, ...outputs].filter((row): row is Row => !!row);
  const minutes = source.map((row) => row.etaMinutes).find((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  if (typeof minutes === 'number') return `ETA ${Math.ceil(minutes)}m`;
  const etaAt = source.map((row) => row.etaAt ?? row.estimatedCompletionAt).find((value) => typeof value === 'string');
  const timestamp = typeof etaAt === 'string' ? Date.parse(etaAt) : NaN;
  return Number.isFinite(timestamp) ? `ETA ${Math.max(0, Math.ceil((timestamp - now) / 60_000))}m` : 'ETA 미측정';
}

export function renderReleaseRunStatus(
  version: string,
  runs: readonly Row[],
  progress: readonly Row[],
  checklist: { green: number | null; yellow: number | null; red: number | null; done: number | null; evidence?: string; complete?: boolean; certificateMeasuredAt?: number | null },
  now = Date.now(),
  extra: ReleaseStatusExtra = {},
): string {
  const run = selectReleaseRun(version, runs);
  const graph: ReleaseGraphSnapshot = extra.graph ?? { kind: 'absent', path: '' };
  const resolution = reconcileReleaseStatus(version, graph, run, extra.legacyReadErrors ?? 0);
  const nodes = Array.isArray(run?.nodes) ? run.nodes.map(object) : [];
  const active = nodes.find((n) => !n.endedAt && n.startedAt) ?? nodes.find((n) => !n.endedAt) ?? (object(run?.currentNode).nodeId ? object(run?.currentNode) : undefined);
  const nodeStarts = nodes.map((n) => Date.parse(String(n.startedAt ?? ''))).filter(Number.isFinite);
  const nodeEnds = nodes.map((n) => Date.parse(String(n.endedAt ?? ''))).filter(Number.isFinite);
  const runStart = Date.parse(String(run?.startedAt ?? ''));
  const runFinish = Date.parse(String(run?.finishedAt ?? ''));
  const graphStart = graph.kind === 'found' ? Date.parse(String(graph.createdAt ?? '')) : NaN;
  const graphEnd = graph.kind === 'found' && graph.done ? Date.parse(String(graph.lastProgressAt ?? '')) : NaN;
  const elapsedStart = nodeStarts.length
    ? Math.min(Number.isFinite(runStart) ? runStart : Infinity, ...nodeStarts)
    : Number.isFinite(runStart) ? runStart : graphStart;
  const terminal = run?.status === 'done' || run?.status === 'failed' || (graph.kind === 'found' && graph.done);
  const elapsedEnd = terminal
    ? Math.max(Number.isFinite(runFinish) ? runFinish : -Infinity, Number.isFinite(graphEnd) ? graphEnd : -Infinity, ...nodeEnds)
    : now;
  const elapsed = Number.isFinite(elapsedStart) ? `${Math.max(0, Math.floor(((Number.isFinite(elapsedEnd) ? elapsedEnd : now) - elapsedStart) / 60_000))}m` : '?';
  const scopedProgress = run?.runId ? progress.filter((e) => e.scopedToRun === true ||
    (e.runId ?? object(e.data).runId) === run.runId && (!e.runId || e.runId === run.runId) && (!object(e.data).runId || object(e.data).runId === run.runId)) : [];
  const gateEvent = scopedProgress.filter((e) => Number.isFinite(Number(e.completed)) && Number.isFinite(Number(e.total))).at(-1);
  const recheckEvent = scopedProgress.filter((e) => e.event === 'isolated-recheck-progress').at(-1);
  const recheckData = object(recheckEvent?.data);
  const recheckDone = Number(recheckData.index);
  const recheckTotal = Number(recheckData.total);
  const nodeOutputs = nodes.map((node) => ({ nodeId: node.nodeId, output: json(String(node.output ?? '')) }))
    .filter((entry): entry is { nodeId: unknown; output: Row } => entry.output !== null);
  const outputs = nodeOutputs.map((entry) => entry.output);
  const failure = outputs.find((o) => o.failureClassification || o.terminalFailureClassification || o.classification || o.failureKind);
  const classification = failure?.failureClassification ?? failure?.terminalFailureClassification ?? failure?.classification ?? failure?.failureKind ?? '미측정';
  // ID lists are identity-level evidence and union across nodes; use the latest scalar count when no list was recorded.
  const introduced = measuredCount(outputs, 'introduced');
  const preexisting = measuredCount(outputs, 'preexisting');
  const undetermined = measuredCount(outputs, 'undetermined', 'unmeasured');
  const receiptAudit = nodeOutputs.filter((entry) => entry.nodeId === 'receipt-audit').map((entry) => object(entry.output.measurement)).filter((measurement) =>
    Number.isSafeInteger(measurement.totalFiles) && Number.isSafeInteger(measurement.coveredFiles)).at(-1);
  const totalFiles = receiptAudit ? Number(receiptAudit.totalFiles) : NaN;
  const coveredFiles = receiptAudit ? Number(receiptAudit.coveredFiles) : NaN;
  const uncoveredFiles = receiptAudit && Number.isSafeInteger(receiptAudit.unmeasuredFiles)
    ? Number(receiptAudit.unmeasuredFiles) : totalFiles - coveredFiles;
  const residualExecutions = run ? nodes.filter((node) => node.nodeId === 'residual-run' && !node.endedAt).length : null;
  const certificateMeasuredAt = checklist.certificateMeasuredAt ?? null;
  const certificateAge = Number.isFinite(certificateMeasuredAt) && certificateMeasuredAt! <= now
    ? `${Math.floor((now - certificateMeasuredAt!) / 60_000)}m` : '?';
  const explicitHitl = outputs.map((o) => o.nextHitl ?? o.nextHITL).find((value) => typeof value === 'string');
  const humanRequired = outputs.map((o) => o.humanRequired).find(Array.isArray) as unknown[] | undefined;
  const firstHumanFile = humanRequired?.map(object).map((entry) => entry.file).find((file) => typeof file === 'string');
  const hitlSummary = outputs.map((output) => String(output.summary ?? '')).map((summary) => /HITL needed for\s+([^\n]+)/i.exec(summary)?.[1]?.trim().replace(/[.;]+$/u, '')).find(Boolean);
  const nextHitl = explicitHitl ?? (humanRequired?.length ? `${humanRequired.length}건 · ${String(firstHumanFile ?? '상세 미상')}` : undefined)
    ?? hitlSummary ?? nodes.find((n) => /approve|hitl/i.test(String(n.nodeId)) && !n.endedAt)?.nodeId ?? '없음';
  const progressLine = gateEvent ? `shard ${gateEvent.completed}/${gateEvent.total}` : 'shard ?/?';
  const recheckLine = recheckEvent && Number.isFinite(recheckDone) && Number.isFinite(recheckTotal) ? ` · recheck ${recheckDone}/${recheckTotal}` : ' · recheck ?/?';
  const runLabel = run?.runId ? String(run.runId) : graph.kind === 'found' ? `graph:${version}` : '없음';
  const headlineStatus = run && graph.kind === 'absent' ? String(run.status ?? resolution.label) : resolution.label;
  const nodeLabel = graph.kind === 'found' && graph.activeStep
    ? graph.activeStep
    : String(active?.nodeId ?? nodes.at(-1)?.nodeId ?? '없음');
  return [
    `${version} · run ${runLabel} · ${headlineStatus} · node ${nodeLabel} · 경과 ${elapsed}`,
    `상태 ${resolution.label} · 출처 ${resolution.source}${resolution.conflict ? ` · ${resolution.conflict}` : ''}${resolution.legacyDisposition ? ` · ${resolution.legacyDisposition}` : ''}`,
    `gate ${progressLine}${recheckLine} · 미덮임 ${Number.isFinite(uncoveredFiles) && Number.isFinite(totalFiles) ? `${uncoveredFiles}/${totalFiles}` : '?/?'} · residual 실행 ${residualExecutions ?? '?'} · sweep 증명서 나이 ${certificateAge} · ${etaSummary(run, outputs, now)}`,
    `실패 introduced ${introduced ?? '?'} / preexisting ${preexisting ?? '?'} / 미판정 ${undetermined ?? '?'} · 분류 ${String(classification)} · 다음 HITL ${String(nextHitl)}`,
    `체크리스트 🟢${checklist.green ?? 'unknown'} 🟡${checklist.yellow ?? 'unknown'} 🔴${checklist.red ?? 'unknown'} ✅${checklist.done ?? 'unknown'}${checklist.evidence ? ` · ${checklist.evidence}` : ''}${checklist.complete === false ? ' · complete=false' : ''}`,
  ].join('\n');
}

export interface ReleaseRunStatusDependencies {
  ledgerRoot?: () => string;
  graphRoot?: () => string;
  debugDir?: () => string;
  checklist?: (version: string) => { green: number; yellow: number; red: number; done: number };
  now?: () => number;
  sweepCertificateMeasuredAt?: (version: string, ledgerRoot: string) => number | null;
}

export function registerReleaseRunStatusCommand(release: Command, dependencies: ReleaseRunStatusDependencies = {}): void {
  release.command('status <version>').description('실행 원장·게이트 진행·체크리스트 한 화면 조회')
    .action((version: string) => {
      if (!/^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/.test(version)) throw new CliUserError(`릴리스 버전 형식이 아니다: ${version}`);
      const root = (dependencies.ledgerRoot ?? releaseLedgerRoot)();
      const graphRoots = dependencies.graphRoot
        ? [dependencies.graphRoot()]
        : dependencies.ledgerRoot
          ? [root]
          : [effectiveInstanceRoot(), root];
      const graph = readReleaseGraphSnapshot(graphRoots, version);
      const runDir = join(root, 'graph-runs', 'release-loop');
      const runs: Row[] = [];
      let legacyReadErrors = 0;
      if (existsSync(runDir)) {
        let files: string[] = [];
        try {
          files = readdirSync(runDir).filter((f) => f.endsWith('.json') && !f.includes('.decision'));
        } catch {
          legacyReadErrors++;
        }
        for (const f of files) {
          try {
            const row = json(readFileSync(join(runDir, f), 'utf8'));
            if (row) runs.push(row);
            else legacyReadErrors++;
          } catch {
            legacyReadErrors++;
          }
        }
      }
      const run = selectReleaseRun(version, runs);
      const runId = run?.runId;
      const progressPath = runId ? join(runDir, `${runId}.json.contexts`, 'gate-progress.jsonl') : '';
      const progress = progressPath && existsSync(progressPath) ? readFileSync(progressPath, 'utf8').split(/\r?\n/u).flatMap((line) => { const row = json(line); return row ? [row] : []; }) : [];
      // Include the current process log when gate progress was emitted through debug.log rather than the run context.
      const logsDir = (dependencies.debugDir ?? debugLogDir)();
      const debugRows = runId && existsSync(logsDir) ? readdirSync(logsDir).filter((f) => /^debug-\d{14}\.log$/u.test(f)).flatMap((f) => readFileSync(join(logsDir, f), 'utf8').split(/\r?\n/u).flatMap((line) => {
        const row = json(line);
        const data = object(row?.data);
        const rowRunId = row?.runId ?? data.runId;
        return row?.category === 'release-loop.gate' && row?.event === 'isolated-recheck-progress'
          && rowRunId === runId ? [row] : [];
      })) : [];
      let summary: { green: number | null; yellow: number | null; red: number | null; done: number | null; evidence?: string; complete?: boolean };
      try {
        summary = dependencies.checklist?.(version) ?? { ...JSON.parse(readOpChecklistGreen(version, root)), complete: true };
      } catch {
        summary = { green: null, yellow: null, red: null, done: null, complete: false, evidence: 'SQLite immutable snapshot 읽기 실패' };
      }
      const now = dependencies.now?.() ?? Date.now();
      const certificateMeasuredAt = dependencies.sweepCertificateMeasuredAt
        ? dependencies.sweepCertificateMeasuredAt(version, root)
        : readSweepCertificate(join(root, 'release', version, 'gate-logs', 'cut', 'receipts'))?.measuredAt ?? null;
      const progressView = progress.map((row) => ({ ...row, scopedToRun: true, event: row.event ?? 'gate-progress' }));
      const output = renderReleaseRunStatus(version, runs, [...progressView, ...debugRows], { ...summary, certificateMeasuredAt }, now, { graph, legacyReadErrors });
      console.log(output);
    });
}
