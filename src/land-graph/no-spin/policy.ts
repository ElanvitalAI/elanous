/**
 * LAND-NO-SPIN (0.4.6 P0 · 대표 12-05 16:39 «스마트 영수증을 잘 만들어 랜딩이 헛돌지 않게») — the one reader of
 * graphs/policies/land-no-spin.yaml. Every knob is required (a missing knob is an error, never a silent default in code).
 * 세 얼굴: 관측 = the readers' ledger rows (nospin.* · train.loop-backoff · train.shard-carried · train.stack-unstack) ·
 *          판단 근거 = the YAML · 수복과 인계 = the loop card / debt row owner named here.
 */
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export const NO_SPIN_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/land-no-spin.yaml');

export type CarryKind = 'tsc' | 'ratchet' | 'isolation';
export const CARRY_KINDS: readonly CarryKind[] = ['tsc', 'ratchet', 'isolation'];

export interface NoSpinPolicy {
  readonly loop: { readonly repeatN: number; readonly backoffBaseSec: number; readonly backoffMaxSec: number; readonly resetAfterSec: number; readonly cardOwner: string };
  readonly stack: { readonly dropWhenChild: readonly string[]; readonly alreadyMainIsRetargeted: boolean; readonly unstackAfterFailures: number; readonly childStateTtlSec: number };
  readonly carry: {
    readonly kinds: Readonly<Record<CarryKind, boolean>>;
    readonly verdicts: readonly string[];
    readonly deps: Readonly<Record<CarryKind, { readonly own: boolean; readonly globs: readonly string[] }>>;
    readonly maxBaseDiffFiles: number; readonly maxAgeH: number; readonly bookMax: number;
  };
  readonly pregateCarry: {
    readonly invalidateOnBaseTouch: boolean;
    /** SMART-RECEIPT-GAPS-PREGATE: a dep file main changed whose bytes at the new head equal the measured head's is not a touch
     *  (main landed the same content · a stack base landed) · absent = false (the old name-only rule). */
    readonly sameContentIsNoTouch: boolean;
  };
  readonly baselineDebt: { readonly owner: string; readonly cc: string | null };
  readonly reviewRequest: { readonly oncePerIdentity: boolean; readonly actor: string };
  readonly refusalNext: { readonly defectOnMissing: boolean };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function sec(root: Record<string, unknown>, k: string): Record<string, unknown> {
  const v = root[k];
  if (!isObj(v)) throw new Error(`land-no-spin policy: ${k} section missing`);
  return v;
}
function num(o: Record<string, unknown>, k: string, path: string, min = 0): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`land-no-spin policy: ${path}.${k} must be a number ≥ ${min}`);
  return v;
}
function bool(o: Record<string, unknown>, k: string, path: string): boolean {
  if (typeof o[k] !== 'boolean') throw new Error(`land-no-spin policy: ${path}.${k} must be true/false`);
  return o[k] as boolean;
}
function str(o: Record<string, unknown>, k: string, path: string): string {
  const v = o[k];
  if (typeof v !== 'string' || !v.trim()) throw new Error(`land-no-spin policy: ${path}.${k} missing`);
  return v.trim();
}
function strs(o: Record<string, unknown>, k: string, path: string): string[] {
  const v = o[k];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`land-no-spin policy: ${path}.${k} must be a list of strings`);
  return v as string[];
}

export function parseNoSpinPolicy(text: string): NoSpinPolicy {
  const root = parse(text) as unknown;
  if (!isObj(root)) throw new Error('land-no-spin policy: not a mapping');
  const lb = sec(root, 'loop_breaker'); const st = sec(root, 'stack'); const vc = sec(root, 'verdict_carry');
  const pc = sec(root, 'pregate_carry'); const bd = sec(root, 'baseline_debt'); const rr = sec(root, 'review_request'); const rn = sec(root, 'refusal_next');
  const kinds = sec(vc, 'kinds'); const deps = sec(vc, 'deps');
  const k = {} as Record<CarryKind, boolean>; const d = {} as Record<CarryKind, { own: boolean; globs: string[] }>;
  for (const kind of CARRY_KINDS) {
    k[kind] = bool(kinds, kind, 'verdict_carry.kinds');
    const dk = sec(deps, kind);
    d[kind] = { own: bool(dk, 'own', `verdict_carry.deps.${kind}`), globs: strs(dk, 'globs', `verdict_carry.deps.${kind}`) };
  }
  return {
    loop: { repeatN: num(lb, 'repeat_n', 'loop_breaker', 1), backoffBaseSec: num(lb, 'backoff_base_sec', 'loop_breaker', 1), backoffMaxSec: num(lb, 'backoff_max_sec', 'loop_breaker', 1),
      resetAfterSec: num(lb, 'reset_after_sec', 'loop_breaker', 1), cardOwner: str(lb, 'card_owner', 'loop_breaker') },
    stack: { dropWhenChild: strs(st, 'drop_when_child', 'stack').map((s) => s.toUpperCase()), alreadyMainIsRetargeted: bool(st, 'already_main_is_retargeted', 'stack'),
      unstackAfterFailures: num(st, 'unstack_after_failures', 'stack', 1), childStateTtlSec: num(st, 'child_state_ttl_sec', 'stack', 0) },
    carry: { kinds: k, verdicts: strs(vc, 'verdicts', 'verdict_carry'), deps: d, maxBaseDiffFiles: num(vc, 'max_base_diff_files', 'verdict_carry', 1),
      maxAgeH: num(vc, 'max_age_h', 'verdict_carry', 0), bookMax: num(vc, 'book_max', 'verdict_carry', 1) },
    pregateCarry: { invalidateOnBaseTouch: bool(pc, 'invalidate_on_base_touch', 'pregate_carry'),
      sameContentIsNoTouch: pc.same_content_is_no_touch === undefined ? false : bool(pc, 'same_content_is_no_touch', 'pregate_carry') },
    baselineDebt: { owner: str(bd, 'owner', 'baseline_debt'), cc: typeof bd.cc === 'string' && bd.cc.trim() ? bd.cc.trim() : null },
    reviewRequest: { oncePerIdentity: bool(rr, 'once_per_identity', 'review_request'), actor: str(rr, 'actor', 'review_request') },
    refusalNext: { defectOnMissing: bool(rn, 'defect_on_missing', 'refusal_next') },
  };
}

let cache: { path: string; mtimeMs: number; policy: NoSpinPolicy } | null = null;
/** The live policy (re-read when the file changes). Throws when unreadable — callers fall back to the old behaviour (no carry). */
export function loadNoSpinPolicy(path = process.env.ELANOUS_LAND_NO_SPIN_POLICY ?? NO_SPIN_POLICY_FILE): NoSpinPolicy {
  const m = statSync(path).mtimeMs;
  if (cache && cache.path === path && cache.mtimeMs === m) return cache.policy;
  const policy = parseNoSpinPolicy(readFileSync(path, 'utf8'));
  cache = { path, mtimeMs: m, policy };
  return policy;
}
