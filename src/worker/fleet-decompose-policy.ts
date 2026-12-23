import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

// ---------- policy (graphs/policies/fleet-decompose.yaml) ----------

/** The files a goal's size is measured on: its product files. A goal of proof files alone is measured on those. */
export function productFiles(policy: FleetDecomposePolicy, files: readonly string[]): string[] {
  const product = files.filter((f) => !policy.size.proofFiles.some((p) => p.test(f)));
  return product.length ? product : [...files];
}

export interface FleetDecomposePolicy {
  readonly size: {
    readonly rootPrefixes: readonly string[];
    readonly radiusDepth: number;
    readonly bigAt: { readonly pastFailures: number; readonly namedFiles: number; readonly radiusFiles: number; readonly doneWhenClauses: number; readonly titleScopeItems: number };
    /** A goal listing 1..this many files (goals-file `files:`) is launched as is — never sized big, never split. */
    readonly asIsMaxListedFiles: number;
    /** Files that prove a change (scenes, expected values, tests): one product file with its proof is one piece of work. */
    readonly proofFiles: readonly RegExp[];
    readonly titleSeparators: readonly string[];
    readonly doneWhenHeaders: readonly string[];
    readonly openQuestionHeaders: readonly string[];
    readonly wrapperHeaders: readonly string[];
  };
  readonly outcomesLedger: string;
  readonly failureStates: readonly string[];
  readonly plan: { readonly llmRole: string; readonly maxTokens: number; readonly timeoutMs: number; readonly minSubcells: number; readonly maxSubcells: number; readonly maxFilesPerSubcell: number; readonly maxReplans: number };
  readonly scout: { readonly roots: readonly string[]; readonly minWordLen: number; readonly maxFiles: number; readonly stopWords: readonly string[] };
  readonly fanOut: { readonly infraRetries: number; readonly infraRetryHourlyCap: number; readonly infraErrorPatterns: readonly string[]; readonly subcellAttempts: number; readonly maxParallelLanes: number; readonly noSlotWaitSec: number; readonly noSlotMaxWaitMin: number };
  readonly decisionCard: { readonly category: string; readonly dueHours: number };
}

export const FLEET_DECOMPOSE_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/fleet-decompose.yaml');
export const GOAL_DECOMPOSE_GRAPH_PATH = resolve(import.meta.dir, '../../graphs/work/goal-decompose.yaml');

const obj = (v: unknown, key: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`fleet-decompose: ${key} must be a mapping`);
  return v as Record<string, unknown>;
};
const int = (v: unknown, key: string, min = 1): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new Error(`fleet-decompose: ${key} must be an integer ≥ ${min}`);
  return v;
};
const strs = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || v.length === 0 || !v.every((s) => typeof s === 'string' && s)) throw new Error(`fleet-decompose: ${key} must be a non-empty list of strings`);
  return v as string[];
};
const str = (v: unknown, key: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`fleet-decompose: ${key} must be a string`);
  return v;
};

export function parseFleetDecomposePolicy(text: string): FleetDecomposePolicy {
  const doc = obj(parseYaml(text), 'document');
  if (doc.version !== 1) throw new Error('fleet-decompose: version must be 1');
  const s = obj(doc.size, 'size');
  const b = obj(s.big_at, 'size.big_at');
  const p = obj(doc.plan, 'plan');
  const f = obj(doc.fan_out, 'fan_out');
  const d = obj(doc.decision_card, 'decision_card');
  const sc = obj(doc.scout, 'scout');
  const policy: FleetDecomposePolicy = {
    size: {
      rootPrefixes: strs(s.root_prefixes, 'size.root_prefixes'),
      radiusDepth: int(s.radius_depth, 'size.radius_depth', 0),
      bigAt: {
        pastFailures: int(b.past_failures, 'size.big_at.past_failures'),
        namedFiles: int(b.named_files, 'size.big_at.named_files'),
        radiusFiles: int(b.radius_files, 'size.big_at.radius_files'),
        doneWhenClauses: int(b.done_when_clauses, 'size.big_at.done_when_clauses'),
        titleScopeItems: int(b.title_scope_items, 'size.big_at.title_scope_items'),
      },
      asIsMaxListedFiles: int(s.as_is_max_listed_files, 'size.as_is_max_listed_files', 0),
      proofFiles: strs(s.proof_files, 'size.proof_files').map((p) => new RegExp(p, 'u')),
      titleSeparators: strs(s.title_separators, 'size.title_separators'),
      doneWhenHeaders: strs(s.done_when_headers, 'size.done_when_headers'),
      openQuestionHeaders: strs(s.open_question_headers, 'size.open_question_headers'),
      wrapperHeaders: strs(s.wrapper_headers, 'size.wrapper_headers'),
    },
    outcomesLedger: str(doc.outcomes_ledger, 'outcomes_ledger'),
    failureStates: strs(doc.failure_states, 'failure_states'),
    plan: {
      llmRole: str(p.llm_role, 'plan.llm_role'),
      maxTokens: int(p.max_tokens, 'plan.max_tokens'),
      timeoutMs: int(p.timeout_ms, 'plan.timeout_ms'),
      minSubcells: int(p.min_subcells, 'plan.min_subcells'),
      maxSubcells: int(p.max_subcells, 'plan.max_subcells'),
      maxFilesPerSubcell: int(p.max_files_per_subcell, 'plan.max_files_per_subcell'),
      maxReplans: int(p.max_replans, 'plan.max_replans', 0),
    },
    scout: { roots: strs(sc.roots, 'scout.roots'), minWordLen: int(sc.min_word_len, 'scout.min_word_len'), maxFiles: int(sc.max_files, 'scout.max_files'),
      stopWords: strs(sc.stop_words, 'scout.stop_words') },
    fanOut: { infraRetries: Math.min(int(f.infra_retries, 'fan_out.infra_retries', 0), 5), // 출처: bounded retry safety ceiling
      infraRetryHourlyCap: Math.min(int(f.infra_retry_hourly_cap, 'fan_out.infra_retry_hourly_cap'), 1000), // 출처: inspector safety ceiling
      infraErrorPatterns: strs(f.infra_error_patterns, 'fan_out.infra_error_patterns').map((p) => { new RegExp(p, 'i'); return p; }),
      subcellAttempts: int(f.subcell_attempts, 'fan_out.subcell_attempts'), maxParallelLanes: int(f.max_parallel_lanes, 'fan_out.max_parallel_lanes'),
      noSlotWaitSec: int(f.no_slot_wait_sec, 'fan_out.no_slot_wait_sec'), noSlotMaxWaitMin: int(f.no_slot_max_wait_min, 'fan_out.no_slot_max_wait_min') },
    decisionCard: { category: str(d.category, 'decision_card.category'), dueHours: int(d.due_hours, 'decision_card.due_hours') },
  };
  if (policy.plan.minSubcells > policy.plan.maxSubcells) throw new Error('fleet-decompose: plan.min_subcells > plan.max_subcells');
  return policy;
}

export function loadFleetDecomposePolicy(path = process.env.ELANOUS_FLEET_DECOMPOSE_POLICY ?? FLEET_DECOMPOSE_POLICY_PATH): FleetDecomposePolicy {
  if (!existsSync(path)) throw new Error(`fleet-decompose policy missing: ${path}`);
  return parseFleetDecomposePolicy(readFileSync(path, 'utf8'));
}

export const expandHomePath = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
