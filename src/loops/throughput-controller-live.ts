import { readMainLandings } from '../fed-state/main-landings.js';
import { liveStewardCaps } from '../steward/live-caps.js';
// THROUGHPUT-CONTROLLER live probes and actuators (see throughput-controller.ts for the SCQA and the three faces).
// Every probe reads an existing ledger once and fails open to null («?» — never zero):
//   lands/h          git log origin/main --first-parent — every landing path, not only the graph
//   cells · greens   checklist listChecklist(version in play) — green/h = cells turned green in the last hour
//   judge-ready      green-triage bucket (a) — merged PR ⊕ same-head PREGATE-GREEN lane (the `green-triage` command)
//   land             {stateRoot}/land-graph/last-tick.json ⊕ ledger.jsonl (landed/h · refusals · waits · tick spacing)
//   slots · authors  config land.graph.{slots, authors} (the land graph's own config)
//   open PRs         one `gh pr list --json number,headRefOid,author,files,isDraft,updatedAt`
//   fresh supply     PR-ZOMBIE-AGING (kit/pr-aging · graphs/policies/pr-aging.yaml): awaiting-pregate counts only non-draft PRs
//                    whose head moved within supply.fresh_head_max_days (head commit time, local git · else updatedAt)
//   receipts         seat-state/RES/evidence/PREGATE-GREEN/*/receipt.json written in the last 2 h (tsc step exit)
//   hands · frozen   hand pool (free = idle without a cell) · hand-raise ladder open ✋ ≥ FROZEN_MIN
//   judgesIdle       judge seats whose els panes are all idle (IDLE-WITH-WORK-WAKE-ELS: the green batch becomes a request)
// Actuators: one msg-store card per action (from OP, kind info · kind request ⊕ a door knock when the action asks) · dedupe ledger {stateRoot}/loops/throughput-controller.jsonl
// · the board line seat-state/OP/pulse/THROUGHPUT-NOW.md.
import { spawn, spawnSync } from 'node:child_process';
import { resolveCliBin } from '../storage/cli-bin.js';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { evidencePrRefs } from '../release-loop/green-triage.js';
import { readLedgerIndex } from '../land-graph/land-graph.js';
import { readHolds } from '../hold-ledger/hold-ledger.js';
import { namedByHold } from '../judge-butler/body.js';
import { ageMin, HOUR_MS, inWindow } from '../kit/kpi/index.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { countGreenTransitions } from './greens-flow.js';
import { boardLine, classifyCellLinkBoardScope, classifyRepairOwner, classifyVerdictDecision, decideThroughput, evaluateJudgeCandidateVerdicts, executeThroughput, FROZEN_MIN, LEVERS, renderThroughputBlock,
  type CellLinkBoardInput, type CellLinkBoardScope, type CellLinkBoardScopeInput, type CellLinkPrMeta, type CellLinkSourceError, type CellLinkSweepRecord,
  type JudgeVerdictLedgerState, type JudgeVerdictRecord, type ThroughputActuators, type ThroughputSnapshot, type TpOpenPr, type TpReceipt, type TpRefusal } from './throughput-controller.js';
import { hostsFor } from '../kit/resource-facts/index.js';
import { liveLandSlots, liveThroughputTargets } from '../kit/stage-slots/live.js';
import { headCommitTimes, livePrAgingPolicy, splitSupply } from '../kit/pr-aging/index.js';
import { pregateLaneDir, scanRecentPregateReceipts } from '../kit/receipt/index.js';
import { readOpenPrSnapshotFile } from '../kit/gh-governor/open-pr-snapshot.js';
import { snapshotTargetOf } from '../kit/work-pull/autopark-live.js';
import { liveGhTargetDeps, resolveGhTarget } from '../steward/space/sources.js';
import { UNBOUNDED, type StepBudget } from './step-budget.js';

const HOUR = HOUR_MS;
const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/gu, ' ').slice(0, 80);
// 출처: OPS-RULES §착지 가속 · memory local-hosts-before-paid-vm — local first, paid VMs only on overflow.
// RESOURCE-FACTS-FROM-LEDGER: the pregate hosts come from the world registry (an unhealthy/reserved host drops out).
export const pregateHosts = (probe?: NonNullable<Parameters<typeof hostsFor>[1]>['probe']): string[] => hostsFor('pregate', { probe });
const SENT_WINDOW_MS = 6 * HOUR;

export interface TpRoots { stateRoot: string; seatState: string }

export const throughputLedgerPath = (stateRoot: string) => join(stateRoot, 'loops', 'throughput-controller.jsonl');

export const judgeVerdictLedgerPath = (stateRoot: string) => join(stateRoot, 'judge-verdicts', 'ledger.jsonl');

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function normalizeRemainingList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) return [raw.trim()];
  return [];
}

function extractSingleVerdict(
  entry: Record<string, unknown>,
  defaults: { version: string | null; recordedAt: string | null; source: string },
): JudgeVerdictRecord | null {
  const cell = strOrNull(entry.id ?? entry.cell);
  const rawDecision = entry.decision ?? entry.judgment ?? entry.verdict;
  if (!cell || rawDecision === undefined || rawDecision === null) return null;
  const repairOwnerRaw = strOrNull(entry.repair_owner ?? entry.repairOwner ?? entry.owner_repair);
  const { owner: repairOwner } = classifyRepairOwner(repairOwnerRaw);
  const remaining = normalizeRemainingList(entry.remaining ?? entry.remaining_items ?? entry.basis);
  return {
    version: strOrNull(entry.version) ?? defaults.version,
    cell,
    head: strOrNull(entry.head ?? entry.pr_head ?? entry.prHead),
    decision: classifyVerdictDecision(rawDecision),
    remaining,
    repairOwner,
    repairOwnerRaw,
    recordedAt: strOrNull(entry.recorded_at ?? entry.recordedAt ?? entry.at) ?? defaults.recordedAt,
    source: defaults.source,
  };
}

/** Parse a JUD verdict JSON document (cells[], cell_corrections[], or single row) into normalized records. */
export function parseJudgeVerdictPayload(raw: unknown, source: string): JudgeVerdictRecord[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const doc = raw as Record<string, unknown>;
  const defaults = {
    version: strOrNull(doc.version),
    recordedAt: strOrNull(doc.recorded_at ?? doc.recordedAt ?? doc.at ?? doc.deadline_kst),
    source,
  };
  const out: JudgeVerdictRecord[] = [];
  for (const listKey of ['cells', 'cell_corrections'] as const) {
    const list = doc[listKey];
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const rec = extractSingleVerdict(row as Record<string, unknown>, defaults);
      if (rec) out.push(rec);
    }
  }
  if (out.length === 0) {
    const single = extractSingleVerdict(doc, defaults);
    if (single) out.push(single);
  }
  return out;
}

/**
 * PULSE-LEVER-RESPECTS-VERDICT: read JUD verdicts from `{seatState}/JUD/evidence/<YYYYMMDD>/*.json`
 * and `{stateRoot}/judge-verdicts/ledger.jsonl`. Fail-closed: any read/parse error returns `read-error`;
 * no files returns `absent` (never assumed signable).
 */
export function readJudgeVerdictLedger(roots: TpRoots): {
  readonly status: 'loaded' | 'absent' | 'read-error';
  readonly records: readonly JudgeVerdictRecord[];
  readonly error?: string;
} {
  const records: JudgeVerdictRecord[] = [];
  let sourcesFound = 0;

  const evidenceDir = join(roots.seatState, 'JUD', 'evidence');
  if (existsSync(evidenceDir)) {
    let entries: string[];
    try {
      entries = readdirSync(evidenceDir);
    } catch (e) {
      return { status: 'read-error', records: [], error: `JUD/evidence: ${short(e)}` };
    }
    const datedDirs = entries.filter(name => /^\d{8}$/u.test(name)).sort().slice(-14);
    for (const day of datedDirs) {
      const dayPath = join(evidenceDir, day);
      let files: string[];
      try {
        files = readdirSync(dayPath)
          .filter(name => name.endsWith('.json') && !name.endsWith('.DRAFT.json'))
          .sort();
      } catch (e) {
        return { status: 'read-error', records: [], error: `JUD/evidence/${day}: ${short(e)}` };
      }
      for (const file of files) {
        sourcesFound += 1;
        const full = join(dayPath, file);
        try {
          const parsed = JSON.parse(readFileSync(full, 'utf8')) as unknown;
          records.push(...parseJudgeVerdictPayload(parsed, full));
        } catch (e) {
          return { status: 'read-error', records: [], error: `${file}: ${short(e)}` };
        }
      }
    }
  }

  const ledgerFile = judgeVerdictLedgerPath(roots.stateRoot);
  if (existsSync(ledgerFile)) {
    sourcesFound += 1;
    let rawText: string;
    try {
      rawText = readFileSync(ledgerFile, 'utf8');
    } catch (e) {
      return { status: 'read-error', records: [], error: `judge-verdicts/ledger.jsonl: ${short(e)}` };
    }
    for (const line of rawText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        records.push(...parseJudgeVerdictPayload(parsed, ledgerFile));
      } catch (e) {
        return { status: 'read-error', records: [], error: `judge-verdicts/ledger.jsonl: ${short(e)}` };
      }
    }
  }

  if (sourcesFound === 0) return { status: 'absent', records: [] };
  return { status: 'loaded', records };
}

/** Earliest timestamp of each key's successful card-send ledger row, without an age window. */
export function throughputFirstSentAt(stateRoot: string): Map<string, number> {
  const first = new Map<string, number>();
  for (const row of readJsonl<{ at?: string; key?: string; mail?: unknown }>(throughputLedgerPath(stateRoot))) {
    if (typeof row.key !== 'string' || !Array.isArray(row.mail)) continue;
    const at = Date.parse(row.at ?? '');
    if (!Number.isFinite(at)) continue;
    const previous = first.get(row.key);
    if (previous === undefined || at < previous) first.set(row.key, at);
  }
  return first;
}

export const throughputNowPath = (seatState: string) => join(seatState, 'OP', 'pulse', 'THROUGHPUT-NOW.md');

type LandRow = { at?: string; pr?: number; head?: string; event?: string; action?: string; cls?: string; synthetic?: boolean; autoMerge?: boolean; result?: string };

function readJsonl<T>(path: string): T[] {
  try { return readFileSync(path, 'utf8').split('\n').flatMap(l => { if (!l.trim()) return []; try { return [JSON.parse(l) as T]; } catch { return []; } }); } catch { return []; }
}

function landConfig(): { slots: number | null; authors: Record<string, string> } {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getElanousConfigDirOverride } = require('../elanous-config-dir.js') as typeof import('../elanous-config-dir.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { userConfigPath } = require('../user-config.js') as typeof import('../user-config.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const path = getElanousConfigDirOverride() ? join(effectiveInstanceRoot(), 'config.json') : userConfigPath();
    const g = (JSON.parse(readFileSync(path, 'utf8')) as { land?: { graph?: { slots?: unknown; authors?: unknown } } }).land?.graph ?? {};
    // Same default as defaultLandDeps: single-flight when unset.
    return { slots: typeof g.slots === 'number' && g.slots > 0 ? g.slots : 1, authors: g.authors && typeof g.authors === 'object' ? g.authors as Record<string, string> : {} };
  } catch { return { slots: null, authors: {} }; }
}

/** LAND-TICK-CEILING: last-tick.json `phases` → { name, min } of the longest phase (null when the tick predates phases). */
export function longestPhaseOf(p: { longest?: string; decideMs?: number; landMs?: number; finisherMs?: number; postMs?: number } | undefined): { name: string; min: number } | null {
  if (!p || typeof p.longest !== 'string') return null;
  const ms = (p as Record<string, unknown>)[`${p.longest}Ms`];
  return typeof ms === 'number' && Number.isFinite(ms) ? { name: p.longest, min: Math.round(ms / 6000) / 10 } : null;
}

/** Current conflict decisions for open PR heads; missing or corrupt ledger is unknown, not zero. */
export function readConflictBacklog(stateRoot: string, openHeads: ReadonlyMap<number, string> | null): number | null {
  if (!openHeads) return null;
  try {
    const latest = new Map<number, LandRow>();
    for (const line of readFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as LandRow;
      if (!row.synthetic && row.event === 'decision' && typeof row.pr === 'number' && openHeads.get(row.pr) === row.head) latest.set(row.pr, row);
    }
    return [...latest.values()].filter(row => row.action === 'skip' && row.cls === 'merge-conflict').length;
  } catch { return null; }
}

/** Land-graph readings from its ledger: graph lands/h · churn refusals (2 h) · PRs waiting for a receipt · tick spacing. */
export function readLandLedger(
  stateRoot: string, nowMs: number, openHeads: ReadonlyMap<number, string> | null, allOpenHeads = openHeads,
): {
  graphLands: number; churn: Array<{ pr: number; cls: string; at: string }>; awaiting: Array<{ pr: number; sinceMin: number }> | null; avgTickMin: number | null;
  conflictBacklog: number | null; readFailed: boolean;
} {
  let data: LandRow[];
  let readFailed = false;
  try { data = readLedgerIndex(stateRoot).rows(false); } catch { data = []; readFailed = true; }
  const rows = data.filter(r => r && !r.synthetic && typeof r.pr === 'number' && typeof r.at === 'string');
  const t = (r: LandRow) => Date.parse(r.at!);
  const graphLands = rows.filter(r => r.event === 'landed' && inWindow(r.at, nowMs, HOUR)).length;
  // ④ LAND-SMART-MERGE-NOT-REFUSE: a refusal handed to smart-merge is not churn · a smart-merge semantic conflict is (as merge-conflict).
  const churn = rows.filter(r => inWindow(r.at, nowMs, 2 * HOUR) && ((r.event === 'refused' && r.cls && (!r.autoMerge || !rows.some(x => x.event === 'smart-merge' && x.pr === r.pr && x.head === r.head))) || (r.event === 'smart-merge' && r.result === 'semantic-conflict')))
    .map(r => ({ pr: r.pr!, cls: r.event === 'smart-merge' ? 'merge-conflict' : r.cls!, at: r.at! }));
  let awaiting: Array<{ pr: number; sinceMin: number }> | null = null;
  if (openHeads) {
    awaiting = [];
    for (const [pr, head] of openHeads) {
      const mine = rows.filter(r => r.pr === pr && r.head === head && r.event === 'decision');
      const last = mine[mine.length - 1];
      if (!last || !(last.cls === 'no-receipt' || last.cls === 'stale-head')) continue;
      const first = mine.find(r => r.cls === 'no-receipt' || r.cls === 'stale-head')!;
      awaiting.push({ pr, sinceMin: ageMin(first.at, nowMs) ?? 0 });
    }
  }
  // Tick spacing: rows of one tick share its start time — the median gap between distinct tick times in 2 h.
  const ticks = [...new Set(rows.filter(r => inWindow(r.at, nowMs, 2 * HOUR)).map(t))].sort((a, b) => a - b);
  const gaps = ticks.slice(1).map((x, i) => (x - ticks[i]!) / 60_000).sort((a, b) => a - b);
  const avgTickMin = gaps.length ? Math.round(gaps[Math.floor(gaps.length / 2)]! * 10) / 10 : null;
  // Take the latest status decision per PR, including terminal rows that supersede a skip.
  const latest = new Map<number, LandRow>();
  for (const row of rows) {
    if (row.event === 'decision' || row.event === 'refused' || row.event === 'landed') latest.set(row.pr!, row);
  }
  let conflictBacklog: number | null = null;
  if (allOpenHeads && !readFailed) {
    conflictBacklog = 0;
    for (const [pr, row] of latest) {
      if (row.head && allOpenHeads.get(pr) === row.head
          && row.event === 'decision' && row.action === 'skip' && row.cls === 'merge-conflict') conflictBacklog++;
    }
  }
  return { graphLands, churn, awaiting, avgTickMin, conflictBacklog, readFailed };
}

function gitStdout(cwd: string, args: string[], timeout = 30_000): string | null {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 }); // Source: one log read per probe.
  return r.status === 0 ? r.stdout : null;
}

function gitLines(cwd: string, args: string[], timeout = 30_000): string[] | null {
  const out = gitStdout(cwd, args, timeout);
  return out === null ? null : out.split('\n');
}

export function readRecentLandedPrs(root: string, cwd: string, nowMs: number) {
  const reading = readMainLandings(root, new Date(nowMs - HOUR), new Date(nowMs), cwd);
  if (!reading) return null;
  const metaByPr = new Map<number, CellLinkPrMeta>();
  for (const { pr, title, body } of reading.commits) {
    if (pr && !metaByPr.has(pr)) metaByPr.set(pr, { number: pr, title, body });
  }
  return { prs: [...metaByPr.keys()], metaByPr, landsLastHour: reading.landed, landedByLane: reading.landedByLane };
}

/** THROUGHPUT-CELL-LINK-BOARD-SCOPE: strictly read #40437 LAND-CELL-LINK-ALWAYS sweep rows (fail-closed on read/parse error). */
export function readCellLinkSweepRowsStrict(stateRoot: string): { readonly rows: readonly CellLinkSweepRecord[]; readonly error?: string } {
  const filePath = join(stateRoot, 'land-graph', 'cell-link.jsonl');
  if (!existsSync(filePath)) return { rows: [] };
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (e) {
    return { rows: [], error: `cell-link.jsonl: ${short(e)}` };
  }
  const rows: CellLinkSweepRecord[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.pr !== 'number' || typeof parsed.action !== 'string' || !Array.isArray(parsed.cells)) continue;
      rows.push({
        pr: parsed.pr,
        ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
        action: parsed.action,
        cells: parsed.cells.filter((c): c is string => typeof c === 'string'),
        ...(typeof parsed.basis === 'string' ? { basis: parsed.basis } : {}),
        ...(Array.isArray(parsed.unknown) ? { unknown: parsed.unknown.filter((u): u is string => typeof u === 'string') } : {}),
      });
    } catch (e) {
      return { rows: [], error: `cell-link.jsonl: ${short(e)}` };
    }
  }
  return { rows };
}

export interface MergedPrProbeResult {
  readonly metas?: readonly CellLinkPrMeta[];
  readonly errors?: readonly CellLinkSourceError[];
  readonly globalError?: string;
}

export interface ProbeCellLinkBoardScopeInput extends Omit<CellLinkBoardScopeInput, 'prMetaByNumber' | 'prReadErrors'> {
  readonly localPrMeta?: ReadonlyMap<number, CellLinkPrMeta>;
  readonly readMergedPrs?: (pendingPrs: readonly number[]) => MergedPrProbeResult;
}

/**
 * THROUGHPUT-CELL-LINK-BOARD-SCOPE: classify recent lands locally first (current/other checklists + #40437 cell-link.jsonl
 * + git commit metadata), then call `readMergedPrs` ONLY for still-unmatched PRs. Any gh/source refusal stays in
 * `sourceReadFailed` and `boardUnknown` — never converted to 0 or linked.
 */
export function probeCellLinkBoardScope(input: ProbeCellLinkBoardScopeInput): CellLinkBoardScope {
  const first = classifyCellLinkBoardScope({
    ...input,
    ...(input.localPrMeta ? { prMetaByNumber: input.localPrMeta } : {}),
  });
  const pendingPrs = [...new Set([...first.unattributed, ...first.boardUnknown])];
  if (pendingPrs.length === 0 || !input.readMergedPrs) return first;

  const probe = input.readMergedPrs(pendingPrs);
  const mergedMeta = new Map<number, CellLinkPrMeta>(input.localPrMeta ?? []);
  const returned = new Set<number>();
  for (const meta of probe.metas ?? []) {
    mergedMeta.set(meta.number, meta);
    returned.add(meta.number);
  }
  const prReadErrors: CellLinkSourceError[] = [...(probe.errors ?? [])];
  if (probe.globalError) {
    const alreadyErrored = new Set(prReadErrors.map(e => e.pr).filter((n): n is number => typeof n === 'number'));
    for (const pr of pendingPrs) {
      if (!returned.has(pr) && !alreadyErrored.has(pr)) {
        prReadErrors.push({ pr, source: 'gh', error: probe.globalError });
      }
    }
  }
  return classifyCellLinkBoardScope({
    ...input,
    prMetaByNumber: mergedMeta,
    prReadErrors,
  });
}

function fetchMergedPrMetaViaGh(cwd: string, pendingPrs: readonly number[]): MergedPrProbeResult {
  const wanted = new Set(pendingPrs);
  const res = runGhCliWithResult(['pr', 'list', '--state', 'merged', '--limit', '100', '--json', 'number,title,body,headRefName'], { cwd, bin: resolveCliBin('gh') ?? undefined });
  if (res.refused) return { globalError: `gh refused: ${res.refused}` };
  if (!res.ok) return { globalError: `gh exit ${res.exitCode}: ${short(res.stderr.toString('utf8'))}` };
  try {
    const rows = JSON.parse(res.stdout.toString('utf8')) as Array<{ number?: unknown; title?: unknown; body?: unknown; headRefName?: unknown }>;
    if (!Array.isArray(rows)) return { globalError: 'gh merged list returned non-array' };
    const metas: CellLinkPrMeta[] = [];
    const seen = new Set<number>();
    for (const row of rows) {
      if (typeof row.number !== 'number' || !wanted.has(row.number)) continue;
      seen.add(row.number);
      metas.push({
        number: row.number,
        title: typeof row.title === 'string' ? row.title : '',
        body: typeof row.body === 'string' ? row.body : '',
        headRef: typeof row.headRefName === 'string' ? row.headRefName : null,
      });
    }
    const errors: CellLinkSourceError[] = [];
    if (res.maybeTruncated) {
      for (const pr of pendingPrs) {
        if (!seen.has(pr)) errors.push({ pr, source: 'gh', error: 'gh merged list truncated before PR' });
      }
    }
    return { metas, errors };
  } catch (e) {
    return { globalError: `gh merged parse: ${short(e)}` };
  }
}

/** Files per merged PR from the squash commits of the last 3 h (refused PRs that have since landed). */
export function mergedFiles(cwd: string, nowMs: number, budget: StepBudget): Map<number, string[]> {
  const out = new Map<number, string[]>();
  if (budget.left() <= 0) return out;
  const lines = gitLines(cwd, ['log', 'origin/main', `--since=${new Date(nowMs - 3 * HOUR).toISOString()}`, '--name-only', '--format=@@%s'], budget.timeout(30_000)) ?? [];
  let pr: number | null = null;
  for (const l of lines) {
    if (l.startsWith('@@')) { const m = /\(#(\d+)\)\s*$/u.exec(l); pr = m ? Number(m[1]) : null; if (pr) out.set(pr, []); continue; }
    if (pr && l.trim()) out.get(pr)!.push(l.trim());
  }
  return out;
}

// THROUGHPUT-REPO (11-27 P0): `repoRoot()` resolves from the running code, so on an install it is the package dir — not a
// git repo — and the installed controller could count neither lands/h nor open PRs. The dev repo is resolved instead:
// ELANOUS_REPO → config `repo.path` → the running code's root (a tree run) → ~/elanous-hq/repo.git. Each candidate must
// be a git work tree that knows origin/main; none → null and the readings that need it are «unmeasured», never 0.
function configRepoPath(): unknown {
  const { getUserConfig } = require('../user-config/reader.js') as typeof import('../user-config/reader.js');
  return (getUserConfig() as { repo?: { path?: unknown } }).repo?.path;
}

export function resolveDevRepoRoot(deps: { env?: NodeJS.ProcessEnv; configPath?: () => unknown; codeRoot?: () => string; home?: string; isRepo?: (p: string) => boolean } = {}): string | null {
  const env = deps.env ?? process.env;
  const isRepo = deps.isRepo ?? ((p: string) => spawnSync('git', ['-C', p, 'rev-parse', '--verify', '--quiet', 'origin/main'], { encoding: 'utf8', timeout: 10_000 }).status === 0);
  const tries: Array<() => unknown> = [
    () => env.ELANOUS_REPO,
    () => (deps.configPath ?? configRepoPath)(),
    () => (deps.codeRoot ?? (() => (require('../domains/schedule-registry.js') as typeof import('../domains/schedule-registry.js')).repoRoot()))(),
    () => join(deps.home ?? homedir(), 'elanous-hq', 'repo.git'),
  ];
  for (const t of tries) {
    let p: unknown;
    try { p = t(); } catch { continue; }
    if (typeof p !== 'string' || !p.trim()) continue;
    const path = p.trim().replace(/^~(?=\/|$)/u, deps.home ?? homedir());
    try { if (isRepo(path)) return path; } catch { /* next */ }
  }
  return null;
}

/** Resolve the checklist version exactly as the controller does, with injectable isolated roots. */
export async function throughputChecklistVersion(hqRoot: string, ledgerRoot: string): Promise<string> {
  const { resolveCurrentVersion } = await import('../ops-dashboard/current-version.js');
  return resolveCurrentVersion({ hqRoot, ledgerRoot }).version;
}

/** A probe skipped by the step budget (already listed in `unmeasured`). */
class SkippedProbe extends Error {}

/** OP-PULSE-MEASURE-WRITER — how one controller run reads: its soft budget and the hand pool it may share with the pulse. */
export interface TpReadOptions {
  /** Soft deadline (graph YAML `budget`): the core reads (lands · current board greens) always run; every later probe is
   *  skipped once it passed and listed as «<probe>(over budget)». Absent = unbounded (`eln pulse throughput`). */
  readonly budget?: StepBudget;
  /** The pulse's own hand pool read (one federated pane list per pulse, not one per reader). */
  readonly handPool?: () => Promise<import('../seat/hand-pool.js').HandPoolEntry[]>;
  /** The federated els panes (one `federation().list()` in process — no `els ls` CLI child). */
  readonly panes?: () => Promise<readonly Record<string, unknown>[] | null>;
  /** The live doors (msg-store cards · dedupe ledger) — given by a scene; absent = liveThroughputActuators on the live stage. */
  readonly actuators?: ThroughputActuators;
  /** SITUATION-READS-ONLY-WHAT-IT-WRITES: read only what situation.json holds. The verdict's own reads (other boards · merged PRs from GitHub ·
   *  judge candidates · receipts · changed files) do not run, and the open PRs come from the shared list file. */
  readonly situationOnly?: boolean;
}

/** The controller snapshot from live state. */
export async function liveThroughputSnapshot(roots: TpRoots, now: Date, opts: TpReadOptions = {}): Promise<ThroughputSnapshot> {
  const nowMs = now.getTime(); const unmeasured: string[] = [];
  const budget = opts.budget ?? UNBOUNDED;
  const full = !opts.situationOnly;
  const repo = resolveDevRepoRoot();
  if (!repo) unmeasured.push('repo(no git repo with origin/main: ELANOUS_REPO · repo.path · ~/elanous-hq/repo.git)');
  const cwd = repo ?? '';
  const landedData = readRecentLandedPrs(roots.stateRoot, cwd, nowMs);
  if (!landedData) unmeasured.push('lands(git log)');

  let version: string | null = null;
  let items: import('../release-loop/checklist.js').ChecklistItem[] | null = null;
  let greensLastHour: number | null = null;
  let currentBoardReadError: string | undefined;
  const otherBoards: CellLinkBoardInput[] = [];
  try {
    const { listChecklist } = await import('../release-loop/checklist.js');
    const { releaseLedgerRoot } = await import('../instance/resolve.js');
    const ledgerRoot = releaseLedgerRoot();
    version = await throughputChecklistVersion(join(roots.seatState, '..'), ledgerRoot);
    const board = listChecklist(version, ledgerRoot);
    items = board.items;
    greensLastHour = countGreenTransitions(board.history, nowMs);
    // Core read done (lands · this board's greens): the other boards only refine «lands without a cell».
    if (full && !budget.skip('other-boards', unmeasured)) try {
      const { assignedVersions } = await import('../release-loop/feature-store.js');
      const curBase = version.trim().replace(/-.*$/u, '').toLowerCase();
      for (const otherVer of assignedVersions(ledgerRoot)) {
        if (otherVer.trim().replace(/-.*$/u, '').toLowerCase() === curBase) continue;
        try {
          otherBoards.push({ version: otherVer, items: listChecklist(otherVer, ledgerRoot).items });
        } catch (e) {
          otherBoards.push({ version: otherVer, items: null, readError: short(e) });
        }
      }
    } catch (e) {
      otherBoards.push({ version: '*', items: null, readError: `assignedVersions: ${short(e)}` });
    }
  } catch (e) {
    currentBoardReadError = short(e);
    unmeasured.push(`checklist(${currentBoardReadError})`);
  }
  const sweep = full ? readCellLinkSweepRowsStrict(roots.stateRoot) : null;
  const cellLinkScope = !full ? null : probeCellLinkBoardScope({
    currentVersion: version,
    landedPrs: landedData ? landedData.prs : null,
    ...(!repo ? { landedReadError: 'no dev repo' } : !landedData ? { landedReadError: 'git log failed' } : {}),
    currentBoardItems: items,
    ...(currentBoardReadError ? { currentBoardReadError } : {}),
    otherBoards,
    sweepRows: sweep?.rows ?? [],
    ...(sweep?.error ? { sweepReadError: sweep.error } : {}),
    ...(landedData ? { localPrMeta: landedData.metaByPr } : {}),
    ...(repo && budget.left() > 0 ? { readMergedPrs: (pending) => fetchMergedPrMetaViaGh(cwd, pending) } : {}),
  });
  const landsWithoutCell = cellLinkScope?.currentBoardUnlinked ?? null;
  if (cellLinkScope?.sourceReadFailed.length) unmeasured.push(`cell-link-source-read-failed(${cellLinkScope.sourceReadFailed.length})`);
  if (cellLinkScope?.missingBoards.length) unmeasured.push(`cell-link-missing-boards(${cellLinkScope.missingBoards.map(m => m.version).join(',')})`);
  if (cellLinkScope?.boardUnknown.length) unmeasured.push(`cell-link-board-unknown(${cellLinkScope.boardUnknown.length})`);
  let judgeReady: ThroughputSnapshot['judgeReady'] = null;
  let judgeVerdicts: JudgeVerdictLedgerState | undefined;
  try {
    if (full && version && items && !budget.skip('judge-ready', unmeasured)) {
      const { createDiskReceiptProbe, PREGATE_GREEN_DIR, readGreenTriageSources, triageGreen } = await import('../release-loop/green-triage.js');
      const lanes = existsSync(PREGATE_GREEN_DIR) ? readdirSync(PREGATE_GREEN_DIR) : [];
      const baseProbe = createDiskReceiptProbe(PREGATE_GREEN_DIR);
      const probedHeads = new Map<string, string>();
      const receiptProbe: typeof baseProbe = (pr, receiptPath) => {
        const probe = baseProbe(pr, receiptPath);
        if (probe.receiptHead) probedHeads.set(`${pr}:${receiptPath}`, probe.receiptHead);
        return probe;
      };
      const headByCell = new Map<string, string | null>();
      const candidates = triageGreen(version, items, readGreenTriageSources({ greenLanes: () => lanes, receiptProbe })).rows.judge.map(r => {
        const explicitHead = (r as { head?: unknown }).head;
        let probedHead: string | undefined;
        if (r.receipt) {
          for (const pr of r.mergedPrs) {
            const found = probedHeads.get(`${pr}:${r.receipt}`);
            if (found) { probedHead = found; break; }
          }
        }
        const laneHead = r.receipt ? /PREGATE-GREEN\/\d+-([0-9a-f]{7,40})-/iu.exec(r.receipt)?.[1] : undefined;
        const resolvedHead = typeof explicitHead === 'string' && explicitHead.trim()
          ? explicitHead.trim()
          : probedHead ?? laneHead ?? null;
        headByCell.set(r.id, resolvedHead);
        return {
          cell: r.id,
          prs: r.mergedPrs,
          ...(r.readiness ? { readiness: r.readiness } : {}),
          ...(r.readinessDetail ? { readinessDetail: r.readinessDetail } : {}),
        };
      });
      try {
        const holds = readHolds(roots.stateRoot, now);
        judgeReady = candidates.filter(candidate => !namedByHold(holds, candidate.cell, now));
      } catch {
        judgeReady = candidates;
        unmeasured.push('holds');
      }
      const verdictLedger = readJudgeVerdictLedger(roots);
      judgeVerdicts = evaluateJudgeCandidateVerdicts({
        version,
        candidates: judgeReady.map(c => ({ cell: c.cell, prs: c.prs, head: headByCell.get(c.cell) ?? null })),
        ledger: verdictLedger,
      });
      if (verdictLedger.status === 'read-error') unmeasured.push(`judge-verdicts(${verdictLedger.error ?? 'read-error'})`);
      else if (verdictLedger.status === 'absent') unmeasured.push('judge-verdicts(absent)');
    }
  } catch (e) { unmeasured.push(`green-triage(${short(e)})`); }

  const cfg = landConfig();
  if (cfg.slots === null) unmeasured.push('land.graph.slots');
  let openPrs: TpOpenPr[] | null = null;
  try {
    if (!repo) throw new Error('no repo');
    if (budget.skip('open-prs', unmeasured)) throw new SkippedProbe();
    const shared = full ? null : readOpenPrSnapshotFile(roots.stateRoot, snapshotTargetOf(resolveGhTarget(cwd, liveGhTargetDeps())));
    if (!full && !shared) throw new Error('shared open PR list unread');
    if (shared && nowMs - shared.fetchedAt > HOUR / 2) throw new Error('shared open PR list is over 30 min old');   // same limit as the readers of situation.json
    const gh = full ? resolveCliBin('gh') : null;
    if (full && !gh) throw new Error('gh not found');
    // Source: one list per controller run · the cap is clamped to the step budget left (a slow gh never eats the hard kill).
    const r = shared ? null : spawnSync(gh!, ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,headRefOid,headRefName,body,author,files,isDraft,updatedAt'], { cwd, encoding: 'utf8', timeout: budget.timeout(60_000), maxBuffer: 64 * 1024 * 1024 });
    if (r && r.status !== 0) throw new Error(`gh exit ${r.status}: ${String(r.stderr).trim().slice(0, 80)}`);
    const boardOwners = new Map<number, Set<string>>();
    for (const item of items ?? []) {
      if (!item.owner) continue;
      for (const pr of evidencePrRefs(item.evidence ?? '')) {
        const owners = boardOwners.get(pr) ?? new Set<string>();
        owners.add(item.owner);
        boardOwners.set(pr, owners);
      }
    }
    openPrs = ((shared?.prs ?? JSON.parse(r!.stdout)) as Array<{ number: number; headRefOid: string; headRefName?: string; body?: string; author?: { login?: string }; files?: Array<{ path: string }>; isDraft?: boolean; updatedAt?: string }>)
      .map(p => ({ pr: p.number, head: p.headRefOid, author: cfg.authors[p.author?.login ?? ''] ?? p.author?.login ?? '', files: (p.files ?? []).map(f => f.path), draft: p.isDraft === true,
        ...(typeof p.body === 'string' ? { body: p.body } : {}), ...(typeof p.headRefName === 'string' ? { headRefName: p.headRefName } : {}),
        ...(boardOwners.get(p.number)?.size === 1 ? { boardOwner: [...boardOwners.get(p.number)!][0] } : {}),
        ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}) }));
  } catch (e) { if (!(e instanceof SkippedProbe)) unmeasured.push(`open-prs(${short(e)})`); }
  // PR-ZOMBIE-AGING: supply = fresh PRs only (11-28 «141 waiting» was mostly week-old #36xxx–#38xxx heads).
  const aging = livePrAgingPolicy();
  if (!aging) unmeasured.push('pr-aging policy(graphs/policies/pr-aging.yaml)');
  const supply = openPrs ? splitSupply(openPrs, repo ? headCommitTimes(cwd, openPrs.map(p => p.head), budget.timeout(30_000)) : new Map(), aging, nowMs) : null;
  const openHeads = supply ? supply.heads : null;
  const allOpenHeads = openPrs && new Map(openPrs.map(p => [p.pr, p.head]));
  const ledger = readLandLedger(roots.stateRoot, nowMs, openHeads, allOpenHeads);
  if (ledger.readFailed) unmeasured.push('land ledger(read failed)');
  type LastTick = { at?: string; mode?: string; readyNotLanded?: number; phases?: { longest?: string; decideMs?: number; landMs?: number; finisherMs?: number; postMs?: number } };
  const tick: LastTick | null = (() => { try { return JSON.parse(readFileSync(join(roots.stateRoot, 'land-graph', 'last-tick.json'), 'utf8')) as LastTick; } catch { unmeasured.push('land last-tick'); return null; } })();
  const filesOf = new Map<number, readonly string[]>((openPrs ?? []).map(p => [p.pr, p.files] as const));
  const merged = full && repo && !budget.skip('merged-files', unmeasured) ? mergedFiles(cwd, nowMs, budget) : new Map<number, string[]>();
  const churn: TpRefusal[] = ledger.churn.map(r => ({ ...r, files: filesOf.get(r.pr) ?? merged.get(r.pr) ?? [] }));

  let receipts: TpReceipt[] | null = null;
  if (full) try {
    const authorOf = new Map((openPrs ?? []).map(p => [p.pr, p.author] as const));
    // Scan both PREGATE-GREEN and PREGATE-RED so measured same-head RED receipts route to repair instead of pregate-wait.
    const greenReceipts = scanRecentPregateReceipts(pregateLaneDir('PREGATE-GREEN', roots.seatState), { nowMs, maxAgeMs: 2 * HOUR })
      .map(r => ({ ...r, red: false }));
    const redReceipts = scanRecentPregateReceipts(pregateLaneDir('PREGATE-RED', roots.seatState), { nowMs, maxAgeMs: 2 * HOUR })
      .map(r => ({ ...r, red: true }));
    receipts = [...greenReceipts, ...redReceipts]
      .filter(r => r.hasTscStep)
      .map(r => {
        const author = authorOf.get(r.pr);
        return { pr: r.pr, head: r.head, host: r.host, at: new Date(r.atMs).toISOString(), tscExit: r.tscExit, ...(r.red ? { red: true } : {}), ...(author ? { author } : {}) };
      });
  } catch (e) { unmeasured.push(`receipts(${short(e)})`); }

  // One federated pane list in process serves the hand pool, the idle judges and the steward caps (was: a second list through an `els ls` child).
  let panesOnce: Promise<readonly Record<string, unknown>[] | null> | null = null;
  const panes = () => (panesOnce ??= (opts.panes ?? (async () => (await (await import('../els/federation-client.js')).federationPanesForPool()) as readonly Record<string, unknown>[] | null))());
  let hands: ThroughputSnapshot['hands'] = null;
  try {
    if (!budget.skip('hands', unmeasured)) {
      const { isJudgeHand } = await import('../seat/hand-pool.js');
      const pool = opts.handPool ? await opts.handPool()
        : await (await import('../seat/hand-pool-live.js')).liveHandPool({ now: nowMs, panes: await panes() });
      hands = { free: pool.filter(h => h.state === 'idle' && !h.cell && !isJudgeHand(h.seat)).map(h => h.seat),
        holdingIdle: pool.filter(h => h.state === 'idle' && !!h.cell).map(h => h.seat), working: pool.filter(h => h.state === 'working').length };
    }
  } catch (e) { unmeasured.push(`hands(${short(e)})`); }
  let judgesIdle: ThroughputSnapshot['judgesIdle'] = null;
  try {
    if (full && !budget.skip('judges-idle', unmeasured)) {
      const [{ isJudgeHand }, { idleSeatsFromPanes }] = await Promise.all([import('../seat/hand-pool.js'), import('../kit/els-idle/index.js')]);
      const p = await panes();
      if (!p) throw new Error('els panes unreadable');
      judgesIdle = idleSeatsFromPanes(p as Parameters<typeof idleSeatsFromPanes>[0]).map(x => x.seat.toUpperCase()).filter(isJudgeHand).sort();
    }
  } catch (e) { unmeasured.push(`judges-idle(${short(e)})`); }
  let frozen: ThroughputSnapshot['frozen'] = null;
  let blockedHands: ThroughputSnapshot['blockedHands'] = null;
  if (!budget.skip('frozen', unmeasured)) try {
    const { openMsgStoreReadOnly } = await import('../msg/msg-store.js');
    const ladder = await import('../msg/hand-raise-ladder.js');
    const store = openMsgStoreReadOnly();
    try {
      const openAll = ladder.openHands(store, { now: nowMs }).sort((a, b) => b.waitedMs - a.waitedMs);
      const seen = new Set<string>();
      frozen = openAll.filter(h => h.waitedMs >= FROZEN_MIN * 60_000)
        .filter(h => { const k = h.blockedSeat.toUpperCase(); if (seen.has(k)) return false; seen.add(k); return true; })
        .map(h => ({ seat: h.blockedSeat, to: h.receiver, ageMin: Math.round(h.waitedMs / 60_000), msgId: h.id }));
      const seenBlocked = new Set<string>();
      blockedHands = openAll
        .filter(h => { const k = h.blockedSeat.toUpperCase(); if (seenBlocked.has(k)) return false; seenBlocked.add(k); return true; })
        .map(h => ({ seat: h.blockedSeat, waitingOn: h.receiver, ageMin: Math.max(0, Math.round(h.waitedMs / 60_000)), reason: h.reason, msgId: h.id }));
    } finally { store.close(); }
  } catch (e) { unmeasured.push(`frozen(${short(e)})`); }
  // WORK-NEXT-AFTER-CUT — supply = the board hands work on: after the current board's cut, the next scheduled one (greens
  // and lands above stay on the current board).
  let readyCells: number | null = null;
  let supplyVersion: { version: string; reason: string; line: string } | null = null;
  let supplyItems = items;
  if (version && !budget.skip('supply-version', unmeasured)) {
    try {
      const { liveWorkingVersion } = await import('../release-loop/working-version.js');
      const { releaseLedgerRoot } = await import('../instance/resolve.js');
      const w = liveWorkingVersion({ board: version, ledgerRoot: releaseLedgerRoot() });
      supplyVersion = { version: w.version, reason: w.reason, line: w.line };
      if (w.version !== version.replace(/-.*$/u, '')) supplyItems = (await import('../release-loop/checklist.js')).listChecklist(w.version, releaseLedgerRoot()).items;
    } catch (e) { unmeasured.push(`supply-version(${short(e)})`); }
  }
  if (supplyItems) {
    const { readyCells: ready } = await import('./op-next-action.js');
    const rows = supplyItems;
    readyCells = ready(rows.map(i => ({ id: i.id, title: i.title, status: i.status, ...(i.owner ? { owner: i.owner } : {}), ...(i.priority ? { priority: i.priority } : {}),
      ...(i.predecessors ? { predecessors: i.predecessors } : {}), ...(i.dispatchKind ? { dispatchKind: i.dispatchKind } : {}), updatedAt: i.updatedAt })))
      .filter(c => !!rows.find(i => i.id === c.id)?.doneCriterion).length;
  }
  const targets = liveThroughputTargets();
  return {
    throughputCards: budget.skip('steward-caps', unmeasured) ? null : (await liveStewardCaps(panes))?.throughputCards ?? null,
    now: now.toISOString(), version, targets: { landsPerH: targets.landsPerHour, greensPerH: targets.greensPerHour },
    landsLastHour: landedData?.landsLastHour ?? null, landedByLane: landedData?.landedByLane, graphLandsLastHour: ledger.readFailed ? null : ledger.graphLands, greensLastHour, judgeReady, ...(judgeVerdicts ? { judgeVerdicts } : {}), landsWithoutCell, cellLinkScope,
    land: { conflictBacklog: ledger.conflictBacklog, readyToLand: typeof tick?.readyNotLanded === 'number' ? tick.readyNotLanded : null, slots: liveLandSlots()?.cap ?? cfg.slots, mode: tick?.mode ?? null,
      lastTickAgeMin: tick?.at ? Math.max(0, Math.round((nowMs - Date.parse(tick.at)) / 60_000)) : null, avgTickMin: ledger.avgTickMin, longestPhase: longestPhaseOf(tick?.phases) },
    churn: ledger.readFailed ? null : churn, openPrs, awaitingPregate: ledger.readFailed ? null : ledger.awaiting, staleExcluded: supply ? supply.stale : null, receipts, pregateHosts: pregateHosts(), hands, judgesIdle, frozen, blockedHands, readyCells, ...(supplyVersion ? { supplyVersion } : {}), unmeasured,
  };
}

/** Live actuators: one msg-store card per recipient (from OP · kind info, or request ⊕ wakeRecipient) · the dedupe ledger. */
export function liveThroughputActuators(roots: TpRoots, nowMs = Date.now()): ThroughputActuators {
  const ledger = throughputLedgerPath(roots.stateRoot);
  return {
    async routeUnseated(action) {
      const { resolveWriterSeat } = await import('../kit/writer-seat/index.js');
      const { liveWriterRules } = await import('../kit/writer-seat/live.js');
      const pick = resolveWriterSeat({ pr: { body: action.writerBody, headRef: action.writerBranch } }, liveWriterRules());
      if (pick.basis !== 'fallback') return { seat: pick.seat };
      if (!action.pr || !action.head || !/^[0-9a-f]{40}$/iu.test(action.head)) throw new Error('pregate route requires PR and full HEAD');
      const desk = await import('../kit/gate-desk/index.js');
      const live = await import('../kit/gate-desk/live.js');
      const r = desk.submit(live.liveDeskStore(roots.stateRoot), live.loadJobKinds(), { kind: 'pregate-light', by: 'GUARDIAN', params: { pr: String(action.pr), head: action.head } }, nowMs);
      if (r.job.status === 'failed' || r.job.status === 'lost' || r.job.status === 'cancelled' || (r.job.status === 'done' && r.job.result?.rc !== 0)) {
        throw new Error(`GUARDIAN gate-desk ${r.job.key} ${r.job.status}: ${r.job.result?.why ?? `rc ${r.job.result?.rc ?? 'unknown'}`}`);
      }
      const report = live.liveDispatch(roots.stateRoot, nowMs);
      const launch = report.launched.find(item => item.key === r.job.key);
      return launch
        ? { launched: true, evidence: `GUARDIAN gate-desk launched ${launch.key} on ${launch.host} (attempt ${r.job.attempt}; receipt pending)` }
        : { launched: false, evidence: `GUARDIAN gate-desk ${r.job.key} ${r.job.status} (attempt ${r.job.attempt}; no launch in this dispatch)` };
    },
    async card(to, body, kind) {
      const { openMsgStore } = await import('../msg/msg-store.js');
      const store = openMsgStore();
      let id: number;
      try { id = store.post({ from: 'OP', to, kind: kind ?? 'info', body } as Parameters<typeof store.post>[0]).id; } finally { store.close(); }
      // A request opens the receiver's turn: knock its door too (els input · eln mail queue). Info rides the digest.
      if (kind === 'request') { const { wakeRecipient } = await import('./msg-wake.js'); await wakeRecipient(to, id, { from: 'OP', kind }); }
      return String(id);
    },
    sentKeys() {
      return new Set(readJsonl<{ at?: string; key?: string; mail?: unknown }>(ledger).filter(r => typeof r.key === 'string' && Array.isArray(r.mail) && nowMs - Date.parse(r.at ?? '') <= SENT_WINDOW_MS).map(r => r.key!));
    },
    staleKeys() {
      const firstSentAt = throughputFirstSentAt(roots.stateRoot);
      const recent = this.sentKeys();
      return new Set([...firstSentAt.keys()].filter(key => !recent.has(key)));
    },
    record(row) { mkdirSync(dirname(ledger), { recursive: true }); appendFileSync(ledger, `${JSON.stringify(row)}\n`); },
  };
}

/** OP-PULSE-MEASURE-WRITER — the row a run that could not measure leaves (verdict `unmeasured` · lands/greens null — never 0).
 *  Readers skip null numbers (kpi-drop · stage-slots · fed-analyst) and the top-blocker shows the verdict, so a broken
 *  measure is a visible blocker, not a silent stale row. */
export function unmeasuredVerdictRow(at: string, reason: string): Record<string, unknown> {
  return { at, verdict: 'unmeasured', lever: 'none', lands: null, greens: null, active: [], signal: `throughput controller unmeasured: ${reason}`.slice(0, 240),
    actor: 'machine', owner: 'TC', sent: 0, inflight: 0, failed: 0, unmeasured: [reason.slice(0, 160)] };
}

export function appendVerdictRow(stateRoot: string, row: Record<string, unknown>): void {
  const p = throughputLedgerPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`);
}

/** Isolate the entire read chain: even synchronous git, repository discovery and stuck promises must not consume
 * the graph node's 90s hard limit. A killed or failed reader produces unknowns, never fabricated zeroes. */
export async function writeSituationNow(roots: TpRoots, now: Date, readTimeoutMs = 60_000): Promise<void> {
  const { situationDir } = await import('../kit/liaison/live.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'situation-read-'));
  const output = await new Promise<string | null>(resolve => {
    const child = spawn(process.execPath, [import.meta.filename, '--situation-reader', JSON.stringify(roots), now.toISOString(), dir], {
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'ignore'],
    });
    let text = ''; let done = false;
    const finish = (value: string | null) => { if (done) return; done = true; clearTimeout(timer); resolve(value); };
    const kill = () => {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* already gone */ }
      child.stdout.destroy();
      finish(null);
    };
    // Bound the entire outside-read chain so a stalled reader cannot exhaust the graph node's deadline.
    const timer = setTimeout(kill, readTimeoutMs);
    child.stdout.on('data', chunk => { text += chunk.toString(); if (text.length > 32 * 1024 * 1024) kill(); });
    child.on('error', () => finish(null));
    child.on('close', code => finish(code === 0 ? text : null));
  });
  rmSync(dir, { recursive: true, force: true });
  let situation: import('../kit/liaison/index.js').Situation | null = null;
  if (output) try { situation = JSON.parse(output.trim().split('\n').at(-1)!); } catch { /* unmeasured */ }
  if (!situation) {
    const { situationFrom } = await import('../kit/liaison/index.js');
    const targets = liveThroughputTargets();
    situation = situationFrom({ now: now.toISOString(), targets: { landsPerH: targets.landsPerHour, greensPerH: targets.greensPerHour },
      landsLastHour: null, greensLastHour: null, land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null });
  }
  const outputDir = situationDir(roots.stateRoot);
  mkdirSync(outputDir, { recursive: true });
  const file = join(outputDir, 'situation.json');
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(situation));
  renameSync(tmp, file);
}

async function runSituationReader(): Promise<void> {
  const roots = JSON.parse(process.argv[3]!) as TpRoots;
  const { writeSituation, situationDir } = await import('../kit/liaison/live.js');
  // The child writes only into the parent's temporary directory; it cannot replace the live file late.
  const snap = await liveThroughputSnapshot(roots, new Date(process.argv[4]!), { situationOnly: true });
  const result = writeSituation(roots.stateRoot, snap, situationDir(roots.stateRoot), { outputDir: process.argv[5]! });
  if (!result) throw new Error('situation build failed');
  console.log(JSON.stringify(result));
}

if (import.meta.main && process.argv[2] === '--situation-reader') {
  runSituationReader().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
}

/**
 * One controller run: snapshot → verdict → (live: machine levers + safety cards) → verdict row → board line → block.
 * `stage` = live (the pulse) | manual (`eln pulse next` / `eln pulse throughput` without --execute: read only).
 * OP-PULSE-MEASURE-WRITER: the live verdict row is written right after the levers — before the fail-open follow-ups — and a
 * snapshot that throws still leaves an UNMEASURED row. Follow-ups past the step budget are skipped and named in the block.
 */
export async function runThroughputLive(roots: TpRoots, now: Date, stage: string, opts: TpReadOptions = {}): Promise<{ block: string; line: string; head: string }> {
  const budget = opts.budget ?? UNBOUNDED;
  let snap: ThroughputSnapshot;
  try { snap = await liveThroughputSnapshot(roots, now, opts); }
  catch (e) {
    const reason = `snapshot failed: ${short(e)}`;
    if (stage === 'live') appendVerdictRow(roots.stateRoot, unmeasuredVerdictRow(now.toISOString(), reason));
    const line = `처리량 측정 불가 — ${reason}`;
    return { block: `## 처리량 제어 (throughput controller)\n${line}`, line, head: line };
  }
  const verdict = decideThroughput(snap);
  const actuators = stage === 'live' ? opts.actuators ?? liveThroughputActuators(roots, now.getTime()) : null;
  const did = await executeThroughput(verdict, actuators, stage);
  const line = boardLine(verdict);
  if (stage === 'live') {
    const p = throughputNowPath(roots.seatState); mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `${line}\n\n${renderThroughputBlock(verdict, did)}\n`);
    // OP-TURN-STATE-FIRST: the verdict row carries the signal, the actor and what the machine actions did — the top-blocker
    // rank (kit/top-blocker) reads AUTO only from cards actually sent or still in flight (never from «would»).
    const n = (st: string, ev?: string) => did.filter(d => d.status === st && (ev === undefined || d.evidence === ev)).length;
    appendVerdictRow(roots.stateRoot, { at: verdict.at, verdict: verdict.binding.kind, lever: verdict.lever.id, landedByLane: snap.landedByLane, lands: verdict.measured.lands, greens: verdict.measured.greens, active: verdict.active.map(a => a.kind),
      signal: verdict.binding.signal.slice(0, 240), actor: verdict.lever.actor, owner: verdict.lever.owner, sent: n('did'), inflight: n('skip', 'sent in the last 6 h'), failed: n('failed'),
      ...(snap.unmeasured?.length ? { unmeasured: snap.unmeasured.slice(0, 20) } : {}) });
  }
  // Fail-open follow-ups (each also runs next pulse): past the step budget they wait for it — named, not silent.
  const skipped: string[] = [];
  // LIAISON-MAP (C): the one situation file every coordinator · loop · OP turn reads (same numbers, one source) — every run
  let situation: Awaited<ReturnType<typeof import('../kit/liaison/live.js')['writeSituation']>> = null;
  if (!budget.skip('situation', skipped)) { try { situation = (await import('../kit/liaison/live.js')).writeSituation(roots.stateRoot, snap); } catch { /* fail-open: turns read the previous file */ } }
  if (stage === 'live') {
    // WIP-GUARD-AUTOPARK «손 전환 지연» — a hand still not switched past the DSP threshold = one incident per hand (owner DSP)
    if (!budget.skip('hand-switch', skipped)) { try { if (situation?.handSwitch) (await import('../kit/work-pull/hand-switch-live.js')).syncHandSwitchSlow(roots.stateRoot, situation.handSwitch, now); } catch { /* fail-open */ } }
    // LIAISON-MAP (B): land graph silent with PRs ready = the land-stall incident (owner + liaison-map subscribers hear it)
    if (!budget.skip('land-stall', skipped)) { try { const dead = verdict.active.find(a => a.kind === 'land-dead'); (await import('../kit/liaison/live.js')).syncLandStall(roots.stateRoot, dead ? { signal: dead.signal } : null, now); } catch { /* fail-open */ } }
    // OP-TURN-KPI-FIRST ③ — the KPI-tree root below target × drop.below_ratio on drop.consecutive rows = ONE OP incident (fail-open)
    if (!budget.skip('kpi-drop', skipped)) { try { (await import('../kit/kpi-drop/live.js')).syncKpiDrop(roots.stateRoot, { slots: snap.land?.slots ?? null, idleHands: situation?.idleHands ?? null }, now); } catch { /* fail-open */ } }
    // KPI-WHY «왜?» 카드 — the same tick asks the weakest stage's owner WHY (ask · answer · escalate · upstream · recover · fail-open)
    if (!budget.skip('kpi-why', skipped)) { try { (await import('../kit/kpi-drop/why-live.js')).syncKpiWhy(roots.stateRoot, now); } catch { /* fail-open */ } }
  }
  const tail = skipped.length ? `\n- 예산 초과로 다음 박동에: ${skipped.join(' · ')}` : '';
  // OP-TURN-KPI-FIRST ② (pulse) — the pulse turn's fixed first line(s): the same verdict, the lever's owner, a wake line for a machine lever
  let head = line;
  try {
    const kd = await import('../kit/kpi-drop/index.js');
    const open = (await import('../kit/kpi-drop/live.js')).kpiDropOpen(roots.stateRoot)?.open === true;
    head = kd.pulseHeadLines({ lands: verdict.measured.lands, greens: verdict.measured.greens, targets: verdict.measured.targets, binding: verdict.binding.kind,
      lever: verdict.lever.id, actor: verdict.lever.actor, owner: verdict.lever.owner, wake: LEVERS[verdict.binding.kind]?.wake ?? null }, open).join('\n');
  } catch { head = line; }
  return { block: `${renderThroughputBlock(verdict, did)}${tail}`, line, head };
}
