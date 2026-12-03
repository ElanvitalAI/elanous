#!/usr/bin/env bun
// TD2 graph nodes: pick → measure → record. Shadow only — measures alone on a remote host and drafts a card.
//   bun scripts/test-diet/node.ts pick|measure|audit|record (test-diet or nightly-audit graph)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../src/debug/log.js';
import { hostsFor } from '../../src/kit/resource-facts/route.js';
import { effectiveInstanceRoot, releaseLedgerRoot } from '../../src/instance/resolve.js';
import { CardStore } from '../../src/task-cards/card-store.js';
import { GATE_NIGHTLY_AUDITS } from '../release-loop/gate-nightly-audits.js';
import { isCredentialKey } from '../lib/deterministic-env.js';
import { appendLedger, costTable, judge, lastLedgerLine, ledgerPath, mainFailureFiles, nightlyAuditLedgerPath, pickRange, propose, td1Dispositions, writeCardDraft, writeMainFailureDay, type LedgerLine, type MainFailureResult, type Measurement, type Td1Disposition } from './lib.js';
import { fixedCountAssertions, flakeVerdict, sweepSlice, unreachableImports, type Mutation, type TestRun } from './effectiveness.js';
import { gateHistory, type GateHistoryRow } from '../release-loop/gate-history.js';

type Context = { graphId?: string; input: Record<string, unknown>; outputs: Record<string, Record<string, unknown> | null> };
function context(): Context {
  const at = process.env.ELANOUS_GRAPH_CONTEXT;
  if (!at) throw new Error('ELANOUS_GRAPH_CONTEXT required');
  const raw = JSON.parse(at.trimStart().startsWith('{') ? at : readFileSync(at, 'utf8')) as Partial<Context>;
  return { graphId: raw.graphId, input: raw.input ?? {}, outputs: raw.outputs ?? {} };
}
function emit(result: Record<string, unknown> & { outcome: 'ok' | 'fail' | 'error'; summary: string }): number {
  console.log(JSON.stringify({ verdict: result.outcome === 'ok' ? 'pass' : 'fail', ...result }));
  return result.outcome === 'ok' ? 0 : result.outcome === 'fail' ? 1 : 2;
}
const git = (args: string[]) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '';

/**
 * GATE-FAIL-HISTORY → per-file failure likelihood (boundary ①): a file the landed gate already failed on is picked
 * before one it never failed on, and preexisting/knownEnv repeat offenders outrank one-off introduced/load-flaky hits.
 */
const GATE_FAIL_WEIGHT = { preexisting: 4, knownEnv: 3, flaky: 3, introduced: 2 } as const;

/** Only the buckets the pick order and the prescription both read — no write-only fields. */
export type GateFailWeight = { file: string; weight: number; preexisting: number; knownEnv: number; flaky: number };

export function gateFailWeights(rows: readonly GateHistoryRow[]): Map<string, GateFailWeight> {
  const weights = new Map<string, GateFailWeight>();
  for (const row of rows) {
    const weight = row.preexisting * GATE_FAIL_WEIGHT.preexisting + row.env * GATE_FAIL_WEIGHT.knownEnv
      + row.flaky * GATE_FAIL_WEIGHT.flaky + row.introduced * GATE_FAIL_WEIGHT.introduced;
    if (weight <= 0) continue;
    const file = String(row.file);
    weights.set(file, { file, weight, preexisting: row.preexisting, knownEnv: row.env, flaky: row.flaky });
  }
  return weights;
}

/** Reads the gate's own failure ledger; an unreadable ledger is an empty history, never a failed pick. */
export function loadGateFailWeights(deps: {
  instanceRoots?: readonly string[]; ledgerRoots?: readonly string[]; rows?: readonly GateHistoryRow[];
} = {}): Map<string, GateFailWeight> {
  if (deps.rows) return gateFailWeights(deps.rows);
  try {
    const report = gateHistory({
      instanceRoots: deps.instanceRoots ?? [effectiveInstanceRoot()],
      ledgerRoots: deps.ledgerRoots ?? [releaseLedgerRoot()],
    }, { mergedPrs: () => [] });
    return gateFailWeights(report.rows);
  } catch (error) {
    debug.log('test-diet', 'history-read-failed', { error: String(error) });
    return new Map();
  }
}

/**
 * `pickRange` with the history-weighted order on top: every gate-failed file that fits the budget comes first
 * (weight desc, then cheaper), the cursor slice fills the rest. Cursor `next` only advances past cursor files the
 * budget actually selected — an unselected cursor file stays before `next`, so no file is skipped in a daily verdict
 * or a sweep.
 */
export function pickWithHistory(files: readonly string[], start: number, costs: ReadonlyMap<string, number>, budgetSecs: number,
  weights: ReadonlyMap<string, GateFailWeight>): ReturnType<typeof pickRange> & {
    historyFiles: GateFailWeight[]; selectedIndices: number[]; rangeLabel: string; cursorVisitedCount: number;
  } {
  const range = pickRange(files, start, costs, budgetSecs);
  const cost = (file: string) => costs.get(file) ?? 10;
  const historyFiles = [...weights.values()].filter((entry) => files.includes(entry.file))
    .sort((a, b) => b.weight - a.weight || cost(a.file) - cost(b.file) || a.file.localeCompare(b.file));
  const describeSelection = (selectedFiles: string[]) => {
    const selectedIndices = selectedFiles.map((file) => files.indexOf(file));
    const contiguous = selectedIndices.length > 0
      && selectedIndices.every((index, position) => position === 0 || index === selectedIndices[position - 1]! + 1);
    const rangeLabel = selectedIndices.length === 0 ? '#empty'
      : contiguous ? `#${selectedIndices[0]}~#${selectedIndices.at(-1)}`
        : selectedIndices.map((index) => `#${index}`).join(',');
    return { selectedIndices, rangeLabel };
  };
  if (historyFiles.length === 0) return { ...range, historyFiles, cursorVisitedCount: range.files.length, ...describeSelection(range.files) };
  const ordered: string[] = [];
  let estimatedSecs = 0;
  for (const file of [...historyFiles.map((entry) => entry.file), ...range.files]) {
    if (ordered.includes(file)) continue;
    const added = cost(file);
    if (ordered.length > 0 && estimatedSecs + added > budgetSecs) continue;
    ordered.push(file);
    estimatedSecs += added;
  }
  // 예산을 이력 파일로 채웠을 때: 커서는 실제로 선택한 커서 조각까지만 전진한다.
  // 선택되지 않은 커서 파일을 next 너머로 건너뛰면 일일 판정·sweep에서 영구 누락된다.
  const firstUnpicked = range.files.findIndex((file) => !ordered.includes(file));
  const next = firstUnpicked === -1 ? range.next : (range.start + firstUnpicked) % files.length;
  return { ...range, files: ordered, estimatedSecs, historyFiles, next,
    cursorVisitedCount: range.files.filter((file) => ordered.includes(file)).length, ...describeSelection(ordered) };
}

/** MANUAL-gate-regression-response-recipe §2 T1~T7, plus TA for a verdict that is only a draft for the card. */
export type CleanseRecipeType = 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6' | 'T7' | 'TA';
export type CleanseRecipe = { type: CleanseRecipeType; file: string; action: string; basis: string };

const RECIPE_ACTIONS: Record<CleanseRecipeType, string> = {
  T1: 'fixture·단언을 새 계약으로 고쳐 쓴다(제품 동작은 그대로)',
  T2: '제품 회귀 — 제품 동작을 고친다(시험 완화 금지)',
  T3: '규칙 문면을 규칙 원본과 맞춘다',
  T4: '시험 문면을 지금 문안으로 맞춘다(프로토콜·기본 동작은 그대로)',
  T5: '빈 환경 의존을 주입으로 없앤다(credential·경로·도구를 명시 주입)',
  T6: '간섭을 격리한다(단독 실행·임시 HOME·동시성 낮춤)',
  T7: '인프라 실패 — 재게이트하고 TA 카드로 사람에게 넘긴다',
  TA: '결과를 TA 카드로 남긴다(지우기·이동은 사람·주인 확인)',
};

export type RecipeInput = { file: string; verdict: string; reason?: string; flaky?: boolean; effectiveness?: { flake?: string };
  history?: { preexisting: number; knownEnv: number; flaky?: number } };

/** Exactly one prescription per verdict — the draft only, never a deletion. */
export function recipeFor(result: RecipeInput): CleanseRecipe {
  const reason = (result.reason ?? '').toLowerCase();
  const flaky = result.flaky === true || result.effectiveness?.flake === 'flaky';
  const history = result.history;
  // The gate ledger's flaky bucket is the same «history» the pick weighs, so a repeat-flaky file that measures
  // keep still gets the isolation prescription (T6) instead of falling through to a bare TA card.
  const historyFlaky = history?.flaky ?? 0;
  const type: CleanseRecipeType = result.verdict === 'failing'
    ? (/enospc|out of memory|cannot allocate|oomkilled|no space|pod .*(restart|terminat)|preempt/.test(reason) ? 'T7'
      : flaky ? 'T6'
        : /enoent|eacces|no llm provider|command not found|cannot find module|credential|api key|not found: |git config/.test(reason) ? 'T5'
          : /timed out|timeout|waitfor|expected text|wording|문면/.test(reason) ? 'T4'
            : /rules-contract|(^|\/)\.rules\//.test(result.file) ? 'T3'
              : /typeerror|referenceerror|is not a function|is not defined|syntaxerror/.test(reason) ? 'T2'
                : 'T1')
    : history?.knownEnv ? 'T5'
      : flaky || history?.preexisting || historyFlaky > 0 ? 'T6'
        : 'TA';
  const tail = reason.split('\n')[0]?.slice(0, 160) ?? '';
  const historyBasis = history && (history.preexisting > 0 || history.knownEnv > 0 || historyFlaky > 0)
    ? ` · gate history preexisting ${history.preexisting} · knownEnv ${history.knownEnv}`
      + `${historyFlaky > 0 ? ` · flaky ${historyFlaky}` : ''}` : '';
  return { type, file: result.file, action: RECIPE_ACTIONS[type], basis: `${result.verdict}${tail ? `: ${tail}` : ''}${historyBasis}` };
}

function pick(ctx: Context, sweep = false): number {
  const files = git(['ls-files', '*.test.ts']).split('\n').filter(Boolean).sort();
  const costs = costTable(readFileSync(join(process.cwd(), 'docs/measurements/td1-whole-gate-mechanical-2026-10-01.tsv'), 'utf8'));
  const last = lastLedgerLine(effectiveInstanceRoot());
  for (const r of last?.results ?? []) costs.set(r.file, r.secs);
  const totalCostSecs = sweep ? files.reduce((sum, file) => sum + (costs.get(file) ?? 10), 0) : 0;
  // `start` re-looks a slice on purpose; otherwise continue from the ledger cursor.
  const startAt = typeof ctx.input.start === 'number' && ctx.input.start >= 0 ? ctx.input.start : last?.next ?? 0;
  const continuing = ctx.input.start === undefined && typeof last?.sweepVisited === 'number' && last.sweepVisited < files.length && last.next === startAt && last.total === files.length;
  const remaining = continuing ? files.length - last.sweepVisited! : files.length;
  const elapsed = continuing ? last.sweepSlices ?? 0 : 0;
  const slotsLeft = Math.max(1, 28 - elapsed);
  const sweepPlan = sweep && files.length > 0 ? sweepSlice({ totalCostSecs, files, costs, start: startAt, remaining,
    slotsLeft, minBudgetSecs: continuing ? last.budgetSecs : 0 }) : undefined;
  const budgetSecs = sweepPlan?.budgetSecs
    ?? (typeof ctx.input.budgetSecs === 'number' && ctx.input.budgetSecs > 0 ? ctx.input.budgetSecs : 1800);
  const measuredLastSlice = new Set((last?.results ?? []).map((result) => result.file));
  const cursorParked = last?.next === startAt && last.selectedIndices?.every((index) => index !== startAt);
  // When a prior history-only slice left the cursor parked, force the next slice onto the cursor.
  // Suppressing only the last history winner allows two weighted files to alternate forever.
  const availableHistory = cursorParked ? new Map() : new Map([...loadGateFailWeights()].filter(([file]) => !measuredLastSlice.has(file)));
  const range = pickWithHistory(files, startAt, costs, budgetSecs, availableHistory);
  return emit({ outcome: 'ok', summary: `test-diet pick ${range.rangeLabel} of ${files.length} (≈${Math.round(range.estimatedSecs)}s)`, ...range, total: files.length, budgetSecs,
    ...(sweep ? { sweep: true, totalCostSecs, slicesNeeded: sweepPlan?.slicesNeeded, sweepElapsed: elapsed } : {}) });
}

/** One remote run: shallow clone of the mirror, one install, each file alone with its peak memory. */
function measure(ctx: Context, audit = false, effectiveness = false): number {
  const picked = audit ? [...GATE_NIGHTLY_AUDITS] : ctx.outputs.pick?.files;
  if (!Array.isArray(picked) || picked.length === 0) return emit({ outcome: 'fail', summary: 'nothing picked' });
  // CLOUD-HQ-FORMAL: no office default — the first test-run host the resource facts route (available · never the HQ).
  const host = typeof ctx.input.remote === 'string' ? ctx.input.remote : hostsFor('test-run')[0];
  if (!host) return emit({ outcome: 'fail', summary: 'no test-run host is routable (resource facts) — pass input.remote' });
  const mirror = typeof ctx.input.mirror === 'string' ? ctx.input.mirror : '~/mirror/elanous-agent.git';
  const script = [
    'set -u', 'export PATH="$HOME/.bun/bin:$PATH"',
    'T=$(mktemp -d)', 'trap \'rm -rf "$T"\' EXIT',
    `git clone -q --depth 1 "file://$(eval echo ${mirror})" "$T/repo" || exit 3`,
    // Same installs as the gate: root and apps/pwa (PWA tests import its own dependencies).
    'cd "$T/repo" && bun install --frozen-lockfile >/dev/null 2>&1 || exit 4',
    '(cd apps/pwa && bun install --frozen-lockfile >/dev/null 2>&1) || echo "WARN pwa-install-failed"',
    'echo "COMMIT $(git rev-parse HEAD)"',
    'TO=$(command -v timeout || command -v gtimeout || true)',
    'while IFS= read -r f; do',
    '  [ -n "$f" ] || continue',
    '  s=$(date +%s)',
    `  if [ -n "$TO" ]; then /usr/bin/time -l "$TO" -k 10 300 ${audit ? 'env GATE_INTEGRATION_ONLY=1 ELANOUS_NIGHTLY_AUDIT=1 ' : ''}bun run scripts/test-deterministic.ts "./$f" > "$T/out" 2> "$T/err"; else /usr/bin/time -l ${audit ? 'env GATE_INTEGRATION_ONLY=1 ELANOUS_NIGHTLY_AUDIT=1 ' : ''}bun run scripts/test-deterministic.ts "./$f" > "$T/out" 2> "$T/err"; fi`,
    '  rc=$?; e=$(( $(date +%s) - s ))',
    '  rss=$(awk \'/maximum resident set size/ {printf "%d", $1/1048576}\' "$T/err")',
    // bun test prints its summary on stderr — read both streams.
    '  pass=$(cat "$T/out" "$T/err" | grep -E -o "^ *[0-9]+ pass" | grep -E -o "[0-9]+" | tail -1); fail=$(cat "$T/out" "$T/err" | grep -E -o "^ *[0-9]+ fail" | grep -E -o "[0-9]+" | tail -1)',
    // A failing file names its first error, so an environment gap (e.g. no Java on the host) is not read as a test defect.
    '  why=""; [ "$rc" -ne 0 ] && why=$(grep -v -E "^\\s*$|^bun test|^ *[0-9]+ \\||^error: *$" "$T/err" | grep -m1 -E "Unable to|Cannot find|not found|ENOENT|EACCES|rror" | tr "\\t" " " | cut -c1-160)',
    '  printf "M\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$f" "$e" "${rss:-}" "$rc" "${pass:-}" "${fail:-}" "$why"',
    ...(effectiveness && !audit ? [
      '  runs="$rc,${pass:-},${fail:-}"',
      '  for n in 2 3; do',
      '    if [ -n "$TO" ]; then "$TO" -k 10 300 bun run scripts/test-deterministic.ts "./$f" > "$T/out" 2> "$T/err"; else bun run scripts/test-deterministic.ts "./$f" > "$T/out" 2> "$T/err"; fi',
      '    rc2=$?',
      '    pass2=$(cat "$T/out" "$T/err" | grep -E -o "^ *[0-9]+ pass" | grep -E -o "[0-9]+" | tail -1); fail2=$(cat "$T/out" "$T/err" | grep -E -o "^ *[0-9]+ fail" | grep -E -o "[0-9]+" | tail -1)',
      '    runs="$runs;$rc2,${pass2:-},${fail2:-}"',
      '  done',
      '  stable=1; oldIFS=$IFS; IFS=";"',
      '  for entry in $runs; do',
      '    status=${entry%%,*}; counts=${entry#*,}; passing=${counts%%,*}; failing=${counts#*,}',
      '    [ "$status" = 0 ] && [ "${passing:-0}" -gt 0 ] && [ "${failing:-0}" -eq 0 ] || stable=0',
      '  done',
      '  IFS=$oldIFS',
      '  mutation="n/a"',
      '  if [ "$stable" -eq 1 ]; then mutation=$(bun scripts/test-diet/effectiveness.ts "$f" stable 2> "$T/mutation-err") || { cat "$T/mutation-err" >&2; exit 5; }; fi',
      '  e=$(( $(date +%s) - s ))',
      '  printf "E\\t%s\\t%s\\t%s\\t%s\\n" "$f" "$runs" "$mutation" "$e"',
    ] : []),
    "done <<'TEST_DIET_FILES'", ...picked, 'TEST_DIET_FILES',
  ].join('\n');
  const run = spawnSync('ssh', ['-o', 'BatchMode=yes', host, 'bash', '-s'], { input: `${script}\n`, encoding: 'utf8', timeout: 4 * 3600_000, maxBuffer: 16 * 1024 * 1024 });
  const remoteError = run.status !== 0 ? `remote measure failed (rc=${run.status ?? 'no exit'}): ${String(run.error ?? run.stderr ?? '').trim().slice(0, 200)}` : undefined;
  if (!audit && remoteError && !String(run.stdout).includes('\nM\t')) return emit({ outcome: 'error', summary: remoteError });
  const commit = /^COMMIT (\w+)/m.exec(String(run.stdout))?.[1] ?? '?';
  const measurements: Measurement[] = String(run.stdout).split('\n').filter((l) => l.startsWith('M\t')).map((l) => {
    const [, file, secs, rss, rc, pass, fail, why] = l.split('\t');
    const num = (v: string | undefined) => (v === undefined || v === '' ? null : Number(v));
    return { file: file!, secs: Number(secs), rssMb: num(rss), rc: num(rc), pass: num(pass), fail: num(fail), ...(why ? { reason: why } : {}) };
  });
  if (effectiveness && !audit) {
    const effects = new Map(String(run.stdout).split('\n').filter((l) => l.startsWith('E\t')).map((l) => {
      const [, file, raw, mutation, secs] = l.split('\t');
      const runs: TestRun[] = (raw ?? '').split(';').map((entry) => {
        const [rc, pass, fail] = entry.split(',');
        const num = (value: string | undefined) => value === undefined || value === '' ? null : Number(value);
        return { rc: num(rc), pass: num(pass), fail: num(fail) };
      });
      return [file!, { flake: flakeVerdict(runs), mutation: (['caught', 'survived', 'n/a'].includes(mutation ?? '') ? mutation : 'n/a') as Mutation, secs: Number(secs) }] as const;
    }));
    for (const measurement of measurements) {
      const effect = effects.get(measurement.file);
      if (!effect) continue;
      measurement.effectiveness = { flake: effect.flake, mutation: effect.flake === 'stable' ? effect.mutation : 'n/a' };
      try {
        measurement.effectiveness.fixedCounts = fixedCountAssertions(measurement.file, process.cwd()).length;
      } catch (error) {
        debug.log('test-diet.effectiveness', 'fixed-count-unreadable', {
          file: measurement.file, reason: error instanceof Error ? error.message : String(error),
        });
      }
      try {
        measurement.effectiveness.unreachable = unreachableImports(measurement.file, process.cwd()).length;
      } catch (error) {
        debug.log('test-diet.effectiveness', 'unreachable-unreadable', {
          file: measurement.file, reason: error instanceof Error ? error.message : String(error),
        });
      }
      debug.log('test-diet.effectiveness', 'judged', { file: measurement.file, ...measurement.effectiveness, secs: effect.secs });
    }
  }
  const complete = measurements.length === picked.length && picked.every((file) => measurements.some((m) => m.file === file));
  const summary = remoteError ?? (effectiveness && measurements.some((m) => !m.effectiveness)
    ? `effectiveness missing for ${measurements.filter((m) => !m.effectiveness).length} file(s)`
    : `measured ${measurements.length}/${picked.length} on ${host} at ${commit.slice(0, 9)}`);
  return emit({ outcome: audit ? complete && !remoteError ? 'ok' : 'error' : effectiveness && (remoteError || measurements.some((m) => !m.effectiveness)) ? 'error' : measurements.length ? 'ok' : 'error',
    summary, host, commit, measurements, ...(remoteError ? { remoteError } : {}) });
}

function recordNightlyAudit(ctx: Context): number {
  const m = ctx.outputs.audit;
  const raw = Array.isArray(m?.measurements) ? m.measurements : [];
  const measured = new Map<string, Measurement>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !('file' in item) || typeof item.file !== 'string' || !GATE_NIGHTLY_AUDITS.includes(item.file)) continue;
    const x = item as Partial<Measurement>;
    if (measured.has(item.file) || typeof x.secs !== 'number' || !Number.isFinite(x.secs)
      || (x.rssMb !== null && (typeof x.rssMb !== 'number' || !Number.isFinite(x.rssMb)))
      || (x.rc !== null && (typeof x.rc !== 'number' || !Number.isInteger(x.rc)))
      || (x.pass !== null && (typeof x.pass !== 'number' || !Number.isInteger(x.pass)))
      || (x.fail !== null && (typeof x.fail !== 'number' || !Number.isInteger(x.fail)))) continue;
    measured.set(item.file, x as Measurement);
  }
  const error = typeof m?.remoteError === 'string' ? m.remoteError
    : m?.outcome === 'error' || m?.outcome === 'fail' || !m
      ? typeof m?.summary === 'string' ? m.summary : 'audit execution produced no result' : undefined;
  const results = GATE_NIGHTLY_AUDITS.map((file, index) => {
    const found = measured.get(file);
    const measurement: Measurement = found ?? { file, secs: 0, rssMb: null, rc: null, pass: null, fail: null,
      reason: `not measured: ${typeof m?.summary === 'string' ? m.summary : error ?? 'audit result missing'}` };
    // Even a complete set of file outputs cannot prove a clean audit when the remote process failed afterward.
    return judge(error && measured.size === GATE_NIGHTLY_AUDITS.length && index === 0 && found
      ? { ...found, rc: found.rc === 0 ? null : found.rc, reason: `${error}${found.reason ? `; ${found.reason}` : ''}` } : measurement, 1);
  });
  const line = { at: new Date().toISOString(), range: 'nightly-audit', start: 0, end: results.length - 1,
    next: 0, total: results.length, commit: String(m?.commit ?? '?'), budgetSecs: 0, ...(error ? { error } : {}), results };
  const root = effectiveInstanceRoot();
  const path = nightlyAuditLedgerPath(root);
  mkdirSync(join(root, 'test-diet'), { recursive: true });
  appendFileSync(path, `${JSON.stringify(line)}\n`);
  const card = writeCardDraft(root, line);
  const failing = results.filter((r) => r.verdict === 'failing').length;
  debug.log('test-diet', 'nightly-audit-recorded', { files: results.length, failing, card: card !== null });
  return emit({ outcome: failing ? 'fail' : 'ok', summary: `nightly audit ${results.length} · failing ${failing}${card ? ' · card draft' : ''}`, failing, ledger: path, ...(card ? { card } : {}) });
}

/** The pick's own gate-history snapshot — `record` reads the files `pick` actually selected from, never a fresh
 * ledger query, so the prescription and the ledger line keep the same basis even if the gate ledger changed
 * between the two graph steps. */
function pickHistoryFiles(p: Record<string, unknown> | null): GateFailWeight[] {
  const raw = p?.historyFiles;
  if (!Array.isArray(raw)) return [];
  const files: GateFailWeight[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue;
    const x = entry as GateFailWeight;
    if (typeof x.file !== 'string' || typeof x.weight !== 'number' || !Number.isFinite(x.weight)
      || typeof x.preexisting !== 'number' || typeof x.knownEnv !== 'number' || typeof x.flaky !== 'number') continue;
    files.push({ file: x.file, weight: x.weight, preexisting: x.preexisting, knownEnv: x.knownEnv, flaky: x.flaky });
  }
  return files;
}

export function record(ctx: Context, deps: { createStore?: (root: string) => Pick<CardStore, 'createCard' | 'appendSection' | 'close'>; td1?: ReadonlyMap<string, Td1Disposition> } = {}): number {
  const p = ctx.outputs.pick;
  const m = ctx.outputs.measure;
  const measurements = (m?.measurements ?? []) as Measurement[];
  if (!p || measurements.length === 0) return emit({ outcome: 'fail', summary: 'nothing measured' });
  const td1 = deps.td1 ?? td1Dispositions(readFileSync(join(process.cwd(), 'docs/measurements/td1-top200-content-review-2026-10-01.tsv'), 'utf8'));
  const results = measurements.map((x) => propose(judge(x, git(['log', '--since=90.days', '--format=%s', '--', x.file]).split('\n').filter((s) => /^fix\b/i.test(s)).length), td1));
  const previous = p.sweep === true ? lastLedgerLine(effectiveInstanceRoot()) : null;
  const continuing = typeof previous?.sweepVisited === 'number' && previous.sweepVisited < Number(p.total)
    && previous.next === Number(p.start) && previous.total === Number(p.total);
  const visited = p.sweep === true ? Math.min(Number(p.total), (continuing ? previous.sweepVisited! : 0) + Number(p.cursorVisitedCount ?? results.length)) : undefined;
  const sweepCostSecs = p.sweep === true ? (continuing ? previous.sweepCostSecs ?? 0 : 0) + Number(p.estimatedSecs) : undefined;
  const sweepSlices = p.sweep === true ? Number(p.sweepElapsed ?? (continuing ? previous.sweepSlices ?? 0 : 0)) + 1 : undefined;
  const root = effectiveInstanceRoot();
  const historyFiles = pickHistoryFiles(p);
  const weights = new Map(historyFiles.map((entry) => [entry.file, entry]));
  const historyFailures = results.map((result) => weights.get(result.file))
    .filter((entry): entry is GateFailWeight => entry !== undefined);
  const slicePreexisting = historyFailures.reduce((sum, entry) => sum + entry.preexisting, 0);
  const slicePreexistingKnownEnv = historyFailures.reduce((sum, entry) => sum + entry.knownEnv, 0);
  // Metric (boundary ③): each ledger line carries its slice's preexisting ⊕ knownEnv totals AND their delta
  // against the previous slice line, so «판마다 이월» is readable row by row — even on a zero line.
  const previousHistory = (lastLedgerLine(root) as { gateHistory?: { preexisting?: number; knownEnv?: number } } | null)?.gateHistory;
  const history = {
    preexisting: slicePreexisting,
    knownEnv: slicePreexistingKnownEnv,
    total: slicePreexisting + slicePreexistingKnownEnv,
    files: historyFailures.map((entry) => entry.file),
    deltaPreexisting: slicePreexisting - Number(previousHistory?.preexisting ?? 0),
    deltaKnownEnv: slicePreexistingKnownEnv - Number(previousHistory?.knownEnv ?? 0),
  };
  const selectedFiles = Array.isArray(p.files) ? p.files.filter((file): file is string => typeof file === 'string') : results.map((result) => result.file);
  const selectedIndices = Array.isArray(p.selectedIndices) && p.selectedIndices.every((index) => typeof index === 'number')
    ? p.selectedIndices as number[] : [];
  const line = {
    // start/end/next are cursor coordinates; range + selectedIndices describe the exact weighted selection.
    at: new Date().toISOString(), range: typeof p.rangeLabel === 'string' ? p.rangeLabel : `#${p.start}~#${p.end}`,
    start: Number(p.start), end: Number(p.end), next: Number(p.next), total: Number(p.total), selectedFiles, selectedIndices,
    commit: String(m?.commit ?? '?'), budgetSecs: Number(p.budgetSecs), results, ...(visited === undefined ? {} : { sweepVisited: visited, sweepCostSecs, sweepSlices }),
    gateHistory: { preexisting: history.preexisting, knownEnv: history.knownEnv, total: history.total,
      deltaPreexisting: history.deltaPreexisting, deltaKnownEnv: history.deltaKnownEnv },
  };
  appendLedger(root, line);
  const card = writeCardDraft(root, line);
  const recipes = new Map(results.map((result) => {
    const entry = weights.get(result.file);
    return [result.file, recipeFor(entry ? { ...result, history: entry } : result)] as const;
  }));
  const recipeCounts: Record<string, number> = {};
  for (const recipe of recipes.values()) recipeCounts[recipe.type] = (recipeCounts[recipe.type] ?? 0) + 1;
  const proposals: Record<string, number> = {};
  for (const result of results) {
    if (td1.get(result.file)?.disposition === 'keep' && result.verdict === 'keep' && !result.proposal) continue;
    const recipe = recipes.get(result.file)!;
    const historyEntry = weights.get(result.file);
    // YAML이 약속한 «판정마다 처방 카드 초안 하나» — 제안·실패·이력이 없는 keep 판정도 카드를 건너뛰지 않는다.
    const proposal = result.proposal ?? (result.verdict === 'failing' ? 'failing' : historyEntry !== undefined ? `gate-history:${recipe.type}` : `verdict:${recipe.type}`);
    proposals[proposal] = (proposals[proposal] ?? 0) + 1;
    let store: Pick<CardStore, 'createCard' | 'appendSection' | 'close'> | undefined;
    try {
      store = deps.createStore?.(root) ?? new CardStore(root);
      const task = store.createCard({ goalId: `test-diet:${result.file}:${proposal}`, title: `시험 다이어트 제안 — ${result.file} · ${proposal} · ${recipe.type}` });
      const observation = { proposal: result.proposal, recipe, basis: result.basis, guards: td1.get(result.file)?.guards ?? '',
        secs: result.secs, rssMb: result.rssMb, caught90: result.caught90, range: line.range, ...(result.effectiveness ? { effectiveness: result.effectiveness } : {}) };
      const fingerprint = createHash('sha256').update(JSON.stringify(observation)).digest('hex');
      const key = `test-diet:${line.commit}:${fingerprint}`;
      if (!task.sections.some((section) => section.key === key)) store.appendSection(task.id, {
        key, owner: 'test-diet', content: JSON.stringify({ ...observation, at: line.at }),
      });
    } catch (error) {
      console.warn(`test-diet card failed: ${result.file}: ${String(error)}`);
      debug.log('test-diet', 'card-failed', { file: result.file });
    } finally {
      try { store?.close(); } catch (error) {
        console.warn(`test-diet card close failed: ${result.file}: ${String(error)}`);
        debug.log('test-diet', 'card-failed', { file: result.file });
      }
    }
  }
  if (p.sweep === true) {
    const etaDays = visited === Number(p.total) ? 0 : p.slicesNeeded !== undefined
      ? Math.ceil((Number(p.slicesNeeded) - 1) / 4)
      : Math.ceil(Math.max(0, Number(p.totalCostSecs) - (sweepCostSecs ?? 0)) / Number(p.budgetSecs) / 4);
    debug.log('test-diet.sweep', 'slice', { start: line.start, end: line.end, total: line.total, etaDays });
  }
  debug.log('test-diet', 'proposed', { range: line.range, proposals });
  const counts = { keep: results.filter((r) => r.verdict === 'keep').length, review: results.filter((r) => r.verdict === 'review').length, failing: results.filter((r) => r.verdict === 'failing').length };
  debug.log('test-diet', 'prescriptions', { range: line.range, recipes: recipeCounts, preexisting: history.preexisting, knownEnv: history.knownEnv });
  debug.log('test-diet', 'recorded', { range: line.range, ...counts, card: card !== null });
  return emit({ outcome: 'ok', summary: `test-diet ${line.range} · keep ${counts.keep} · review ${counts.review} · failing ${counts.failing}${card ? ' · card draft' : ''}`, range: line.range, ...counts, ...(card ? { card } : {}), recipes: recipeCounts, history });
}

export function mainFailures(ctx: Context, deps: { root?: string; checkout?: string; runFile?: (file: string, cwd: string) => MainFailureResult; now?: Date } = {}): number {
  const selected = mainFailureFiles(ctx.input.files);
  const root = deps.root ?? effectiveInstanceRoot();
  const guarded = process.env.NODE_ENV === 'test' || !!process.env.ELANOUS_TEST_HOME;
  const directory = deps.checkout || guarded ? undefined : mkdtempSync(join(tmpdir(), 'test-diet-main-'));
  try {
    let checkout = deps.checkout ?? directory ?? '';
    let commit: string;
    if (guarded) {
      // No clone, install, test subprocess or harness dispatch in the test universe.
      const at = deps.now ?? new Date();
      const ledger = join(root, 'test-diet', 'main-failures', `${at.toISOString().slice(0, 10)}-guard.json`);
      mkdirSync(join(root, 'test-diet', 'main-failures'), { recursive: true });
      writeFileSync(ledger, JSON.stringify({ at: at.toISOString(), selected, measured: false, reason: 'test environment', owner: 'TC', mode: 'shadow' }) + '\n');
      return emit({ outcome: 'ok', summary: 'main failures record only: test environment (not measured)', ledger, selected, measured: false });
    } else if (deps.checkout) {
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' });
      if (head.status !== 0) throw new Error(`main checkout unreadable: ${checkout}`);
      commit = head.stdout.trim();
    } else {
      const source = process.cwd();
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--single-branch', '--branch', 'main', source, checkout], { encoding: 'utf8', timeout: 120_000 });
      if (clone.status !== 0) return emit({ outcome: 'error', summary: `main checkout failed: ${clone.stderr || clone.error}` });
      commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
      const install = spawnSync('bun', ['install', '--frozen-lockfile'], { cwd: checkout, encoding: 'utf8', timeout: 300_000, maxBuffer: 1024 * 1024 });
      if (install.status !== 0) return emit({ outcome: 'error', summary: `main install failed: ${install.stderr || install.error}` });
    }
    const runFile = deps.runFile ?? ((file: string, cwd: string): MainFailureResult => {
      if (!existsSync(join(cwd, file))) return { file, rc: null, stdout: '', stderr: 'test file not present on main' };
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !isCredentialKey(key)));
      const child = spawnSync('bun', ['run', 'test:deterministic', file], {
        cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 4 * 1024 * 1024,
        env: { ...env, NODE_ENV: 'test', ELANOUS_STATE_DIR: join(root, 'test-diet', 'isolated-test-state') },
      });
      return { file, rc: child.status, stdout: child.stdout ?? '', stderr: child.stderr ?? String(child.error ?? ''), timedOut: (child.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' };
    });
    const results = selected.map((file) => runFile(file, checkout));
    const day = writeMainFailureDay(root, selected, results, commit, deps.now);
    debug.log('test-diet.main-failures', 'recorded', { selected: selected.length, failingFiles: day.failingFiles, delta: day.delta, guarded });
    return emit({ outcome: 'ok', summary: `main failures ${day.failingFiles}/${selected.length} · delta ${day.delta ?? 'n/a'} · shadow TC`, ledger: join(root, 'test-diet', 'main-failures', `${day.date}.json`), ...day });
  } finally { if (directory) rmSync(directory, { recursive: true, force: true }); }
}

function status(root: string, options: { json?: boolean; days?: number } = {}): number {
  const path = ledgerPath(root);
  const ledger = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (!ledger.trim()) {
    if (options.json) console.log(JSON.stringify({ error: '원장 없음 — 한 번도 안 돌았다' }));
    else console.log('원장 없음 — 한 번도 안 돌았다');
    return 1;
  }
  const latest = new Map<string, LedgerLine>();
  for (const raw of ledger.split('\n').filter(Boolean)) {
    const line = JSON.parse(raw) as LedgerLine;
    const date = new Date(new Date(line.at).getTime() + 9 * 3600_000).toISOString().slice(0, 10);
    if (!latest.has(date) || latest.get(date)!.at <= line.at) latest.set(date, line);
  }
  const days = options.days ?? 3;
  const dates = [...latest.keys()].sort().reverse().slice(0, days);
  let consecutive = 0;
  for (const date of [...latest.keys()].sort().reverse()) {
    const expected = new Date(Date.parse(`${dates[0]}T00:00:00Z`) - consecutive * 86_400_000).toISOString().slice(0, 10);
    if (date !== expected) break;
    consecutive++;
  }
  const rows = dates.map((date) => {
    const line = latest.get(date)!;
    return { date, range: line.range, measured: line.results.length, total: line.total,
      keep: line.results.filter((r) => r.verdict === 'keep').length,
      review: line.results.filter((r) => r.verdict === 'review').length,
      failing: line.results.filter((r) => r.verdict === 'failing').length,
      proposals: line.results.filter((r) => r.proposal != null).length };
  });
  if (options.json) console.log(JSON.stringify({ rows, consecutive, days }));
  else {
    for (const row of rows) console.log(`${row.date} · ${row.range} · ${row.measured}/${row.total} · keep ${row.keep}/review ${row.review}/failing ${row.failing} · 제안 ${row.proposals}`);
    console.log(`연속 산출: ${consecutive}일 (기준 ${days})`);
  }
  return 0;
}

if (import.meta.main) {
  const step = process.argv[2];
  try {
    if (step === 'status') {
      const args = process.argv.slice(3);
      const daysAt = args.indexOf('--days');
      const days = daysAt < 0 ? 3 : Number(args[daysAt + 1]);
      if (!Number.isSafeInteger(days) || days < 1) throw new Error('--days needs a positive integer');
      process.exitCode = status(effectiveInstanceRoot(), { json: args.includes('--json'), days });
    } else {
      const ctx = context();
      const flags = process.argv.slice(3);
      process.exitCode = step === 'pick' ? pick(ctx, flags.includes('--sweep')) : step === 'measure' ? measure(ctx, false, flags.includes('--effectiveness')) : step === 'audit' ? measure(ctx, true)
        : step === 'main-failures' ? mainFailures(ctx)
        : step === 'record' ? (ctx.graphId === 'nightly-audit' || Object.hasOwn(ctx.outputs, 'audit') ? recordNightlyAudit(ctx) : record(ctx)) : emit({ outcome: 'error', summary: `unknown step: ${step}` });
    }
  } catch (error) {
    process.exitCode = emit({ outcome: 'error', summary: error instanceof Error ? error.message : String(error) });
  }
}
