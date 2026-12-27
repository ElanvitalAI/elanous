// Kit pr-aging — PR-ZOMBIE-AGING (0.3.40 P1 · CEO 11-29 02:3x). One shared routine for «is this open PR still supply?»:
// the land steward's tick (land-graph.tick · src/land-graph/land-graph.ts) ages zombies (draft ⊕ owner card · close
// proposal card) and the throughput controller (src/loops/throughput-controller-live.ts) counts only fresh PRs as pipeline.
// Numbers and the conflict signal names live in graphs/policies/pr-aging.yaml — this file holds none.
//
// S: 11-28 `eln pulse throughput` read «141 waiting»; most were #36xxx–#38xxx PRs untouched for over a week that no longer
//    merged onto main. C: the controller and the land graph counted them as supply. Q: which open PRs are supply, and who acts
//    on the rest? A: supply = not draft ⊕ head updated within supply.fresh_head_max_days; a PR whose head is older than
//    to_draft.head_age_days AND carries a structured «does not merge onto main» signal on that head (a PREGATE-RED receipt step
//    · a land-graph refusal class) becomes a draft with one author card; older than close_proposal.head_age_days → one close
//    proposal card (code never closes — a triage run does).
//
// 세 얼굴: 관측 = the land tick's `aging` list (last-tick.json · ledger rows event «aging») ⊕ the throughput block's
// «좀비 제외» count / 판단 근거 = the YAML ⊕ the head's commit time ⊕ RED receipt steps ⊕ land ledger classes (no text
// heuristics) / 수복과 인계 = a draft is reversible (`gh pr ready <N>`) · unknown head age = fresh (never hidden) · an
// unreadable policy = no aging and no freshness filter (the old count, marked «pr-aging policy» unmeasured).
import { commitTimesBatch, spawnGit } from '../feature-overlap/git.js';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  countDuplicateWorkPairs, duplicateEvidence, extractPrCreatePayload, fileOverlap,
  findDuplicateWorkPrs, injectPrCreateSupersedes, openPrsByCell, parseCreatedPrNumber, planPrCreateSupersede,
  prWorkFingerprint, readCachedOpenPrs,
  type DuplicateWorkGroup, type DuplicateWorkOptions, type DuplicateWorkSummary, type FingerprintPrInput, type PrCreatePayload,
  type PrCreateSupersedeInjection, type WorkFingerprint, type WorkFingerprintKind,
} from './dup-supersede.js';
import { caseFor, isCase, type SmartMergeResult } from '../smart-merge/api.js';

export {
  countDuplicateWorkPairs, duplicateEvidence, extractPrCreatePayload, fileOverlap,
  findDuplicateWorkPrs, injectPrCreateSupersedes, openPrsByCell, parseCreatedPrNumber, planPrCreateSupersede,
  prWorkFingerprint, readCachedOpenPrs,
  type DuplicateWorkGroup, type DuplicateWorkOptions, type DuplicateWorkSummary, type FingerprintPrInput, type PrCreatePayload,
  type PrCreateSupersedeInjection, type WorkFingerprint, type WorkFingerprintKind,
};

export type CardRole = 'author' | 'landing-owner';
export interface PrAgingPolicy {
  readonly supply: { readonly freshHeadMaxDays: number };
  readonly conflict: { readonly pregateRedStages: readonly string[]; readonly landRefusals: readonly string[] };
  readonly toDraft: { readonly headAgeDays: number; readonly requireConflict: boolean; readonly maxPerTick: number; readonly cardTo: readonly CardRole[] };
  readonly closeProposal: { readonly headAgeDays: number; readonly requireConflict: boolean; readonly cardTo: readonly CardRole[] };
}

export const prAgingPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'pr-aging.yaml');

const ROLES: readonly CardRole[] = ['author', 'landing-owner'];

/** Parse the policy text. A missing / invalid value throws (the caller decides what an unreadable policy means). */
export function parsePrAgingPolicy(text: string): PrAgingPolicy {
  const v = parse(text) as Record<string, Record<string, unknown>> | null;
  const num = (sec: string, key: string, min = 1): number => {
    const n = v?.[sec]?.[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min) throw new Error(`pr-aging policy: invalid ${sec}.${key}`);
    return n;
  };
  const bool = (sec: string, key: string): boolean => {
    const b = v?.[sec]?.[key];
    if (typeof b !== 'boolean') throw new Error(`pr-aging policy: invalid ${sec}.${key}`);
    return b;
  };
  const names = (sec: string, key: string): string[] => {
    const a = v?.[sec]?.[key];
    if (!Array.isArray(a) || !a.every(x => typeof x === 'string' && x.length > 0)) throw new Error(`pr-aging policy: invalid ${sec}.${key}`);
    return a as string[];
  };
  const roles = (sec: string): CardRole[] => {
    const a = names(sec, 'card_to');
    if (!a.length || !a.every(r => (ROLES as readonly string[]).includes(r))) throw new Error(`pr-aging policy: invalid ${sec}.card_to`);
    return a as CardRole[];
  };
  const p: PrAgingPolicy = {
    supply: { freshHeadMaxDays: num('supply', 'fresh_head_max_days') },
    conflict: { pregateRedStages: names('conflict', 'pregate_red_stages'), landRefusals: names('conflict', 'land_refusals') },
    toDraft: { headAgeDays: num('to_draft', 'head_age_days'), requireConflict: bool('to_draft', 'require_conflict'), maxPerTick: num('to_draft', 'max_per_tick', 0), cardTo: roles('to_draft') },
    closeProposal: { headAgeDays: num('close_proposal', 'head_age_days'), requireConflict: bool('close_proposal', 'require_conflict'), cardTo: roles('close_proposal') },
  };
  if (p.closeProposal.headAgeDays < p.toDraft.headAgeDays) throw new Error('pr-aging policy: close_proposal.head_age_days < to_draft.head_age_days');
  return p;
}

let memo: { path: string; mtimeMs: number; policy: PrAgingPolicy | null } | null = null;
/** The live policy (re-read when the file changes) · null = unreadable / invalid. */
export function livePrAgingPolicy(path = prAgingPolicyPath()): PrAgingPolicy | null {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo && memo.path === path && memo.mtimeMs === mtimeMs) return memo.policy;
    let policy: PrAgingPolicy | null = null;
    try { policy = parsePrAgingPolicy(readFileSync(path, 'utf8')); } catch { policy = null; }
    memo = { path, mtimeMs, policy };
    return policy;
  } catch { return null; }
}

// ── Head age ────────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
export type HeadAtSource = 'commit' | 'pr-updated';
export interface HeadAt { readonly at: number; readonly source: HeadAtSource }

/** The head's age basis: the head commit's committer time, else the PR's updatedAt (an upper bound on the last push) · null = unknown. */
export function headAtOf(commitMs: number | undefined, updatedAt: string | undefined): HeadAt | null {
  if (typeof commitMs === 'number' && Number.isFinite(commitMs)) return { at: commitMs, source: 'commit' };
  const u = updatedAt ? Date.parse(updatedAt) : NaN;
  return Number.isFinite(u) ? { at: u, source: 'pr-updated' } : null;
}

/** Whole days since the head moved · null = unknown. */
export const headAgeDays = (h: HeadAt | null, nowMs: number): number | null => h === null ? null : Math.max(0, Math.floor((nowMs - h.at) / DAY_MS));

/** Supply: not draft and head updated within supply.fresh_head_max_days (unknown age = fresh — never hidden). */
export function isFreshPr(p: { readonly draft: boolean; readonly headAt: HeadAt | null }, policy: PrAgingPolicy, nowMs: number): boolean {
  if (p.draft) return false;
  const age = headAgeDays(p.headAt, nowMs);
  return age === null || age <= policy.supply.freshHeadMaxDays;
}

/**
 * Committer times of the heads present in the local repo — two git calls, no network: GIT_NO_LAZY_FETCH stops a partial
 * clone from fetching a missing object (a missing head is simply absent from the map). Never throws.
 */
export function headCommitTimes(repo: string, heads: readonly string[], timeoutMs = 30_000): Map<string, number> {
  const out = new Map<string, number>();
  if (!repo) return out;
  // FED-SNAPSHOT-SINGLE-FLIGHT ④ — the one batched reader (kit/feature-overlap/git commitTimesBatch), not a second copy.
  try { for (const [sha, at] of commitTimesBatch(spawnGit, repo, heads, timeoutMs)) if (at !== null) out.set(sha, at); } catch { /* unknown age = fresh */ }
  return out;
}

// ── The zombie judgment ─────────────────────────────────────────────────────────────────────────────────────────────

/** What one open PR's head carries, read from structured sources only. */
export interface ConflictFacts {
  /** names of the failed steps (exit ≠ 0) of this head's PREGATE-RED receipts */
  readonly redFailedSteps: readonly string[];
  /** refusal classes of this head's land-graph ledger `refused` rows */
  readonly landRefusals: readonly string[];
}

/** The «does not merge onto main» evidence of one head · null = none. */
export function conflictEvidence(f: ConflictFacts, policy: PrAgingPolicy): string | null {
  const stage = f.redFailedSteps.find(s => policy.conflict.pregateRedStages.includes(s));
  if (stage) return `pregate RED ${stage}`;
  const cls = f.landRefusals.find(c => policy.conflict.landRefusals.includes(c));
  return cls ? `land refused ${cls}` : null;
}

export type AgingStage = 'to-draft' | 'close-proposal';
export interface AgingInput {
  readonly pr: number; readonly head: string; readonly draft: boolean; readonly author: string;
  readonly headAt: HeadAt | null; readonly conflict: string | null;
}
export interface AgingVerdict {
  readonly pr: number; readonly head: string; readonly stage: AgingStage; readonly ageDays: number;
  readonly basis: HeadAtSource; readonly conflict: string | null; readonly author: string; readonly why: string;
}

/** One verdict per aged PR, oldest head first. Draft first; propose closing on a later tick. Unknown age is never aged. */
export function judgePrAging(prs: readonly AgingInput[], policy: PrAgingPolicy, nowMs: number): AgingVerdict[] {
  const out: AgingVerdict[] = [];
  for (const p of prs) {
    const age = headAgeDays(p.headAt, nowMs);
    if (age === null || p.headAt === null) continue;
    const base = { pr: p.pr, head: p.head, ageDays: age, basis: p.headAt.source, conflict: p.conflict, author: p.author };
    const t = policy.toDraft;
    if (!p.draft && age >= t.headAgeDays && (p.conflict || !t.requireConflict)) {
      out.push({ ...base, stage: 'to-draft', why: `head unchanged ${age}d ≥ ${t.headAgeDays}d${p.conflict ? ` · ${p.conflict}` : ''}` });
      continue;
    }
    const c = policy.closeProposal;
    if (age >= c.headAgeDays && (p.conflict || !c.requireConflict)) {
      out.push({ ...base, stage: 'close-proposal', why: `head unchanged ${age}d ≥ ${c.headAgeDays}d${p.conflict ? ` · ${p.conflict}` : ''}` });
    }
  }
  return out.sort((a, b) => b.ageDays - a.ageDays || a.pr - b.pr);
}

/** The card text of one verdict (the author / the landing owner read it). */
export function agingCard(v: AgingVerdict, title: string): string {
  const head = v.head.slice(0, 12);
  return v.stage === 'to-draft'
    ? `[착지 집사 · PR 노화] #${v.pr} «${title.slice(0, 80)}» @${head} → draft 로 돌림 — ${v.why}. 이어 갈 거면: git fetch && git merge origin/main → push → pregate → gh pr ready ${v.pr} · 버릴 거면 gh pr close ${v.pr}`
    : `[착지 집사 · PR 노화 · 닫기 제안] #${v.pr} «${title.slice(0, 80)}» @${head} — ${v.why}. 코드는 닫지 않는다: 트리아지가 닫는다(gh pr close ${v.pr}) · 살릴 거면 작성자가 main 병합 → push → pregate → gh pr ready ${v.pr}`;
}

// ── Supply ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SupplyPr { readonly pr: number; readonly head: string; readonly draft: boolean; readonly updatedAt?: string }
/** Fresh supply heads (pr → head) ⊕ the non-draft PRs left out as stale (oldest numbers first). No policy = every non-draft PR. */
export function splitSupply(prs: readonly SupplyPr[], commitTimes: ReadonlyMap<string, number>, policy: PrAgingPolicy | null, nowMs: number): { heads: Map<number, string>; stale: number[] } {
  const heads = new Map<number, string>(); const stale: number[] = [];
  for (const p of prs) {
    if (p.draft) continue;
    if (!policy || isFreshPr({ draft: p.draft, headAt: headAtOf(commitTimes.get(p.head), p.updatedAt) }, policy, nowMs)) heads.set(p.pr, p.head);
    else stale.push(p.pr);
  }
  return { heads, stale: stale.sort((a, b) => a - b) };
}

// ── PR triage ───────────────────────────────────────────────────────────────────────────────────────────────────────
// PR-TRIAGE (대표 11-29 21:4x · merges the retired graphs/drafts/draft-cleanup.yaml into this kit's policy): S: 225 of 267 open
// PRs were drafts; 68 of those carried a same-head pregate GREEN receipt and still sat in draft — the land line starved. C: the
// land graph skips drafts, the draft sweep only proposed (shadow by default · never installed), and nobody readied or closed.
// Q: one owner and one classification for every open PR? A: graphs/triggers/pr-triage.yaml (owner loop:train-manager) — a count
// node measures the three KPIs and fires the run node on a breach; the run node classifies each open PR into exactly ONE class
// (triageRows) and acts on it (applyTriage). Numbers = graphs/policies/pr-aging.yaml `triage:`; this file holds none.
//
// 세 얼굴: 관측 = <stateRoot>/land-graph/pr-triage.json (kpi · rows · acted · jobs) ⊕ pr-triage.jsonl (one line per action) /
// 판단 근거 = the YAML ⊕ same-head receipts (GREEN SUMMARY status · RED steps) ⊕ land ledger classes ⊕ the PR's cell status on the
// current board (no text heuristics) / 수복과 인계 = ready and close are reversible (`gh pr ready --undo` · reopen) · conflicts open
// one case to the writer seat (kit/incident · domain pr-triage · its clock and ladder) · an unreadable board never closes.

export interface PrTriagePolicy {
  readonly greenStatuses: readonly string[]; readonly readyBase: string;
  readonly pregateFreshHours: number; readonly inactiveDays: number; readonly candidateIdleHours: number;
  readonly closeCellStatuses: readonly string[]; readonly keepLabels: readonly string[];
  /** Title markers (case-insensitive substrings) that keep a PR like a keep label (land-review-hold.yaml held.title_markers). */
  readonly keepTitleMarkers: readonly string[];
  readonly incidentSignals: { readonly pregateRedStages: readonly string[]; readonly landRefusals: readonly string[] };
  readonly perRun: { readonly ready: number; readonly close: number; readonly pregate: number };
  readonly pregateJobMaxMin: number;
  /** TRIAGE-DUP-EVIDENCE: Jaccard overlap of changed files that makes two same-cell PRs the same work (0..1) */
  readonly duplicate: { readonly minFileOverlap: number };
  readonly kpi: { readonly greenDraftPrsMax: number; readonly inactivePrsMax: number; readonly openPrsMax: number };
  /** PREGATE-AUTO-READY-RESPECTS-REVIEW C9: the hold markers of both auto-ready doors (the pregate door's AUTO_READY_HOLD · one list) —
   *  case-insensitive regexes over the title ⊕ the first `bodyChars` of the body. */
  readonly readyHold: { readonly bodyChars: number; readonly markers: readonly RegExp[] };
  /** PR-TRIAGE-DRAFT-HARVEST: agent drafts whose keep label was put there by the opening agent (not a person) are harvested —
   *  absent = off (every keep label keeps, as before). */
  readonly harvest?: DraftHarvestPolicy;
  /** FLEET-ELANOUS-KEEP-LABEL: the fleet's own draft mark (`elanous:fleet`). Not a keep label — triage counts, pregates and readies it. */
  readonly fleetLabels: readonly string[];
  readonly checkCeiling: number;
  readonly roomMaxAgeMin: number;
  readonly roomLastMaxAgeMin: number;
  readonly unmeasuredCeilingShare: number;
}

/** PR-TRIAGE-DRAFT-HARVEST (12-19 15:2x KST): 499 open drafts · the fleet used to open every draft with `--label elanous:keep`
 *  and this triage read that label as «a person asked to keep it». FLEET-ELANOUS-KEEP-LABEL: new fleet drafts carry
 *  `triage.fleet_labels` (`elanous:fleet`) instead, which is not a keep. A leftover keep label on a draft whose head branch
 *  starts with one of `agentBranchPrefixes` is still the agent's own mark: the draft is sorted by its shape —
 *  working (pushed < idleHours ago) → keep · done (idle · touches a proof file · no RED) → pregate, or ready on a same-head GREEN ·
 *  abandoned (idle ≥ abandonedHours ⊕ cell done / newer same-cell PR) → close proposal (a ledger row, never closed here). */
export interface DraftHarvestPolicy {
  readonly agentBranchPrefixes: readonly string[];
  readonly agentKeepLabels: readonly string[];
  readonly idleHours: number;
  readonly abandonedHours: number;
  readonly proofPaths: readonly RegExp[];
}

/** Parse the `triage:` section of graphs/policies/pr-aging.yaml. A missing / invalid value throws (never defaulted). */
export function parsePrTriagePolicy(text: string): PrTriagePolicy {
  const t = (parse(text) as Record<string, unknown> | null)?.triage as Record<string, unknown> | undefined;
  const sec = (k: string): Record<string, unknown> => {
    const v = k ? t?.[k] : t;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`pr-triage policy: invalid triage${k ? `.${k}` : ''}`);
    return v as Record<string, unknown>;
  };
  const num = (o: Record<string, unknown>, at: string, key: string, min = 0): number => {
    const n = o[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min) throw new Error(`pr-triage policy: invalid ${at}${key}`);
    return n;
  };
  const names = (o: Record<string, unknown>, at: string, key: string): string[] => {
    const a = o[key];
    if (!Array.isArray(a) || !a.length || !a.every(x => typeof x === 'string' && x.length > 0)) throw new Error(`pr-triage policy: invalid ${at}${key}`);
    return a as string[];
  };
  const s = sec(''); const sig = sec('incident_signals'); const per = sec('per_run'); const kpi = sec('kpi'); const dup = sec('duplicate');
  const rh = sec('ready_hold');
  const markers = names(rh, 'triage.ready_hold.', 'markers').map(src => {
    try { return new RegExp(src, 'i'); } catch { throw new Error(`pr-triage policy: invalid triage.ready_hold.markers «${src}»`); }
  });
  const minFileOverlap = num(dup, 'triage.duplicate.', 'min_file_overlap');
  if (minFileOverlap > 1) throw new Error('pr-triage policy: invalid triage.duplicate.min_file_overlap');
  if (typeof s.ready_base !== 'string' || !s.ready_base) throw new Error('pr-triage policy: invalid triage.ready_base');
  return {
    greenStatuses: names(s, 'triage.', 'green_statuses'), readyBase: s.ready_base,
    pregateFreshHours: num(s, 'triage.', 'pregate_fresh_hours', 1), inactiveDays: num(s, 'triage.', 'inactive_days', 1),
    candidateIdleHours: num(s, 'triage.', 'candidate_idle_hours', 1),
    closeCellStatuses: names(s, 'triage.', 'close_cell_statuses'), keepLabels: names(s, 'triage.', 'keep_labels'), keepTitleMarkers: names(s, 'triage.', 'keep_title_markers').map(m => m.toLowerCase()),
    incidentSignals: { pregateRedStages: names(sig, 'triage.incident_signals.', 'pregate_red_stages'), landRefusals: names(sig, 'triage.incident_signals.', 'land_refusals') },
    perRun: { ready: num(per, 'triage.per_run.', 'ready'), close: num(per, 'triage.per_run.', 'close'), pregate: num(per, 'triage.per_run.', 'pregate') },
    pregateJobMaxMin: num(s, 'triage.', 'pregate_job_max_min', 1),
    duplicate: { minFileOverlap },
    kpi: { greenDraftPrsMax: num(kpi, 'triage.kpi.', 'green_draft_prs_max'), inactivePrsMax: num(kpi, 'triage.kpi.', 'inactive_prs_max'), openPrsMax: num(kpi, 'triage.kpi.', 'open_prs_max') },
    readyHold: { bodyChars: num(rh, 'triage.ready_hold.', 'body_chars', 1), markers },
    ...(t?.harvest === undefined ? {} : { harvest: parseHarvest(sec('harvest'), num, names) }),
    fleetLabels: names(s, 'triage.', 'fleet_labels'),
    checkCeiling: num(s, 'triage.', 'check_ceiling'),
    roomMaxAgeMin: num(s, 'triage.', 'room_max_age_min', 1),
    roomLastMaxAgeMin: num(s, 'triage.', 'room_last_max_age_min', 1),
    unmeasuredCeilingShare: (() => {
      const share = num(s, 'triage.', 'unmeasured_ceiling_share');
      if (share <= 0 || share > 1) throw new Error('pr-triage policy: invalid triage.unmeasured_ceiling_share');
      return share;
    })(),
  };
}

function parseHarvest(h: Record<string, unknown>, num: (o: Record<string, unknown>, at: string, key: string, min?: number) => number,
  names: (o: Record<string, unknown>, at: string, key: string) => string[]): DraftHarvestPolicy {
  const at = 'triage.harvest.';
  const idleHours = num(h, at, 'idle_hours'); const abandonedHours = num(h, at, 'abandoned_hours', 1);
  if (abandonedHours <= idleHours) throw new Error('pr-triage policy: triage.harvest.abandoned_hours ≤ idle_hours');
  return {
    agentBranchPrefixes: names(h, at, 'agent_branch_prefixes'), agentKeepLabels: names(h, at, 'agent_keep_labels'), idleHours, abandonedHours,
    proofPaths: names(h, at, 'proof_paths').map(src => {
      try { return new RegExp(src, 'i'); } catch { throw new Error(`pr-triage policy: invalid ${at}proof_paths «${src}»`); }
    }),
  };
}

/** FLEET-ELANOUS-KEEP-LABEL: a fleet-opened draft (its own label, not a human keep). Eligible for ready / pregate / duplicate close. */
export function fleetLabeled(p: Pick<TriagePr, 'labels'>, pol: Pick<PrTriagePolicy, 'fleetLabels'>): boolean {
  return pol.fleetLabels.some(l => p.labels.includes(l));
}
/** A fleet mark never cancels a separate human keep label. */
export function effectiveKeepLabels(pol: Pick<PrTriagePolicy, 'keepLabels' | 'harvest' | 'fleetLabels'>, _fleet: boolean): readonly string[] {
  return pol.keepLabels;
}

/** PR-TRIAGE-DRAFT-HARVEST: true when this PR's only keep is an agent's own keep label on its draft (harvest on · agent branch).
 *  A fleet label is not a keep, so it never makes this true and never shields the draft. */
export function agentKept(p: Pick<TriagePr, 'draft' | 'labels' | 'headRef'>, pol: Pick<PrTriagePolicy, 'keepLabels' | 'harvest' | 'fleetLabels'>): boolean {
  if (fleetLabeled(p, pol)) return false;
  const h = pol.harvest;
  if (!h || !p.draft || !p.headRef || !h.agentBranchPrefixes.some(x => p.headRef!.startsWith(x))) return false;
  const keeps = p.labels.filter(l => pol.keepLabels.includes(l));
  return keeps.length > 0 && keeps.every(l => h.agentKeepLabels.includes(l));
}

/** The live triage policy (re-read every call — a run is minutes apart) · null = unreadable / invalid. */
export function livePrTriagePolicy(path = prAgingPolicyPath()): PrTriagePolicy | null {
  try { return parsePrTriagePolicy(readFileSync(path, 'utf8')); } catch { return null; }
}

/** One open PR as the triage reads it — every field from a structured source (snapshot · receipts · ledger · board). */
export interface TriagePr {
  readonly updatedAt?: string;
  readonly pr: number; readonly head: string; readonly base: string; readonly draft: boolean; readonly title: string;
  readonly labels: readonly string[]; readonly headAt: HeadAt | null;
  /** a land hold on file (eln land hold) */
  readonly held: boolean;
  /** SUMMARY.json status of a same-head PREGATE-GREEN receipt · null = none */
  readonly green: string | null;
  /** when that head first passed (receipt time, ms) · null / absent = unknown */
  readonly greenAt?: number | null;
  /** GitHub says the PR conflicts with its base */
  readonly conflicting?: boolean;
  /** a pregate receipt (GREEN) exists for an OLDER head of this PR */
  readonly olderReceipt: boolean;
  /** failed step names of same-head PREGATE-RED receipts */
  readonly redSteps: readonly string[];
  /** refusal classes of same-head land ledger rows */
  readonly landRefusals: readonly string[];
  /** the PR's cell on the current board · null = no cell · undefined = the board is unreadable */
  readonly cell: { readonly id: string; readonly status: string } | null | undefined;
  /** LAND-STACK-BASE-WAIT: optional resolved state of the PR owning `base` when `base !== readyBase`. */
  readonly baseState?: 'open' | 'merged' | 'closed' | 'unknown';
  readonly basePr?: number;
  /** Optional PR body & head branch for cell/goal work-fingerprint deduplication (DUP-PR-SAME-CELL-SUPERSEDE). */
  readonly body?: string;
  readonly headRef?: string;
  /** changed file paths (TRIAGE-DUP-EVIDENCE: overlap with a newer same-cell PR) · absent = unknown, never duplicate evidence */
  readonly files?: readonly string[];
  /** PREGATE-AUTO-READY-RESPECTS-REVIEW C9: the current head's open review must as the land admission reads it (review-hold.ts
   *  reviewAdmission: review-fail · open core awaiting its delta verdict · an unreadable gate = fail closed) — its why · absent / null =
   *  none (or not read: a non-draft PR is the land graph's). */
  readonly reviewMust?: string | null;
  /** PR-INVENTORY-KPI (kit/pr-aging/inventory): PR creation (ms) · newest same-head PREGATE-RED receipt time (ms) · the current head's
   *  review admission is a FAIL (cls review-fail) — absent / null = unknown (the inventory reads unmeasured, never 0). */
  readonly createdAt?: number | null;
  readonly redAt?: number | null;
  /** a PREGATE-RED receipt taken on this very head (redSteps may also carry an older head's RED reused by patch-id) */
  readonly sameHeadRed?: boolean;
  /** null = the review gate could not be read (unknown) */
  readonly reviewFail?: boolean | null;
}

/** The case ledger domain of triage incidents (kit/incident · the same ladder and clock as land-refusal, its own cases). */
export const TRIAGE_DOMAIN = 'pr-triage';

export type TriageClass = 'keep' | 'close' | 'dup-candidate' | 'land' | 'incident' | 'ready' | 'pregate' | 'candidate' | 'wait' | 'already-done' | 'work-left' | 'record-only';
export interface TriageRow {
  readonly pr: number; readonly head: string; readonly cls: TriageClass; readonly why: string;
  /** Duplicate candidate or superseded close: the newer open PR providing the evidence. */
  readonly dupOf?: number;
  /** incident: the refusal class the case carries (merge-conflict · stale-base-revert · stale-head · base-not-main …) */
  readonly incident?: string;
  /** PREGATE-AUTO-READY-RESPECTS-REVIEW C9: this PR is never readied this run (readyHoldOf) — the smart-merge «up-to-date → ready» step
   *  of an incident row refreshes it without `gh pr ready`. */
  readonly readyHold?: string;
}

const HOUR_MS = 3_600_000;
const ageHours = (p: TriagePr, nowMs: number): number | null => (p.headAt === null ? null : Math.max(0, (nowMs - p.headAt.at) / HOUR_MS));
const greenOf = (p: TriagePr, pol: PrTriagePolicy): boolean => p.green !== null && pol.greenStatuses.includes(p.green);

/** The incident class a head's conflict signal maps to · null = none. */
function triageSignal(p: Pick<TriagePr, 'redSteps' | 'landRefusals'>, pol: PrTriagePolicy): string | null {
  if (p.redSteps.some(s => pol.incidentSignals.pregateRedStages.includes(s))) return 'merge-conflict';
  return p.landRefusals.find(c => pol.incidentSignals.landRefusals.includes(c)) ?? null;
}

/** PREGATE-AUTO-READY-RESPECTS-REVIEW C9: the hold marker text a draft's title ⊕ first body_chars of its body carry (the pregate
 *  door's rule: `title + '\n' + body[:body_chars]` against the same marker list) · null = none. */
export function readyHoldMarker(p: Pick<TriagePr, 'title' | 'body'>, pol: Pick<PrTriagePolicy, 'readyHold'>): string | null {
  const text = `${p.title}\n${(p.body ?? '').slice(0, pol.readyHold.bodyChars)}`;
  for (const re of pol.readyHold.markers) { const m = re.exec(text); if (m) return m[0]; }
  return null;
}
/** PREGATE-AUTO-READY-RESPECTS-REVIEW C9: why this draft is never readied by the triage (a hold marker · the current head's open
 *  review must) · null = it may be readied. The one judgement of the `ready` class, the smart-merge ready step and the KPI. */
export function readyHoldOf(p: Pick<TriagePr, 'title' | 'body' | 'reviewMust' | 'reviewFail'>, pol: Pick<PrTriagePolicy, 'readyHold'>): string | null {
  const marker = readyHoldMarker(p, pol);
  if (marker) return `hold marker «${marker}» (title/body)`;
  if (p.reviewMust) return `open review must on this head — ${p.reviewMust}`;
  return p.reviewFail === true ? 'review FAIL on this head' : null;
}

/** Exactly one row per open PR (numbers ascending · a PR listed twice is classified once). Order of the classes: policy header. */
export function triageIndex(prs: readonly TriagePr[], pol: PrTriagePolicy) {
  const byHead = new Map<string, number>();
  for (const p of prs) byHead.set(p.head, (byHead.get(p.head) ?? 0) + 1);
  // DUP-PR-SAME-CELL-SUPERSEDE ⊕ TRIAGE-DUP-EVIDENCE (12-03): an older open PR of the same cell is a duplicate only with
  // duplicate evidence against a newer one (findDuplicateWorkPrs · policy triage.duplicate) — distinct PRs under one umbrella
  // cell are a stack and both stay. A duplicate is closed only as a draft with no same-head GREEN; otherwise dup-candidate.
  const supersededBy = new Map<number, { by: number; kind: WorkFingerprintKind; id: string; why: string }>();
  // PR-TRIAGE-DRAFT-HARVEST: an agent's own keep label does not shield its draft from duplicate evidence (harvestRow proposes, never closes).
  const h = pol.harvest;
  const dupInput = h ? prs.map(p => (agentKept(p, pol) ? { ...p, labels: p.labels.filter(l => !h.agentKeepLabels.includes(l)) } : p)) : prs;
  for (const g of findDuplicateWorkPrs(dupInput, { keepLabels: pol.keepLabels, minFileOverlap: pol.duplicate.minFileOverlap })) {
    for (const oldPr of g.superseded) supersededBy.set(oldPr, { by: g.evidence[oldPr]!.by, kind: g.kind, id: g.id, why: g.evidence[oldPr]!.why });
  }
  return { byHead, supersededBy };
}

/** Fleet shards share a snapshot index and own non-drafts as well as drafts. */
export function triageRows(prs: readonly TriagePr[], pol: PrTriagePolicy, nowMs: number, snapshot?: ReturnType<typeof triageIndex>): TriageRow[] {
  const { byHead, supersededBy } = snapshot ?? triageIndex(prs, pol);
  const seen = new Set<number>();
  const out: TriageRow[] = [];
  for (const p of [...prs].sort((a, b) => a.pr - b.pr)) {
    if (seen.has(p.pr)) continue;
    seen.add(p.pr);
    const row = (cls: TriageClass, why: string, incident?: string, dupOf?: number, readyHold?: string | null) => out.push({ pr: p.pr, head: p.head, cls, why,
      ...(incident ? { incident } : {}), ...(dupOf !== undefined ? { dupOf } : {}), ...(readyHold ? { readyHold } : {}) });
    const age = ageHours(p, nowMs);
    const green = greenOf(p, pol);
    const fleet = fleetLabeled(p, pol);
    const keepLabel = p.labels.find(l => effectiveKeepLabels(pol, fleet).includes(l));
    const keepTitle = pol.keepTitleMarkers.find(m => p.title.toLowerCase().includes(m));
    // A fleet label does not override any separate keep label.
    const harvest = pol.harvest && !keepTitle && !p.held && !fleet && agentKept(p, pol) ? pol.harvest : null;
    if (harvest) { harvestRow(p, pol, harvest, age, green, supersededBy.get(p.pr)?.by, row); continue; }
    // HELD-PR-IS-CHECKED-TOO (12-26: 46 of 48 held PRs that waited to be read had never been checked). A hold stops the landing, not the measuring: whoever
    // reads the PR needs its result. Only the first check of a head, however old it is; it stays held and is never readied, closed or landed here.
    if (p.held && !keepLabel && !keepTitle && p.green === null && !p.redSteps.length) { row('pregate', 'land hold · this head was never checked'); continue; }
    if (keepLabel || keepTitle || p.held) { row('keep', keepLabel ? `label ${keepLabel}` : keepTitle ? `title ${keepTitle}` : 'land hold'); continue; }
    const dup = supersededBy.get(p.pr);
    if (dup) {
      const evidence = `same ${dup.kind} ${dup.id} · ${dup.why}`;
      if (green || !p.draft) { row('dup-candidate', `possible duplicate of #${dup.by} (${evidence}) · ${green ? `same-head GREEN ${p.green}` : 'not draft'} — never auto-closed`, undefined, dup.by); continue; }
      row('close', `superseded by #${dup.by} (${evidence})`, undefined, dup.by);
      continue;
    }
    if (age !== null && age >= pol.inactiveDays * 24 && !green) {
      const days = Math.floor(age / 24);
      if (p.cell === undefined) { row('keep', `head ${days}d unchanged · board unreadable — cell status unknown, not closed`); continue; }
      if (p.cell && !pol.closeCellStatuses.includes(p.cell.status)) { row('keep', `head ${days}d unchanged · cell ${p.cell.id} ${p.cell.status} (in progress) — not closed`); continue; }
      if (p.cell) { row('keep', `head ${days}d unchanged · cell ${p.cell.id} ${p.cell.status} — completion alone does not prove this PR is done`); continue; }
      row('close', `head ${days}d unchanged ≥ ${pol.inactiveDays}d · no cell · no same-head GREEN`);
      continue;
    }
    if (!snapshot && !p.draft) { row('land', 'not draft — the land graph decides it'); continue; }
    const sig = triageSignal(p, pol);
    if (sig) { row('incident', `${p.draft ? 'draft' : 'open'} · ${sig} on this head`, sig, undefined, readyHoldOf(p, pol)); continue; }
    if (green && p.base !== pol.readyBase) {
      if (p.baseState === 'open') { row('wait', `waits-on-base${p.basePr !== undefined ? ` #${p.basePr}` : ''} (${p.base})`); continue; }
      if (p.baseState === 'merged') { row('wait', `base${p.basePr !== undefined ? ` #${p.basePr}` : ''} merged (${p.base}) — awaiting retarget to ${pol.readyBase}`); continue; }
      if (p.baseState === 'closed') { row('candidate', `base PR${p.basePr !== undefined ? ` #${p.basePr}` : ''} (${p.base}) closed without merge — close candidate`); continue; }
      row('incident', `GREEN ${p.green} but base ${p.base} ≠ ${pol.readyBase}`, 'base-not-main');
      continue;
    }
    if (green) {
      // PREGATE-AUTO-READY-RESPECTS-REVIEW C9: the pregate door's hold rule ⊕ the land admission's open must — never `gh pr ready`.
      const hold = readyHoldOf(p, pol);
      if (hold) { row('keep', `same-head GREEN ${p.green} · not readied: ${hold}`.slice(0, 300)); continue; }
      row('ready', `same-head GREEN ${p.green}`);
      continue;
    }
    const fresh = age === null || age <= pol.pregateFreshHours;
    if (fresh && !p.redSteps.length) { row('pregate', `no same-head receipt · head ${age === null ? 'age unknown' : `${Math.floor(age)}h`} ≤ ${pol.pregateFreshHours}h`); continue; }
    if (!fresh && p.olderReceipt && !p.redSteps.length) { row('incident', `receipt only for an older head · head ${Math.floor(age!)}h unchanged > ${pol.pregateFreshHours}h`, 'stale-head'); continue; }
    if (p.cell === null && ((byHead.get(p.head) ?? 0) > 1 || (age !== null && age >= pol.candidateIdleHours))) {
      row('candidate', (byHead.get(p.head) ?? 0) > 1 ? 'no cell · same head as another open PR' : `no cell · head ${Math.floor(age!)}h unchanged ≥ ${pol.candidateIdleHours}h`);
      continue;
    }
    // PR-TRIAGE-COUNT-FINISHES: a draft that no gate ever looked at is not old news after a day.
    if (p.draft && !p.olderReceipt && !p.redSteps.length && age !== null && age < pol.candidateIdleHours) { row('pregate', `no receipt of any head · head ${Math.floor(age)}h < ${pol.candidateIdleHours}h`); continue; }
    row('wait', p.redSteps.length ? `pregate RED on this head (${p.redSteps.join(', ')}) — the author's` : 'nothing to do this run');
  }
  return out;
}

/** PR-TRIAGE-DRAFT-HARVEST: one class for an agent-kept draft (see DraftHarvestPolicy). Never `close` — an abandoned draft is a
 *  close proposal (`candidate` · the run ledger keeps the row) so a person or the owner closes it. */
function harvestRow(p: TriagePr, pol: PrTriagePolicy, h: DraftHarvestPolicy, age: number | null, green: boolean, newerSameWork: number | undefined,
  row: (cls: TriageClass, why: string, incident?: string, dupOf?: number, readyHold?: string | null) => void): void {
  // Order (review r1): a hold first (never proposed, never readied) · working · abandoned · conflict · RED · proof — GREEN readies last.
  const hold = readyHoldOf(p, pol);
  if (hold) { row('keep', `harvest: kept: ${hold}`.slice(0, 300)); return; }
  if (age === null || age < h.idleHours) { row('keep', `harvest: agent draft pushed ${age === null ? '(age unknown)' : `${Math.floor(age * 10) / 10}h`} ago < ${h.idleHours}h — still working`); return; }
  const doneCell = p.cell && pol.closeCellStatuses.includes(p.cell.status) ? p.cell : null;
  if (age >= h.abandonedHours && (doneCell || newerSameWork !== undefined)) {
    row('candidate', `harvest: close proposal — agent draft idle ${Math.floor(age)}h ≥ ${h.abandonedHours}h · ${doneCell ? `cell ${doneCell.id} ${doneCell.status}` : `superseded by #${newerSameWork}`}`);
    return;
  }
  const proof = (p.files ?? []).find(f => h.proofPaths.some(re => re.test(f)));
  const sig = triageSignal(p, pol);
  // the smart-merge «up-to-date → ready» step of an incident row must not ready what harvest would not (readyHold withholds gh pr ready)
  if (sig) { row('incident', `harvest: draft · ${sig} on this head`, sig, undefined, 'harvest: ready only on a same-head GREEN with a proof file'); return; }
  if (p.redSteps.length) { row('wait', `harvest: pregate RED on this head (${p.redSteps.join(', ')}) — the author's`); return; }
  if (!proof) { row('keep', `harvest: agent draft idle ${Math.floor(age)}h · no proof file (scene / test) — not done`); return; }
  if (p.base !== pol.readyBase) { row('keep', `harvest: base ${p.base} ≠ ${pol.readyBase}`); return; }
  if (green) { row('ready', `harvest: done agent draft · proof ${proof} · same-head GREEN ${p.green}`); return; }
  row('pregate', `harvest: done-shape agent draft · idle ${Math.floor(age)}h ≥ ${h.idleHours}h · proof ${proof} · no receipt — pregate, then ready on GREEN`);
}

export interface TriageKpi {
  readonly green_draft_prs: number; readonly inactive_prs: number; readonly open_prs: number;
  /** KPI names whose value is above the policy maximum */
  readonly breaches: readonly string[];
}
/** The three KPIs over the open set: drafts (not kept) with a same-head GREEN on the ready base and no conflict · heads unchanged ≥
 *  inactive_days · open PRs. `minus` = PR numbers the run just readied / closed (counted as gone). */
export function triageKpi(prs: readonly TriagePr[], pol: PrTriagePolicy, nowMs: number, minus: { readied?: readonly number[]; closed?: readonly number[] } = {},
  /** open PRs this run had no time to read: they are open all the same */ unanswered = 0): TriageKpi {
  const closed = new Set(minus.closed ?? []); const readied = new Set(minus.readied ?? []);
  const open = [...new Map(prs.map(p => [p.pr, p] as const)).values()].filter(p => !closed.has(p.pr));
  const working = (p: TriagePr) => { const a = ageHours(p, nowMs); return a === null || a < pol.harvest!.idleHours; }; // harvest: a hand still pushing
  // A fleet label does not override any separate keep label.
  const kept = (p: TriagePr) => {
    const fleet = fleetLabeled(p, pol);
    const keep = p.labels.some(l => effectiveKeepLabels(pol, fleet).includes(l));
    return p.held || (keep && (fleet || !agentKept(p, pol) || working(p))) || pol.keepTitleMarkers.some(m => p.title.toLowerCase().includes(m))
      || readyHoldOf(p, pol) !== null; // a kept PR is never acted on — not counted as waiting (C9: a ready-held draft is not «waiting for ready»)
  };
  const greenDrafts = open.filter(p => p.draft && !kept(p) && !readied.has(p.pr) && greenOf(p, pol) && p.base === pol.readyBase && !triageSignal(p, pol)).length;
  const inactive = open.filter(p => { const a = ageHours(p, nowMs); return a !== null && a >= pol.inactiveDays * 24; }).length;
  const k = { green_draft_prs: greenDrafts, inactive_prs: inactive, open_prs: open.length + unanswered };
  const breaches = [
    ...(k.green_draft_prs > pol.kpi.greenDraftPrsMax ? ['green_draft_prs'] : []),
    ...(k.inactive_prs > pol.kpi.inactivePrsMax ? ['inactive_prs'] : []),
    ...(k.open_prs > pol.kpi.openPrsMax ? ['open_prs'] : []),
  ];
  return { ...k, breaches };
}

/** The close comment (the PR's author reads it on GitHub). */
function triageCloseComment(r: TriageRow): string {
  return `[train-manager · PR triage] closed — ${r.why}. Reopen to keep it: merge origin/main → push → pregate --light → gh pr ready ${r.pr}.`;
}

export interface TriageJob { readonly pr: number; readonly head: string; readonly at: string; readonly pid?: number; readonly log?: string }
export interface TriageDeletionLinesResult {
  readonly ok: boolean;
  readonly appended: readonly string[];
  readonly genuine: number;
  readonly why?: string;
}
export interface TriageEffects {
  expired?(): boolean;
  ready(pr: number): { ok: boolean; why?: string };
  currentHead?(pr: number): string | null;
  close(pr: number, comment: string): { ok: boolean; why?: string };
  /** TRIAGE-DUP-EVIDENCE: one PR comment (dup-candidate «possible duplicate of #N — keep or close?») · absent = not posted */
  comment?(pr: number, body: string): { ok: boolean; why?: string };
  /** Deliver a one-line supersession incident to the author and OP before closing. */
  notifySuperseded?(row: TriageRow): { ok: boolean; why?: string };
  launchPregate(pr: number): { ok: boolean; pid?: number; log?: string; why?: string };
  alive(pid: number): boolean;
  /** Open / keep / resolve the cases of this run's incident rows (kit/incident · domain pr-triage) · null = no incident policy. */
  incidents(rows: readonly TriageRow[]): { opened: readonly string[]; open: number } | null;
  /** SMART-MERGE-TRIAGE-C-WIRE: run kit/smart-merge refresh ladder on class-c rows (`merge-conflict` | `stale-base-revert`) before raising author incidents. */
  smartMergeRefresh?(row: TriageRow): Promise<SmartMergeResult> | SmartMergeResult;
  /** SMART-MERGE-TRIAGE-C-WIRE: run `deletionLines` and auto-append intentional deletion lines to the PR body for `stale-base-revert` rows. */
  appendDeletionLines?(row: TriageRow): Promise<TriageDeletionLinesResult> | TriageDeletionLinesResult;
}
export type TriageActState = 'readied' | 'closed' | 'commented' | 'commented-before' | 'launched' | 'running' | 'launched-before' | 'refreshed' | 'case' | 'deferred' | 'failed';

/** The dup-candidate comment (the PR's author reads it on GitHub) — a question, never a close. */
function triageDupComment(r: TriageRow): string {
  return `[train-manager · PR triage] possible duplicate of #${r.dupOf} — keep or close? ${r.why}. Not closed: add the elanous:keep label to keep both, or close the one that is redundant.`;
}
const DUP_NOTE = 'dup:';
/**
 * dup-candidate: one comment per PR head (the book key `dup:<pr>@<head>` · kept while that head is open). Never closes.
 * Not counted against the per-run close cap.
 */
function noteDupCandidate(r: TriageRow, fx: TriageEffects, book: Record<string, TriageJob>, now: Date, act: (state: TriageActState, why: string) => void): void {
  const k = `${DUP_NOTE}${r.pr}@${r.head}`;
  if (book[k]) { act('commented-before', `${r.why} · commented ${book[k]!.at}`); return; }
  if (!fx.comment) { act('deferred', `${r.why} · no comment door`); return; }
  let res: { ok: boolean; why?: string };
  try { res = fx.comment(r.pr, triageDupComment(r)); } catch (e) { res = { ok: false, why: String(e).slice(0, 160) }; }
  if (!res.ok) { act('failed', `${r.why} · ${res.why ?? 'comment failed'}`); return; }
  book[k] = { pr: r.pr, head: r.head, at: now.toISOString() };
  act('commented', r.why);
}
const SUPERSEDE_NOTICE = 'supersede:';

function triageJobHead(key: string): string {
  if (key.startsWith(SUPERSEDE_NOTICE)) return key.slice(key.lastIndexOf(':') + 1);
  return key.startsWith(DUP_NOTE) ? key.slice(DUP_NOTE.length) : key;
}

function closeTriagePr(r: TriageRow, fx: TriageEffects, book: Record<string, TriageJob>, now: Date): { ok: boolean; why?: string } {
  if (r.dupOf !== undefined) {
    const key = `${SUPERSEDE_NOTICE}${r.dupOf}:${r.pr}@${r.head}`;
    if (!book[key]) {
      const notice = fx.notifySuperseded?.(r);
      if (!notice?.ok) return { ok: false, why: notice?.why ?? 'supersession notice unavailable' };
      book[key] = { pr: r.pr, head: r.head, at: now.toISOString() };
    }
  }
  return fx.close(r.pr, triageCloseComment(r));
}
export interface TriageAct { readonly pr: number; readonly head: string; readonly cls: TriageClass; readonly state: TriageActState; readonly why: string }

/** Class-c incident signals handled first by the kit/smart-merge refresh ladder before author escalation. */
export const TRIAGE_CLASS_C_INCIDENTS: readonly string[] = ['merge-conflict', 'stale-base-revert'];

export interface TriageSmartMergeSummary {
  readonly attempted: number;
  readonly resolved: number;
  readonly deletionLinesAppended: number;
  readonly escalated: number;
  readonly deferred: number;
}

/**
 * Act on the rows: ready / close / pregate (capped per run by per_run) · incident rows go to the case ledger in one batch.
 * One action per PR (the rows are one per PR). A pregate is launched once per head (jobs = the previous runs' book · returned
 * pruned to the open heads). An effect that throws counts as failed and is retried by the next run.
 */
export function applyTriage(rows: readonly TriageRow[], pol: PrTriagePolicy, fx: TriageEffects, jobs: Readonly<Record<string, TriageJob>>, now: Date, roomWhy?: string, roomAlreadyFree = false): { acts: TriageAct[]; jobs: Record<string, TriageJob>; incidents: { opened: readonly string[]; open: number } | null } {
  const acts: TriageAct[] = [];
  const key = (pr: number, head: string) => `${pr}@${head}`;
  const book: Record<string, TriageJob> = {};
  const openHeads = new Set(rows.map(r => key(r.pr, r.head)));
  for (const [k, j] of Object.entries(jobs)) if (openHeads.has(triageJobHead(k))) book[k] = j;
  const tryFx = <T extends { ok: boolean; why?: string }>(f: () => T): T | { ok: false; why: string } => { try { return f(); } catch (e) { return { ok: false, why: String(e).slice(0, 160) }; } };
  const done = { ready: 0, close: 0, pregate: 0 };
  const running = () => Object.values(book).filter(j => j.pid !== undefined && fx.alive(j.pid) && now.getTime() - Date.parse(j.at) < pol.pregateJobMaxMin * 60_000).length;
  const busy = roomAlreadyFree ? 0 : running(); // before this run: what it launches itself is counted in done
  for (const r of rows) {
    const act = (state: TriageActState, why: string) => acts.push({ pr: r.pr, head: r.head, cls: r.cls, state, why });
    if (fx.expired?.() && (r.cls === 'ready' || r.cls === 'close' || r.cls === 'pregate')) {
      act('deferred', 'No time left (0)'); continue;
    }
    if (r.cls === 'ready' || r.cls === 'close') {
      if (done[r.cls] >= pol.perRun[r.cls]) { act('deferred', `${r.why} · per-run cap ${pol.perRun[r.cls]}`); continue; }
      if (r.cls === 'ready' && fx.currentHead) {
        const cur = fx.currentHead(r.pr);
        if (cur !== null && cur !== r.head) { act('deferred', `${r.why} · head moved to ${cur.slice(0, 12)}`); continue; }
      }
      const res = r.cls === 'ready' ? tryFx(() => fx.ready(r.pr)) : tryFx(() => closeTriagePr(r, fx, book, now));
      if (!res.ok) { act('failed', `${r.why} · ${res.why ?? 'gh failed'}`); continue; }
      done[r.cls] += 1;
      act(r.cls === 'ready' ? 'readied' : 'closed', r.why);
      continue;
    }
    if (r.cls === 'dup-candidate') { noteDupCandidate(r, fx, book, now, act); continue; }
    if (r.cls === 'pregate') {
      const prev = book[key(r.pr, r.head)];
      if (prev) { act(prev.pid !== undefined && fx.alive(prev.pid) ? 'running' : 'launched-before', `pregate launched ${prev.at}${prev.log ? ` · ${prev.log}` : ''}`); continue; }
      if (done.pregate + busy >= pol.perRun.pregate) { act('deferred', `${r.why} · ${roomWhy ?? `pregate cap ${pol.perRun.pregate}`}`); continue; }
      const res = tryFx(() => fx.launchPregate(r.pr));
      if (!res.ok) { act('failed', `${r.why} · ${res.why ?? 'launch failed'}`); continue; }
      const l = res as { pid?: number; log?: string };
      book[key(r.pr, r.head)] = { pr: r.pr, head: r.head, at: now.toISOString(), ...(l.pid !== undefined ? { pid: l.pid } : {}), ...(l.log ? { log: l.log } : {}) };
      done.pregate += 1;
      act('launched', roomWhy && (roomWhy.includes('room not measured') || roomWhy.includes('last measured')) ? `${r.why} · ${roomWhy}` : r.why);
    }
  }
  const inc = rows.filter(r => r.cls === 'incident');
  let incidents: { opened: readonly string[]; open: number } | null = null;
  try { incidents = fx.incidents(inc); } catch (e) { for (const r of inc) acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: 'failed', why: `${r.why} · case ledger: ${String(e).slice(0, 120)}` }); return { acts, jobs: book, incidents: null }; }
  for (const r of inc) acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: incidents ? 'case' : 'failed', why: incidents ? `${r.why} · case pr-${r.pr}-${r.incident}` : `${r.why} · no incident policy` });
  return { acts, jobs: book, incidents };
}

/**
 * SMART-MERGE-TRIAGE-C-WIRE (0.4.2 P0 · OP):
 * Runs the `kit/smart-merge` refresh ladder (and `deletionLines` PR-body auto-declaration for
 * intentional deletions) on class-c incident rows (`merge-conflict` · `stale-base-revert`) BEFORE
 * escalating to author incidents via `kit/incident`:
 *   - `stale-base-revert` with all deletions judged intentional → append declaration lines → queue pregate (0 incidents)
 *   - `merged` / `rebuilt` → queue `pregate --light` on the new head (0 incidents)
 *   - `already-on-main` → ready/refreshed (0 incidents)
 *   - failure (`isCase(res)` = conflict · guard · needs-force · needs-llm · error) → `caseFor` → 1 `kit/incident`
 *   - transient (`busy` · `head-moved` · `skipped`) → `deferred` for next tick (0 false incidents)
 */
export async function applyTriageWithSmartMerge(
  rows: readonly TriageRow[],
  pol: PrTriagePolicy,
  fx: TriageEffects,
  jobs: Readonly<Record<string, TriageJob>>,
  now: Date,
): Promise<{
  acts: TriageAct[];
  jobs: Record<string, TriageJob>;
  incidents: { opened: readonly string[]; open: number } | null;
  smartMerge: TriageSmartMergeSummary;
}> {
  const acts: TriageAct[] = [];
  const key = (pr: number, head: string) => `${pr}@${head}`;
  const book: Record<string, TriageJob> = {};
  const openHeads = new Set(rows.map(r => key(r.pr, r.head)));
  for (const [k, j] of Object.entries(jobs)) if (openHeads.has(triageJobHead(k))) book[k] = j;
  const tryFx = <T extends { ok: boolean; why?: string }>(f: () => T): T | { ok: false; why: string } => {
    try { return f(); } catch (e) { return { ok: false, why: String(e).slice(0, 160) }; }
  };
  const done = { ready: 0, close: 0, pregate: 0 };
  const running = () => Object.values(book).filter(j => j.pid !== undefined && fx.alive(j.pid) && now.getTime() - Date.parse(j.at) < pol.pregateJobMaxMin * 60_000).length;

  const queuePregate = (prNum: number, headSha: string, cls: TriageClass, whyPrefix: string): void => {
    const prev = book[key(prNum, headSha)];
    if (prev) {
      acts.push({ pr: prNum, head: headSha, cls, state: prev.pid !== undefined && fx.alive(prev.pid) ? 'running' : 'launched-before', why: `${whyPrefix} · pregate launched ${prev.at}${prev.log ? ` · ${prev.log}` : ''}` });
      return;
    }
    if (done.pregate >= pol.perRun.pregate || running() >= pol.perRun.pregate) {
      acts.push({ pr: prNum, head: headSha, cls, state: 'deferred', why: `${whyPrefix} · pregate cap ${pol.perRun.pregate}` });
      return;
    }
    const res = tryFx(() => fx.launchPregate(prNum));
    if (!res.ok) {
      acts.push({ pr: prNum, head: headSha, cls, state: 'failed', why: `${whyPrefix} · ${res.why ?? 'launch failed'}` });
      return;
    }
    const l = res as { pid?: number; log?: string };
    book[key(prNum, headSha)] = { pr: prNum, head: headSha, at: now.toISOString(), ...(l.pid !== undefined ? { pid: l.pid } : {}), ...(l.log ? { log: l.log } : {}) };
    done.pregate += 1;
    acts.push({ pr: prNum, head: headSha, cls, state: 'launched', why: whyPrefix });
  };

  for (const r of rows) {
    const act = (state: TriageActState, why: string) => acts.push({ pr: r.pr, head: r.head, cls: r.cls, state, why });
    if (r.cls === 'ready' || r.cls === 'close') {
      if (done[r.cls] >= pol.perRun[r.cls]) { act('deferred', `${r.why} · per-run cap ${pol.perRun[r.cls]}`); continue; }
      const res = r.cls === 'ready' ? tryFx(() => fx.ready(r.pr)) : tryFx(() => closeTriagePr(r, fx, book, now));
      if (!res.ok) { act('failed', `${r.why} · ${res.why ?? 'gh failed'}`); continue; }
      done[r.cls] += 1;
      act(r.cls === 'ready' ? 'readied' : 'closed', r.why);
      continue;
    }
    if (r.cls === 'dup-candidate') { noteDupCandidate(r, fx, book, now, act); continue; }
    if (r.cls === 'pregate') {
      queuePregate(r.pr, r.head, r.cls, r.why);
    }
  }

  let attempted = 0;
  let resolved = 0;
  let deletionLinesAppended = 0;
  let escalated = 0;
  let deferred = 0;

  const inc = rows.filter(r => r.cls === 'incident');
  const remainingIncidents: TriageRow[] = [];

  for (const r of inc) {
    const isClassC = r.incident !== undefined && TRIAGE_CLASS_C_INCIDENTS.includes(r.incident);
    if (!isClassC) {
      remainingIncidents.push(r);
      continue;
    }

    // 1. For stale-base-revert, check intentional deletions first and auto-append declaration lines to the PR body.
    if (r.incident === 'stale-base-revert' && fx.appendDeletionLines) {
      try {
        const del = await fx.appendDeletionLines(r);
        if (del.ok && del.appended.length > 0 && del.genuine === 0) {
          deletionLinesAppended += del.appended.length;
          resolved += 1;
          queuePregate(r.pr, r.head, r.cls, `${r.why} · deletionLines appended (${del.appended.length}) → pregate`);
          continue;
        }
      } catch {
        // Fall through to smart-merge refresh ladder or incident escalation.
      }
    }

    if (!fx.smartMergeRefresh) {
      remainingIncidents.push(r);
      continue;
    }

    attempted += 1;
    let res: SmartMergeResult;
    try {
      res = await fx.smartMergeRefresh(r);
    } catch (e) {
      res = { result: 'error', why: String(e).slice(0, 200) };
    }

    if (res.result === 'merged' || res.result === 'rebuilt') {
      resolved += 1;
      const nextHead = 'newHead' in res && typeof res.newHead === 'string' && res.newHead ? res.newHead : r.head;
      queuePregate(r.pr, nextHead, r.cls, `smart-merge ${res.result} → pregate`);
      continue;
    }
    if (res.result === 'up-to-date') {
      resolved += 1;
      // PREGATE-AUTO-READY-RESPECTS-REVIEW C9: a held draft is refreshed, never readied.
      if (r.readyHold) { acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: 'refreshed', why: `smart-merge up-to-date · not readied: ${r.readyHold}`.slice(0, 300) }); continue; }
      if (done.ready < pol.perRun.ready) {
        const readyRes = tryFx(() => fx.ready(r.pr));
        if (readyRes.ok) {
          done.ready += 1;
          acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: 'readied', why: 'smart-merge up-to-date → ready' });
          continue;
        }
      }
      acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: 'refreshed', why: 'smart-merge up-to-date' });
      continue;
    }
    if (isCase(res)) {
      escalated += 1;
      const c = caseFor(r.pr, null, res);
      remainingIncidents.push({
        ...r,
        why: `${r.why} · ${c.why} (${c.detail.slice(0, 120)})`,
      });
      continue;
    }
    // Transient (busy · head-moved · skipped): defer without raising a false author incident.
    deferred += 1;
    acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: 'deferred', why: `${r.why} · smart-merge ${res.result}` });
  }

  let incidents: { opened: readonly string[]; open: number } | null = null;
  try {
    incidents = fx.incidents(remainingIncidents);
  } catch (e) {
    for (const r of remainingIncidents) {
      acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: 'failed', why: `${r.why} · case ledger: ${String(e).slice(0, 120)}` });
    }
    return {
      acts,
      jobs: book,
      incidents: null,
      smartMerge: { attempted, resolved, deletionLinesAppended, escalated, deferred },
    };
  }
  for (const r of remainingIncidents) {
    acts.push({
      pr: r.pr,
      head: r.head,
      cls: r.cls,
      state: incidents ? 'case' : 'failed',
      why: incidents ? `${r.why} · case pr-${r.pr}-${r.incident}` : `${r.why} · no incident policy`,
    });
  }
  return {
    acts,
    jobs: book,
    incidents,
    smartMerge: { attempted, resolved, deletionLinesAppended, escalated, deferred },
  };
}
