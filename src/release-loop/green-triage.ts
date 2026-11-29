import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ChecklistItem } from './checklist.js';
import type { PrCellBinding } from '../land-graph/cell-link.js';
import { bindingOf, boundPrs, liveBindingContext, readPrMetaCache, type BindingContext, type PrMetaIn } from '../land-graph/pr-binding.js';
import { freshButlerQueue, loadJudgeQueuePolicy, type ButlerQueueSnapshot, type QueueReason } from '../kit/judge-queue/index.js';

/**
 * GREEN-TRIAGE (OP 11-24): one deterministic call that sorts every 🟡 cell into what to do next.
 *   judge    — a cited PR is merged on origin/main AND a receipt for that PR is on file → judge now
 *   evidence — a cited PR is merged, no receipt → produce evidence (sim/test/ops world + synthetic events)
 *   supply   — no cited PR is merged → supply (implement / land)
 * No LLM and no network: merged state = local `git log origin/main` squash subjects «… (#N)»;
 * receipts = a receipt path in the cell evidence bound to that PR, or a pregate GREEN lane directory `<PR>-<head12>-<host>`.
 * JUDGE-GREEN-PR-BINDING-LEGACY (11-28 · «judge 37» here while the butler said «no merged PR of …»): «a cited PR» = a PR bound to
 * the cell by the ONE rule the judge butler signs on (src/land-graph/pr-binding.ts boundPrs · graphs/policies/pr-binding.yaml)
 * over the same facts (the butler's merged-PR cache · cell-link.jsonl · the evidence trail). Unbound PRs are named, not counted.
 * Only a source without `binding` (test fixtures) keeps the bare mention rule.
 * JUD-LOOP-SIGN (대표 11-29 · «judge now 18» while the butler could sign none): with the judge butler's fresh queue (its last
 * tick · src/kit/judge-queue) a «judge» row takes the butler's lane — `butler` (it signs) or `JUD` (security-4 · HOLD · veto:
 * a human judge) stay «judge now»; a row whose gap is evidence (an E4 cell's own run · a sim receipt · a same-head receipt of
 * another bound PR) moves to «produce evidence» with the butler's reason. One rule for both lanes; no queue → as before.
 */
export type GreenTriageBucket = 'judge' | 'evidence' | 'supply';
export interface GreenTriageRow { id: string; owner: string | null; bucket: GreenTriageBucket; prs: number[]; mergedPrs: number[]; receipt: string | null; reason: string;
  /** JUD-LOOP-SIGN: who closes a «judge now» row (the butler's queue lane) · absent = no fresh butler queue. */
  judge?: 'butler' | 'JUD';
  /** JUD-LOOP-SIGN: the butler's structured reason for the row (its queue). */
  butlerReason?: QueueReason;
  /** Merged PRs the cell cites that are not its own (binding) — named, never judged. */
  notMine?: string[] }
/** JUDGE-GREEN-PR-BINDING: the facts a PR's binding is built from (the same ones the judge butler reads). */
export interface GreenTriageBinding {
  /** PR title/body/branch (the butler's merged-PR cache) · undefined = not read yet → binding unknown. */
  readonly meta: (pr: number) => PrMetaIn | undefined;
  /** Sweep rows ⊕ evidence trails ⊕ policy for the release's items. */
  readonly context: (items: readonly ChecklistItem[]) => BindingContext;
}
export interface GreenTriageResult {
  version: string;
  counts: Record<GreenTriageBucket, number>;
  rows: Record<GreenTriageBucket, GreenTriageRow[]>;
  warnings: string[];
}
export interface GreenTriageSources {
  /** PR number → merge commit sha on origin/main. */
  merged: ReadonlyMap<number, string>;
  /** Pregate GREEN lane directory names (`<PR>-<head12>-<host>`). */
  greenLanes: readonly string[];
  /** Where the merge log came from; a shallow history can miss old merges (they then read as supply). */
  history?: { repo: string; shallow: boolean };
  /** PR ↔ cell binding facts (every live reader passes them · readGreenTriageSources). Absent → a merged mention counts. */
  binding?: GreenTriageBinding;
  /** JUD-LOOP-SIGN: the judge butler's fresh queue (last-tick.json) · absent/stale → judge rows are not split by lane. */
  butlerQueue?: ButlerQueueSnapshot | null;
  /** Why the butler queue was not applied (stale · absent) — shown as a warning. */
  butlerQueueNote?: string | null;
}

export const GREEN_TRIAGE_ROW_LIMIT = 20;
export const PREGATE_GREEN_DIR = join(homedir(), 'elanous-hq/seat-state/RES/evidence/PREGATE-GREEN');

const MERGE_SUBJECT = /\(#(\d{1,7})\)\s*$/u;
/** `git log --format=%H%x09%s` → PR number → merge sha. Only the trailing «(#N)» of the subject (squash-merge form) counts. */
export function parseMergeLog(text: string): Map<number, string> {
  const merged = new Map<number, string>();
  for (const line of text.split(/\r?\n/u)) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const sha = line.slice(0, tab), subject = line.slice(tab + 1);
    const match = MERGE_SUBJECT.exec(subject);
    if (match && /^[0-9a-f]{40}$/u.test(sha) && !merged.has(Number(match[1]))) merged.set(Number(match[1]), sha);
  }
  return merged;
}

const PR_TOKEN = /(?<![A-Za-z0-9_&#/])#(\d{3,7})(?![0-9])|\bpull\/(\d{1,7})\b/gu;
/** Every PR-shaped ref in the evidence (`#N`, `PR #N`, `(#N)`, `pull/N`). A ref that is not a merged PR (e.g. a mail id) simply never matches the merge log. */
export function evidencePrRefs(evidence: string): number[] {
  return [...new Set([...evidence.matchAll(PR_TOKEN)].map((match) => Number(match[1] ?? match[2])))];
}

const RECEIPT_PATH = /[\w~./-]*(?:PREGATE-GREEN\/\d+-[0-9a-f]{12}-[\w.-]+|receipt[\w.-]*\.json|headTestRun[\w.-]*\.json)/giu;
function refOnLine(line: string, pr: number): boolean {
  return new RegExp(`(?<![A-Za-z0-9_&/])#${pr}(?![0-9])|\\bpull/${pr}\\b|PREGATE-GREEN/${pr}-`, 'u').test(line);
}
/** A receipt for `pr`: an evidence receipt path on a line that cites the PR, else the newest-named pregate GREEN lane of that PR. */
export function receiptFor(pr: number, evidence: string, greenLanes: readonly string[]): string | null {
  for (const line of evidence.split(/\r?\n|⏎/u)) {
    if (!refOnLine(line, pr)) continue;
    const path = [...line.matchAll(RECEIPT_PATH)].map((match) => match[0]).find((token) => !token.includes('PREGATE-GREEN/') || token.includes(`PREGATE-GREEN/${pr}-`));
    if (path) return path;
  }
  const lane = greenLanes.filter((name) => name.startsWith(`${pr}-`) && /^\d+-[0-9a-f]{12}-/u.test(name)).sort().at(-1);
  return lane ? `PREGATE-GREEN/${lane}` : null;
}

export function triageGreen(version: string, items: readonly ChecklistItem[], sources: GreenTriageSources): GreenTriageResult {
  const rows: Record<GreenTriageBucket, GreenTriageRow[]> = { judge: [], evidence: [], supply: [] };
  const ctx = sources.binding ? sources.binding.context(items) : null;
  const memo = new Map<number, PrCellBinding | null>();
  const queued = new Map((sources.butlerQueue?.rows ?? []).map((r) => [r.cell, r] as const));
  const bindingFor = (pr: number): PrCellBinding | null => { if (!memo.has(pr)) memo.set(pr, bindingOf(pr, sources.binding!.meta(pr), ctx!)); return memo.get(pr) ?? null; };
  for (const item of items) {
    if (item.status !== 'yellow') continue;
    const evidence = item.evidence ?? '';
    const prs = evidencePrRefs(evidence);
    const citedMerged = prs.filter((pr) => sources.merged.has(pr));
    const split = ctx ? boundPrs(item.id, citedMerged, bindingFor) : null;
    const mergedPrs = split ? split.bound : citedMerged;
    const base = { id: item.id, owner: item.owner ?? null, prs, mergedPrs, ...(split?.notMine.length ? { notMine: split.notMine } : {}) };
    if (!mergedPrs.length) {
      const reason = citedMerged.length ? `no merged PR of ${item.id} — ${split!.notMine.join(' · ')}` : prs.length ? `no merged PR (cited ${prs.map((pr) => `#${pr}`).join(' ')})` : 'no PR in evidence';
      rows.supply.push({ ...base, bucket: 'supply', receipt: null, reason });
      continue;
    }
    const withReceipt = mergedPrs.map((pr) => ({ pr, receipt: receiptFor(pr, evidence, sources.greenLanes) })).find((entry) => entry.receipt);
    const q = withReceipt ? queued.get(item.id) : undefined;
    if (withReceipt && q?.lane === 'evidence') rows.evidence.push({ ...base, bucket: 'evidence', receipt: withReceipt.receipt, butlerReason: q.reason, reason: `#${withReceipt.pr} merged + receipt · butler: ${q.reason} — ${q.why.slice(0, 160)}` });
    else if (withReceipt) rows.judge.push({ ...base, bucket: 'judge', receipt: withReceipt.receipt, reason: `#${withReceipt.pr} merged ${sources.merged.get(withReceipt.pr)!.slice(0, 12)} · receipt ${withReceipt.receipt}${q?.lane === 'jud' ? ` · JUD (${q.reason})` : ''}`,
      ...(sources.butlerQueue ? { judge: q?.lane === 'jud' ? 'JUD' as const : 'butler' as const } : {}), ...(q ? { butlerReason: q.reason } : {}) });
    else rows.evidence.push({ ...base, bucket: 'evidence', receipt: null, reason: `${mergedPrs.map((pr) => `#${pr}`).join(' ')} merged · no receipt — produce evidence (sim/test/ops world + synthetic events)` });
  }
  const warnings = [...(sources.history?.shallow ? [`shallow git history (${sources.history.repo}) — merges older than its first commit read as supply`] : []), ...(sources.butlerQueueNote ? [sources.butlerQueueNote] : [])];
  return { version, counts: { judge: rows.judge.length, evidence: rows.evidence.length, supply: rows.supply.length }, rows, warnings };
}

const BUCKET_TITLE: Record<GreenTriageBucket, string> = {
  judge: '(a) judge now — merged + receipt',
  evidence: '(b) produce evidence — merged, no receipt',
  supply: '(c) supply — no merged PR',
};
export function renderGreenTriage(result: GreenTriageResult, limit = GREEN_TRIAGE_ROW_LIMIT): string {
  const lines = [`${result.version} green-triage · judge ${result.counts.judge} · evidence ${result.counts.evidence} · supply ${result.counts.supply}`,
    ...result.warnings.map((warning) => `⚠ ${warning}`)];
  for (const bucket of ['judge', 'evidence', 'supply'] as const) {
    const rows = result.rows[bucket];
    const byJudge = bucket === 'judge' && rows.some((row) => row.judge) ? ` (butler ${rows.filter((row) => row.judge === 'butler').length} · JUD ${rows.filter((row) => row.judge === 'JUD').length})` : '';
    lines.push(`${BUCKET_TITLE[bucket]}: ${rows.length}${byJudge}`);
    for (const row of rows.slice(0, limit)) lines.push(`  ${row.id} · ${row.mergedPrs.length ? row.mergedPrs.map((pr) => `#${pr}`).join(' ') : '-'} · ${row.reason}${row.owner ? ` · ${row.owner}` : ''}`);
    if (rows.length > limit) lines.push(`  … ${rows.length - limit} more (--json for all)`);
  }
  return lines.join('\n');
}

export interface GreenTriageReadDeps { gitLog?: () => string; greenLanes?: () => string[]; binding?: () => GreenTriageBinding | undefined;
  /** JUD-LOOP-SIGN: the butler's last-tick.json (parsed) · default = the live one under the instance root. */
  butlerTick?: () => unknown }
/** HQ canonical checkout — used when the current directory is not a full-history clone (a seat cwd, a shallow worker). */
export const HQ_REPO_DIR = join(homedir(), 'elanous-hq/repo.git');

function gitIn(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: (result.stderr || result.error?.message || '').trim() };
}

/** First full-history checkout among cwd and the HQ repo; a shallow one is used only when nothing better exists (and is flagged). */
export function defaultGreenTriageGitLog(candidates: readonly string[] = [process.cwd(), HQ_REPO_DIR]): { log: string; repo: string; shallow: boolean } {
  let fallback: { log: string; repo: string; shallow: boolean } | undefined;
  const errors: string[] = [];
  for (const repo of candidates) {
    if (!existsSync(repo)) continue;
    const log = gitIn(repo, ['log', 'origin/main', '--first-parent', '--format=%H%x09%s']);
    if (!log.ok) { errors.push(`${repo}: ${log.stderr.slice(0, 160)}`); continue; }
    const shallow = gitIn(repo, ['rev-parse', '--is-shallow-repository']).stdout.trim() === 'true';
    if (!shallow) return { log: log.stdout, repo, shallow };
    fallback ??= { log: log.stdout, repo, shallow };
  }
  if (fallback) return fallback;
  throw new Error(`git log origin/main 을 읽을 저장소가 없다 — ${errors.join(' · ') || candidates.join(' · ')}`);
}

/** Local, read-only sources: `git log origin/main` (full-history checkout) and the pregate GREEN lane directory. */
export function readGreenTriageSources(deps: GreenTriageReadDeps = {}): GreenTriageSources {
  let history: GreenTriageSources['history'];
  const log = deps.gitLog ? deps.gitLog() : (() => { const read = defaultGreenTriageGitLog(); history = { repo: read.repo, shallow: read.shallow }; return read.log; })();
  const greenLanes = deps.greenLanes ?? (() => existsSync(PREGATE_GREEN_DIR) ? readdirSync(PREGATE_GREEN_DIR) : []);
  const binding = deps.binding ? deps.binding() : liveGreenTriageBinding();
  const queue = freshButlerQueue((deps.butlerTick ?? liveButlerTick)(), new Date(), loadJudgeQueuePolicy());
  return { merged: parseMergeLog(log), greenLanes: greenLanes(), ...(history ? { history } : {}), ...(binding ? { binding } : {}), butlerQueue: queue.snapshot, butlerQueueNote: queue.note };
}

/** The judge butler's last tick (<instance>/loop-agents/judge-butler/last-tick.json) · unreadable → null. */
export function liveButlerTick(stateRoot?: string): unknown {
  const root = stateRoot ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  try { return JSON.parse(readFileSync(join(root, 'loop-agents', 'judge-butler', 'last-tick.json'), 'utf8')); } catch { return null; }
}

/** The live binding facts — the judge butler's own: its merged-PR cache ⊕ cell-link.jsonl ⊕ the evidence trail (read-only). */
export function liveGreenTriageBinding(stateRoot?: string): GreenTriageBinding {
  const root = stateRoot ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  const cache = readPrMetaCache(root);
  return { meta: (pr) => cache[String(pr)], context: (items) => liveBindingContext(root, items) };
}
