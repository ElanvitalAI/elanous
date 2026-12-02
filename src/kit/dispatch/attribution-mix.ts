// kit/dispatch/attribution-mix — HAND-MIX-FROM-ATTRIBUTION (HAND-CONTRACT §9 · §13).
// Builds the hand × difficulty performance table (land rate · revert rate · review findings) from landing attribution
// fingerprints (Seat · Runtime · Model · Run · Host trailers or legacy 작성:/칸: lines) and computes updated `mix.weights`
// for graphs/policies/dispatch.yaml without changing any routing invariants.
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { cellDifficulty, type DifficultyTier } from '../../seat/model-by-difficulty.js';
import { DISPATCH_TIERS, parseDispatchPolicy, workerKindOf, type DispatchMixPolicy, type DispatchPolicy } from './index.js';

export const UNATTRIBUTED_KIND = 'unattributed';

export interface CommitFingerprint {
  readonly pr: number | null;
  readonly cellId: string | null;
  readonly seat: string | null;
  readonly runtime: string | null;
  readonly model: string | null;
  readonly run: string | null;
  readonly host: string | null;
  readonly isRevert: boolean;
  readonly revertedPr: number | null;
}

export interface AttributionRecord {
  readonly pr?: number | null;
  readonly sha?: string;
  readonly cellId?: string | null;
  readonly paths: readonly string[];
  readonly seat?: string | null;
  readonly runtime?: string | null;
  readonly host?: string | null;
  readonly model?: string | null;
  readonly landed: boolean;
  readonly reverted: boolean;
  readonly reviewFindings: number;
  readonly priorAttempts?: number;
  readonly staleBase?: boolean;
}

export interface HandDifficultyCell {
  readonly tier: DifficultyTier;
  readonly kind: string;
  readonly total: number;
  readonly landed: number;
  readonly reverted: number;
  readonly reviewFindings: number;
  readonly landRate: number;
  readonly revertRate: number;
  readonly reviewFindingRate: number;
  readonly effectiveScore: number;
}

export interface HandDifficultyTable {
  readonly totalRecords: number;
  readonly attributedRecords: number;
  readonly unattributedRecords: number;
  readonly rows: readonly HandDifficultyCell[];
  readonly byTier: Readonly<Record<DifficultyTier, Readonly<Record<string, HandDifficultyCell>>>>;
}

export interface TierMixDecision {
  readonly tier: DifficultyTier;
  readonly current: Readonly<Record<string, number>>;
  readonly proposed: Readonly<Record<string, number>>;
  readonly changed: boolean;
  readonly basis: Readonly<Record<string, 'measured' | 'baseline-low-samples'>>;
}

export interface MixComputation {
  readonly weights: Readonly<Record<DifficultyTier, Readonly<Record<string, number>>>>;
  readonly changed: boolean;
  readonly tiers: Readonly<Record<DifficultyTier, TierMixDecision>>;
}

function normalizeRuntime(raw: string | null): string | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (v === 'codex-cli') return 'codex';
  if (v === 'claude') return 'claude-code';
  return v;
}

function firstMatch(text: string, re: RegExp): string | null {
  const m = re.exec(text);
  return m?.[1]?.trim() ? m[1].trim() : null;
}

/** Parse LAND-AUTHOR-ATTRIBUTION trailers (`Seat:` · `Runtime:` · `Model:` · `Run:` · `Host:`) and legacy `작성:`/`칸:`/`Revert` lines. */
export function parseCommitFingerprint(subject: string, body = ''): CommitFingerprint {
  const full = `${subject}\n${body}`;
  const prMatch = /\(#(\d+)\)\s*$/.exec(subject.trim());
  const pr = prMatch ? Number(prMatch[1]) : null;
  // git's `Revert "…(#N)"` ⊕ the conventional `revert: … #N` / `revert(scope): … #N` subject main actually lands (#40235 · #40642).
  const conventionalRevert = /^revert(?:\([^)]*\))?!?:/i.test(subject.trim());
  const isRevert = /^Revert\s+"/i.test(subject.trim()) || conventionalRevert || /^This reverts commit\s+[0-9a-f]{7,40}/m.test(body);
  const revPrMatch = isRevert ? /Revert\s+"[^"]*\(#(\d+)\)/i.exec(subject) : null;
  const conventionalTarget = conventionalRevert && !revPrMatch
    ? [...subject.matchAll(/#(\d+)/g)].map(m => Number(m[1])).find(n => n !== pr) ?? null
    : null;
  const revertedPr = revPrMatch ? Number(revPrMatch[1]) : conventionalTarget;

  const seat = firstMatch(full, /^Seat:\s*([A-Za-z0-9._:/-]+)\s*$/m)
    ?? firstMatch(full, /^작성:\s*([A-Za-z0-9._:/-]+)\s*$/m);
  const rawRuntime = firstMatch(full, /^Runtime:\s*([A-Za-z0-9._:/-]+)\s*$/m);
  const model = firstMatch(full, /^Model:\s*([A-Za-z0-9._:/-]+)\s*$/m);
  const run = firstMatch(full, /^Run:\s*([A-Za-z0-9._:/-]+)\s*$/m);
  const host = firstMatch(full, /^Host:\s*([A-Za-z0-9._-]+)\s*$/m);
  const cellId = firstMatch(full, /^칸:\s*([A-Za-z0-9][A-Za-z0-9._-]{1,80})\b/m)
    ?? firstMatch(subject, /\(([A-Z][A-Z0-9-]{3,60})\)\s*(?:\(#\d+\))?\s*$/);

  let runtime = normalizeRuntime(rawRuntime);
  if (!runtime && /^Co-Authored-By:\s*Claude\b/im.test(body)) runtime = 'claude-code';
  return { pr, cellId, seat, runtime, model, run, host, isRevert, revertedPr };
}

export type GitLogRunner = (repo: string, args: readonly string[], timeoutMs: number) => { readonly status: number | null; readonly stdout: string };

const defaultGitLog: GitLogRunner = (repo, args, timeoutMs) => {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024, // not-policy: git log stdout buffer cap
  });
  return { status: r.error ? null : r.status, stdout: String(r.stdout ?? '') };
};

export interface CollectGitAttributionOpts {
  readonly ref?: string;
  readonly limit?: number;
  readonly since?: string;
  readonly timeoutMs?: number;
  readonly reviewFindingsByPr?: Readonly<Record<number, number>>;
  readonly git?: GitLogRunner;
}

/** Collect landing attribution records from local `git log` (0 GitHub API calls). Pairs revert commits with reverted PR numbers. */
export function collectGitAttribution(repo: string, opts: CollectGitAttributionOpts = {}): AttributionRecord[] {
  const git = opts.git ?? defaultGitLog;
  const ref = opts.ref ?? 'HEAD';
  const limit = Math.max(1, opts.limit ?? 200);
  // 출처: 내부 문서 `HAND-CONTRACT` §13 — 로컬 git log 단일 호출(네트워크 없음) 상한
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const args = [
    'log', ref, '-n', String(limit),
    ...(opts.since ? [`--since=${opts.since}`] : []),
    '--name-only',
    '--format=%x1e%H%x1f%s%x1f%b%x1f',
  ];
  const r = git(repo, args, timeoutMs);
  if (r.status !== 0) return [];

  interface RawEntry { sha: string; fp: CommitFingerprint; paths: string[] }
  const entries: RawEntry[] = [];
  const revertedPrs = new Set<number>();

  for (const chunk of r.stdout.split('\x1e')) {
    if (!chunk.trim()) continue;
    const parts = chunk.split('\x1f');
    if (parts.length < 4) continue;
    const sha = parts[0]!.trim();
    const subject = parts[1] ?? '';
    const body = parts[2] ?? '';
    const paths = [...new Set((parts[3] ?? '').split('\n').map(s => s.trim()).filter(Boolean))].sort();
    const fp = parseCommitFingerprint(subject, body);
    if (fp.isRevert) {
      if (fp.revertedPr !== null) revertedPrs.add(fp.revertedPr);
      continue;
    }
    entries.push({ sha, fp, paths });
  }

  return entries.map(({ sha, fp, paths }): AttributionRecord => ({
    pr: fp.pr,
    sha,
    cellId: fp.cellId,
    paths,
    seat: fp.seat,
    runtime: fp.runtime,
    host: fp.host,
    model: fp.model,
    landed: true,
    reverted: fp.pr !== null && revertedPrs.has(fp.pr),
    reviewFindings: fp.pr !== null ? Math.max(0, opts.reviewFindingsByPr?.[fp.pr] ?? 0) : 0,
  }));
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;

/** Build the deterministic hand × difficulty table from attribution records using `cellDifficulty` + `workerKindOf`. */
export function buildHandDifficultyTable(
  records: readonly AttributionRecord[],
  policy: DispatchPolicy,
  opts: { readonly localHost?: string } = {},
): HandDifficultyTable {
  const localHost = opts.localHost ?? 'local';
  const revertPenalty = policy.mix?.revertPenalty ?? 0.4;
  const reviewPenalty = policy.mix?.reviewFindingPenalty ?? 0.15;

  const activeKinds = policy.kinds.filter(k => k.status === 'active').map(k => k.id);
  const buckets = new Map<string, { tier: DifficultyTier; kind: string; total: number; landed: number; reverted: number; reviewFindings: number }>();
  for (const tier of DISPATCH_TIERS) {
    for (const kind of [...activeKinds, UNATTRIBUTED_KIND]) {
      buckets.set(`${tier}:${kind}`, { tier, kind, total: 0, landed: 0, reverted: 0, reviewFindings: 0 });
    }
  }

  let attributedRecords = 0;
  let unattributedRecords = 0;
  for (const rec of records) {
    const diff = cellDifficulty({
      cellId: rec.cellId ?? 'ATTRIBUTION-ROW',
      paths: rec.paths,
      ...(rec.priorAttempts !== undefined ? { priorAttempts: rec.priorAttempts } : {}),
      ...(rec.staleBase !== undefined ? { staleBase: rec.staleBase } : {}),
    });
    const resolved = workerKindOf({ runtime: normalizeRuntime(rec.runtime ?? null), host: rec.host ?? null }, policy, localHost);
    const kind = resolved ?? UNATTRIBUTED_KIND;
    if (resolved) attributedRecords++; else unattributedRecords++;
    const key = `${diff.tier}:${kind}`;
    const b = buckets.get(key) ?? { tier: diff.tier, kind, total: 0, landed: 0, reverted: 0, reviewFindings: 0 };
    b.total += 1;
    if (rec.landed) b.landed += 1;
    if (rec.reverted) b.reverted += 1;
    b.reviewFindings += Math.max(0, rec.reviewFindings);
    buckets.set(key, b);
  }

  const rows: HandDifficultyCell[] = [];
  const byTier = { hard: {} as Record<string, HandDifficultyCell>, medium: {} as Record<string, HandDifficultyCell>, easy: {} as Record<string, HandDifficultyCell> };
  for (const b of buckets.values()) {
    const landRate = b.total > 0 ? round4(b.landed / b.total) : 0;
    const revertRate = b.landed > 0 ? round4(b.reverted / b.landed) : 0;
    const reviewFindingRate = b.total > 0 ? round4(b.reviewFindings / b.total) : 0;
    const effectiveScore = b.total > 0 ? round4(clamp01(landRate - revertRate * revertPenalty - reviewFindingRate * reviewPenalty)) : 0;
    const cell: HandDifficultyCell = { ...b, landRate, revertRate, reviewFindingRate, effectiveScore };
    rows.push(cell);
    byTier[b.tier][b.kind] = cell;
  }
  return { totalRecords: records.length, attributedRecords, unattributedRecords, rows, byTier };
}

/** Largest-remainder integer rounding with floor guarantees, summing to exact 100. */
function allocatePercentages(kinds: readonly string[], rawScores: Readonly<Record<string, number>>, floorWeight: number): Record<string, number> {
  const n = kinds.length;
  const floor = Math.min(floorWeight, Math.floor(100 / Math.max(1, n)));
  const remaining = 100 - floor * n;
  const totalScore = kinds.reduce((acc, k) => acc + Math.max(0, rawScores[k] ?? 0), 0);
  const exact = kinds.map((k, idx) => {
    const share = totalScore > 0 ? (Math.max(0, rawScores[k] ?? 0) / totalScore) * remaining : remaining / n;
    const whole = Math.floor(share);
    return { k, idx, whole, frac: share - whole };
  });
  let left = remaining - exact.reduce((acc, x) => acc + x.whole, 0);
  const byFrac = [...exact].sort((a, b) => (b.frac - a.frac) || (a.idx - b.idx));
  for (let i = 0; i < left; i++) byFrac[i % byFrac.length]!.whole += 1;
  const out: Record<string, number> = {};
  for (const x of exact) out[x.k] = floor + x.whole;
  return out;
}

/**
 * Recompute per-tier `mix.weights` from the attribution table:
 * - Only routed active kinds in `policy.route[tier]` participate (routing invariants preserved; easy never gets claude-hand).
 * - Kinds with `total < mix.minSamples` hold their baseline weight ratio (no overfitting on sparse cells).
 * - Kinds with `total >= mix.minSamples` scale by measured `effectiveScore`, floored at `mix.floorWeight`, summing to 100.
 */
export function computeMixWeights(table: HandDifficultyTable, policy: DispatchPolicy): MixComputation {
  const mix: DispatchMixPolicy = policy.mix ?? {
    minSamples: 3, revertPenalty: 0.4, reviewFindingPenalty: 0.15, floorWeight: 5,
    weights: {
      hard: allocatePercentages(policy.route.hard, {}, 5),
      medium: allocatePercentages(policy.route.medium, {}, 5),
      easy: allocatePercentages(policy.route.easy, {}, 5),
    },
  };

  const weights = {} as Record<DifficultyTier, Readonly<Record<string, number>>>;
  const tiers = {} as Record<DifficultyTier, TierMixDecision>;
  let anyChanged = false;

  for (const tier of DISPATCH_TIERS) {
    const routed = policy.route[tier];
    const current = mix.weights[tier];
    const basis: Record<string, 'measured' | 'baseline-low-samples'> = {};
    const measuredKinds: string[] = [];
    const baselineKinds: string[] = [];

    for (const kind of routed) {
      const cell = table.byTier[tier][kind];
      if (cell && cell.total >= mix.minSamples) {
        basis[kind] = 'measured';
        measuredKinds.push(kind);
      } else {
        basis[kind] = 'baseline-low-samples';
        baselineKinds.push(kind);
      }
    }

    let proposed: Record<string, number>;
    if (measuredKinds.length === 0) {
      proposed = { ...current };
    } else if (baselineKinds.length === 0) {
      const scores: Record<string, number> = {};
      for (const kind of routed) {
        // Tiny tie-breaker floor (0.01) ensures zero-score kinds still yield cleanly to floorWeight allocation.
        scores[kind] = Math.max(0.01, table.byTier[tier][kind]?.effectiveScore ?? 0.01);
      }
      proposed = allocatePercentages(routed, scores, mix.floorWeight);
    } else {
      // Partial measurement: hold baseline kinds at their baseline shares, distribute remaining budget across measured kinds.
      const heldSum = baselineKinds.reduce((acc, k) => acc + (current[k] ?? 0), 0);
      const pool = Math.max(measuredKinds.length * Math.min(mix.floorWeight, Math.floor(100 / routed.length)), 100 - heldSum);
      const scores: Record<string, number> = {};
      for (const kind of measuredKinds) scores[kind] = Math.max(0.01, table.byTier[tier][kind]?.effectiveScore ?? 0.01);
      const rawAlloc = allocatePercentages(measuredKinds, scores, Math.min(mix.floorWeight, Math.floor(pool / measuredKinds.length)));
      proposed = {};
      let assigned = 0;
      for (const k of baselineKinds) { proposed[k] = current[k] ?? 0; assigned += proposed[k]!; }
      const rem = 100 - assigned;
      const mExact = measuredKinds.map((k, idx) => {
        const s = (rawAlloc[k]! / 100) * rem;
        return { k, idx, whole: Math.floor(s), frac: s - Math.floor(s) };
      });
      let left = rem - mExact.reduce((a, x) => a + x.whole, 0);
      const sorted = [...mExact].sort((a, b) => (b.frac - a.frac) || (a.idx - b.idx));
      for (let i = 0; i < left; i++) sorted[i % sorted.length]!.whole += 1;
      for (const x of mExact) proposed[x.k] = Math.max(1, x.whole);
      // Re-normalize if max(1) nudged sum off 100.
      const diff = 100 - Object.values(proposed).reduce((a, b) => a + b, 0);
      if (diff !== 0) {
        const donor = routed.find(k => (proposed[k] ?? 0) + diff >= 1) ?? routed[0]!;
        proposed[donor] = (proposed[donor] ?? 0) + diff;
      }
    }

    // Route order, so the written yaml line reads in the same order as route.tiers (a partial tier assigned baseline kinds first).
    proposed = Object.fromEntries(routed.map(k => [k, proposed[k] ?? 0]));
    const changed = routed.some(k => proposed[k] !== current[k]);
    if (changed) anyChanged = true;
    weights[tier] = proposed;
    tiers[tier] = { tier, current, proposed, changed, basis };
  }

  return { weights, changed: anyChanged, tiers };
}

/** Format the hand × difficulty table as a Markdown table for CLI output and PR descriptions. */
export function formatHandDifficultyMarkdown(table: HandDifficultyTable, computed?: MixComputation): string {
  const header = computed
    ? '| tier | worker kind | total | landed | land% | reverts | review findings | score | current% | proposed% | basis |'
    : '| tier | worker kind | total | landed | land% | reverts | review findings | score |';
  const sep = computed
    ? '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|'
    : '|---|---|---:|---:|---:|---:|---:|---:|';
  const lines = [header, sep];
  for (const row of table.rows) {
    if (row.total === 0 && row.kind === UNATTRIBUTED_KIND) continue;
    const base = `| ${row.tier} | ${row.kind} | ${row.total} | ${row.landed} | ${Math.round(row.landRate * 100)}% | ${row.reverted} | ${row.reviewFindings} | ${row.effectiveScore.toFixed(2)} |`;
    if (computed) {
      const td = computed.tiers[row.tier];
      const cur = td.current[row.kind] !== undefined ? `${td.current[row.kind]}%` : '-';
      const prop = td.proposed[row.kind] !== undefined ? `${td.proposed[row.kind]}%` : '-';
      const basis = td.basis[row.kind] ?? '-';
      lines.push(`${base} ${cur} | ${prop} | ${basis} |`);
    } else {
      lines.push(base);
    }
  }
  return lines.join('\n');
}

/** Update ONLY the `mix.weights` lines in `graphs/policies/dispatch.yaml` (preserving comments and formatting) and validate. */
export function renderUpdatedDispatchYaml(
  yamlText: string,
  proposedWeights: Readonly<Record<DifficultyTier, Readonly<Record<string, number>>>>,
): { readonly yaml: string; readonly policy: DispatchPolicy } {
  let out = yamlText;
  for (const tier of DISPATCH_TIERS) {
    const entries = Object.entries(proposedWeights[tier]).map(([k, v]) => `${k}: ${v}`).join(', ');
    const lineRe = new RegExp(`^(\\s*${tier}:\\s*)\\{[^\\n]*\\}(\\s*(?:#.*)?)$`, 'm');
    if (!lineRe.test(out)) throw new Error(`dispatch.yaml: missing mix.weights.${tier} inline mapping`);
    out = out.replace(lineRe, `$1{ ${entries} }$2`);
  }
  const parsed = parseDispatchPolicy(parse(out));
  if (!parsed.policy || parsed.errors.length) {
    throw new Error(`updated dispatch.yaml invalid: ${parsed.errors.join('; ')}`);
  }
  return { yaml: out, policy: parsed.policy };
}

/** One seat registry row as the fingerprint fallback needs it (`<seat-state>/seat-registry.json` · src/loops/seat-registry.ts). */
export interface SeatFingerprintRow {
  readonly address: string;
  readonly runtime?: string;
  readonly host?: string;
  readonly aliases?: readonly string[];
}

/**
 * Squash merges drop most LAND-AUTHOR-ATTRIBUTION trailers, so a landed commit often names only its seat (`작성:` / `Seat:`).
 * Fill the missing runtime / host from that seat's registry row (an alias resolves to its current seat). A trailer present on
 * the commit always wins; a seat with no registry row, or a row without a runtime, stays as it was (unattributed if nothing else).
 */
export function enrichFromSeatRegistry(
  records: readonly AttributionRecord[],
  rows: readonly SeatFingerprintRow[],
  opts: { readonly prHeads?: Readonly<Record<number, string>> } = {},
): AttributionRecord[] {
  const bySeat = new Map<string, SeatFingerprintRow>();
  for (const row of rows) {
    const key = row.address.trim().toUpperCase();
    bySeat.set(key, row);
    for (const alias of row.aliases ?? []) {
      const a = alias.trim().toUpperCase();
      if (!bySeat.has(a)) bySeat.set(a, row);
    }
  }
  return records.map(rec => {
    const seat = rec.seat ?? (rec.pr != null && opts.prHeads?.[rec.pr] ? seatFromBranch(opts.prHeads[rec.pr]!, bySeat) : null);
    if (!seat) return rec;
    const row = bySeat.get(seat.trim().toUpperCase());
    if (!row) return rec;
    const runtime = rec.runtime ?? (row.runtime ? normalizeRuntime(row.runtime) : null);
    const host = rec.host ?? row.host ?? null;
    if (seat === rec.seat && runtime === (rec.runtime ?? null) && host === (rec.host ?? null)) return rec;
    return { ...rec, seat: row.address, runtime, host };
  });
}

/**
 * A PR's head branch names its seat by prefix (`hand-agy-2/…` · `hand08/…` · `tc-cx7/…`). Only a prefix that IS a registry
 * address or alias counts — directly, or with a hyphen between letters and digits (`hand08` → HAND-08). Anything else
 * (`fix/…` · `feat/…`) stays unknown: no guessing.
 */
export function seatFromBranch(head: string, bySeat: ReadonlyMap<string, SeatFingerprintRow>): string | null {
  const prefix = head.split('/')[0]?.trim().toUpperCase() ?? '';
  if (!prefix) return null;
  for (const cand of [prefix, prefix.replace(/([A-Z])(\d)/g, '$1-$2')]) {
    const row = bySeat.get(cand);
    if (row) return row.address.trim().toUpperCase();
  }
  return null;
}
