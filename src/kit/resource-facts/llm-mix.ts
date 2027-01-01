// LLM-SUBSCRIPTION-PACING (0.4.4 P0 · owner GUARDIAN) — the ONE reader of graphs/policies/llm/mix.yaml.
// S: 대표 12-02 15:5x «코덱스 계정이 생겼다고 해도 다 소진하면 안 되고 일주일 동안 써야 · 전략상 무엇을 먼저 소진 · 섞어 써서 소진 속도를
//    조정» ⊕ 16:0x «무조건 구독일 때 코덱스를 많이 쓰는 것에서 전략적으로 섞어 쓰는 것을 yaml 파일로».
// C: accounts.yaml had a cap per window but no speed; hands / loop voices / DSP walked a fixed order, so three fresh codex windows
//    could all be gone in two days while grok and the GLM week (ending sooner) were left unused.
// Q: how does one YAML bend every reader's first pick by the live burn speed of each window, without a second copy of any chain?
// A: pure functions here — `paceOf` (pace · state · daily target · projected full · factor) · `paceRows` (the usage snapshot →
//    one row per subscription window) · `payerFactors` (adjust × phase, the best account of a provider) · `effectiveMix` ·
//    `mixedOrder` (a seeded weighted draw picks who goes first; the reader's own chain follows) · `burnOrder` (먼저 끝나는 창 먼저)
//    · `lintMix` · show/usage lines — and thin live wrappers (snapshot · caps · eln phase · codex subscription phase, 30 s memo).
// 세 얼굴: 관측 = `eln usage` 페이스 table ⊕ `eln llm policy show` mix lines ⊕ debug `llm-mix` · 판단 근거 = mix.yaml ⊕ usage snapshot ⊕
//          eln phase · 수복과 인계 = no mix.yaml / no fact → factor 1 and the reader's own order (never a silent block).
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { debug } from '../../debug/log.js';
import { opsValuesSig, withOpsValues } from '../ops-values/live.js';
import { dirname, join } from 'node:path';
import { parseDocument } from 'yaml';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const PACE_STATES = ['at_cap', 'hot', 'warm', 'cold', 'even', 'unknown'] as const;
export type PaceState = typeof PACE_STATES[number];
export const MIX_PHASES = ['subscription', 'no-subscription'] as const;
export type MixPhase = typeof MIX_PHASES[number];
/** The rows a mix may carry and what their members are. */
export const MIX_USES = ['hand-hard', 'hand-medium', 'hand-easy', 'loop-voice-super', 'loop-voice-high', 'loop-voice-base'] as const;
export type MixUse = typeof MIX_USES[number];

export interface DatedFactor { readonly fromMs: number | null; readonly untilMs: number; readonly payers: Readonly<Record<string, number>>; readonly why: string }
export interface PacingRules { readonly unknownPoolFactor?: number; readonly spillTo: readonly string[];
  /** LLM-HYDROGEN-SUB-FIRST (대표 12-07): a spill payer's member gets weight only when every subscription member of the row is at 0. */
  readonly prepaidLast?: boolean; readonly target: number; readonly warmAbove: number; readonly hotAbove: number; readonly coldBelow: number; readonly coldWindowHours: number; readonly minElapsedPercent: number; readonly windowHours: Readonly<Record<string, number>> }
type CurvePoint = readonly [used: number, factor: number];
export interface MixPolicy {
  readonly usageCurve?: { readonly enabled: boolean; readonly points: Readonly<Record<string, readonly CurvePoint[]>> };
  readonly pacing: PacingRules;
  readonly adjust: Readonly<Record<PaceState, number>>;
  readonly payers: Readonly<Record<string, string>>;
  /** Payer → the usage rows that are windows of its ONE login. A turn spends from all of them, so the tightest one decides. */
  readonly planWindows?: Readonly<Record<string, readonly string[]>>;
  /** always = every column · per phase = that column only. */
  readonly forbidMembers: Readonly<Partial<Record<'always' | MixPhase, readonly string[]>>>;
  readonly phases: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Time-bounded payer factors (a window ending · a plan change) — each row expires on its own (`until`). */
  readonly dated: readonly DatedFactor[];
  readonly mix: Readonly<Record<string, Readonly<Partial<Record<MixPhase, Readonly<Record<string, number>>>>>>>;
}

const DEFAULT_RULES: PacingRules = { spillTo: ['openrouter'], target: 1, warmAbove: 1, hotAbove: 1.15, coldBelow: 0.7, coldWindowHours: 48, minElapsedPercent: 5, windowHours: {} };
const DEFAULT_ADJUST: Record<PaceState, number> = { at_cap: 0, hot: 0.5, warm: 0.75, cold: 1.5, even: 1, unknown: 1 };

/** Pure: raw YAML → policy ⊕ structural errors (the lint adds the cross-file checks). */
export function parseMix(raw: unknown, file = 'mix.yaml'): { policy: MixPolicy | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { policy: null, errors: [`${file}: not a mapping`] };
  if (raw.version !== 1) errors.push(`${file}: version must be 1`);
  const p = isObj(raw.pacing) ? raw.pacing : {};
  const rule = (k: string, d: number, min = 0): number => {
    if (p[k] === undefined) return d;
    const v = num(p[k]);
    if (v === null || v < min) { errors.push(`${file} pacing.${k}: a number ≥ ${min}`); return d; }
    return v;
  };
  const windowHours: Record<string, number> = {};
  if (isObj(p.window_hours)) for (const [k, v] of Object.entries(p.window_hours)) {
    const h = num(v);
    if (h === null || h <= 0) errors.push(`${file} pacing.window_hours.${k}: hours > 0`); else windowHours[k] = h;
  }
  const spillTo = Array.isArray(p.spill_to) ? p.spill_to.filter((x): x is string => typeof x === 'string') : typeof p.spill_to === 'string' ? [p.spill_to] : [...DEFAULT_RULES.spillTo];
  if (p.prepaid_last !== undefined && typeof p.prepaid_last !== 'boolean') errors.push(`${file} pacing.prepaid_last: true | false`);
  const pacing: PacingRules = { unknownPoolFactor: Math.min(1, rule('unknown_pool_factor', 0)), spillTo, prepaidLast: p.prepaid_last === true, target: rule('target', 1, 0.01), warmAbove: rule('warm_above', DEFAULT_RULES.warmAbove), hotAbove: rule('hot_above', DEFAULT_RULES.hotAbove), coldBelow: rule('cold_below', 0.7), coldWindowHours: rule('cold_window_hours', 48), minElapsedPercent: rule('min_elapsed_percent', 5), windowHours };
  if (!(pacing.coldBelow < pacing.warmAbove && pacing.warmAbove <= pacing.hotAbove)) errors.push(`${file} pacing: cold_below (${pacing.coldBelow}) < warm_above (${pacing.warmAbove}) ≤ hot_above (${pacing.hotAbove}) must hold`);
  const adjust: Record<PaceState, number> = { ...DEFAULT_ADJUST };
  if (isObj(raw.adjust)) for (const [k, v] of Object.entries(raw.adjust)) {
    if (!(PACE_STATES as readonly string[]).includes(k)) { errors.push(`${file} adjust.${k}: not a pace state (${PACE_STATES.join(' · ')})`); continue; }
    const f = num(v);
    if (f === null || f < 0) errors.push(`${file} adjust.${k}: a factor ≥ 0`); else adjust[k as PaceState] = f;
  }
  const payers: Record<string, string> = {};
  if (isObj(raw.payers)) for (const [k, v] of Object.entries(raw.payers)) if (typeof v === 'string' && v.trim()) payers[k] = v.trim(); else errors.push(`${file} payers.${k}: a payer name`);
  const planWindows: Record<string, string[]> = {};
  if (raw.plan_windows !== undefined && !isObj(raw.plan_windows)) errors.push(`${file} plan_windows: a map payer → usage window names`);
  else for (const [k, v] of Object.entries(isObj(raw.plan_windows) ? raw.plan_windows : {})) {
    if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string' && x.trim())) errors.push(`${file} plan_windows.${k}: at least one usage window name`);
    else planWindows[k] = v.map((x: string) => x.trim());
  }
  const points: Record<string, CurvePoint[]> = Object.create(null);
  const curve = raw.usage_curve;
  if (curve !== undefined && !isObj(curve)) errors.push(`${file} usage_curve: expected a map`);
  if (isObj(curve)) {
    if (curve.enabled !== undefined && typeof curve.enabled !== 'boolean') errors.push(`${file} usage_curve.enabled: expected boolean`);
    for (const [payer, row] of Object.entries(curve)) {
      if (payer === 'enabled') continue;
      const path = `${file} usage_curve.${payer}`;
      if (!isObj(row) || !Object.keys(row).length) { errors.push(`${path}: expected at least one point`); continue; }
      const sorted: CurvePoint[] = [];
      for (const [key, value] of Object.entries(row)) {
        const used = Number(key);
        if (!/^\d+(?:\.\d+)?$/.test(key) || used > 100 || sorted.some(([x]) => x === used))
          errors.push(`${path}.${key}: expected a unique percentage 0–100`);
        else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
          errors.push(`${path}.${key}: expected a multiplier 0–1`);
        else sorted.push([used, value]);
      }
      points[payer] = sorted.sort(([a], [b]) => a - b);
    }
  }
  const usageCurve = { enabled: isObj(curve) && curve.enabled !== false, points };
  const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const forbidMembers: Partial<Record<'always' | MixPhase, string[]>> = Array.isArray(raw.forbid_members) ? { always: strList(raw.forbid_members) } : {};
  if (isObj(raw.forbid_members)) for (const [k, v] of Object.entries(raw.forbid_members)) {
    if (k !== 'always' && !(MIX_PHASES as readonly string[]).includes(k)) errors.push(`${file} forbid_members.${k}: always | ${MIX_PHASES.join(' | ')}`);
    else forbidMembers[k as 'always' | MixPhase] = strList(v);
  }
  const phases: Record<string, Record<string, number>> = {};
  if (isObj(raw.phases)) for (const [ph, row] of Object.entries(raw.phases)) {
    phases[ph] = {};
    if (row === null || row === undefined) continue;
    if (!isObj(row)) { errors.push(`${file} phases.${ph}: a map payer → factor`); continue; }
    for (const [payer, v] of Object.entries(row)) { const f = num(v); if (f === null || f < 0) errors.push(`${file} phases.${ph}.${payer}: a factor ≥ 0`); else phases[ph]![payer] = f; }
  }
  const dated: DatedFactor[] = [];
  if (raw.dated !== undefined && !Array.isArray(raw.dated)) errors.push(`${file} dated: a list of { from?, until, payers, why }`);
  for (const [i, row] of (Array.isArray(raw.dated) ? raw.dated : []).entries()) {
    const at = `${file} dated[${i}]`;
    if (!isObj(row)) { errors.push(`${at}: { from?, until, payers, why }`); continue; }
    const untilMs = typeof row.until === 'string' ? Date.parse(row.until) : Number.NaN;
    const fromMs = row.from === undefined ? null : typeof row.from === 'string' ? Date.parse(row.from) : Number.NaN;
    if (!Number.isFinite(untilMs)) errors.push(`${at}.until: an ISO time (every dated row expires)`);
    if (fromMs !== null && !Number.isFinite(fromMs)) errors.push(`${at}.from: an ISO time`);
    if (typeof row.why !== 'string' || !row.why.trim()) errors.push(`${at}.why: one line`);
    const payers: Record<string, number> = {};
    if (!isObj(row.payers)) errors.push(`${at}.payers: a map payer → factor`);
    else for (const [p, v] of Object.entries(row.payers)) { const f = num(v); if (f === null || f < 0) errors.push(`${at}.payers.${p}: a factor ≥ 0`); else payers[p] = f; }
    if (Number.isFinite(untilMs) && (fromMs === null || Number.isFinite(fromMs))) dated.push({ fromMs, untilMs, payers, why: typeof row.why === 'string' ? row.why : '' });
  }
  const mix: Record<string, Partial<Record<MixPhase, Record<string, number>>>> = {};
  if (isObj(raw.mix)) for (const [use, row] of Object.entries(raw.mix)) {
    if (!(MIX_USES as readonly string[]).includes(use)) { errors.push(`${file} mix.${use}: not a mixed use (${MIX_USES.join(' · ')})`); continue; }
    if (!isObj(row)) { errors.push(`${file} mix.${use}: a map phase → weights`); continue; }
    mix[use] = {};
    for (const [ph, w] of Object.entries(row)) {
      if (!(MIX_PHASES as readonly string[]).includes(ph)) { errors.push(`${file} mix.${use}.${ph}: not a phase (${MIX_PHASES.join(' · ')})`); continue; }
      if (!isObj(w)) { errors.push(`${file} mix.${use}.${ph}: a map member → weight`); continue; }
      const out: Record<string, number> = {};
      for (const [m, x] of Object.entries(w)) { const n = num(x); if (n === null || n < 0 || !Number.isInteger(n)) errors.push(`${file} mix.${use}.${ph}.${m}: a whole number ≥ 0`); else out[m] = n; }
      mix[use]![ph as MixPhase] = out;
    }
  }
  return { policy: { pacing, adjust, usageCurve, payers, planWindows, forbidMembers, phases, dated, mix }, errors };
}

// ── pace ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `6d 22h` · `4h 4m` · `35m` → ms (null = not a duration). */
export function parseResetsIn(text: string | undefined | null): number | null {
  if (!text) return null;
  let ms = 0; let hit = false;
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhm])/gu)) { hit = true; ms += Number(m[1]) * (m[2] === 'd' ? 86_400_000 : m[2] === 'h' ? 3_600_000 : 60_000); }
  return hit ? ms : null;
}

export interface PaceInput { readonly id: string; readonly usedPercent: number | null; readonly capPercent: number; readonly windowMs: number | null; readonly endMs: number | null; readonly nowMs: number }
export interface PaceRow {
  readonly id: string;
  readonly provider: string;
  readonly usedPercent: number | null;
  readonly capPercent: number;
  /** null = not judged (no usage / window fact). */
  readonly pace: number | null;
  readonly state: PaceState;
  readonly curveFactor?: number;
  readonly factor: number;
  readonly elapsedPercent: number | null;
  readonly hoursLeft: number | null;
  readonly endMs: number | null;
  /** (cap − used) ÷ days left — the share per day that ends the window exactly at its cap. */
  readonly dailyTargetPercent: number | null;
  /** used ÷ days elapsed — the average burn so far. */
  readonly dailyActualPercent: number | null;
  /** At the average burn so far, when the cap is reached (null = never / unknown). */
  readonly projectedFullMs: number | null;
  readonly why: string;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function usageCurveFactor(policy: Pick<MixPolicy, 'usageCurve'>, payer: string, usedPercent: number | null): number {
  const curve = policy.usageCurve;
  if (!curve?.enabled || usedPercent === null || !Number.isFinite(usedPercent)) return 1;
  const points = curve.points[payer];
  if (!points?.length) return 1;
  let [x, y] = points[0]!;
  if (usedPercent <= x) return y;
  for (let i = 1; i < points.length; i++) {
    const [next, value] = points[i]!;
    if (usedPercent === next) return value;
    if (usedPercent < next) return y + (value - y) * ((usedPercent - x) / (next - x));
    x = next;
    y = value;
  }
  return y;
}

/** LLM-CURVE-BYPASS-PATHS — the ONE gate every brain / model / provider / account selection consults (#48309 made the curve;
 *  12 selection paths kept their own fixed caps, so a payer the curve had already turned off — claude · grok from 80 %,
 *  openai-codex · agy from 95 % — could still be picked). `provider` may be a usage-snapshot name (`codex`), a payer
 *  (`openai-codex`) or a mix member (`terra` → mix.yaml `payers:`). `usedPercent` is 0–100; unknown → factor 1 (no silent
 *  block). No mix.yaml → 1 (the reader keeps its own order). The static check `scripts/ratchets/llm-curve-door.ts` holds
 *  every selection file to this door. */
export function curvePayerOf(provider: string, policy: Pick<MixPolicy, 'payers'> | null): string {
  const viaMember = policy?.payers?.[provider];
  const payer = viaMember && viaMember !== 'mixed' ? viaMember : provider;
  const parent = payer.split(':')[0]!;
  return SNAPSHOT_PAYER[parent] ?? parent;
}
export function curveFactorFor(provider: string, usedPercent: number | null,
  policy: Pick<MixPolicy, 'usageCurve' | 'payers'> | null = loadMix().policy): number {
  return policy ? usageCurveFactor(policy, curvePayerOf(provider, policy), usedPercent) : 1;
}
/** May this provider still be chosen at this used %? false = the curve gives it 0 participation. */
export const curveAllows = (provider: string, usedPercent: number | null,
  policy?: Pick<MixPolicy, 'usageCurve' | 'payers'> | null): boolean =>
  (policy === undefined ? curveFactorFor(provider, usedPercent) : curveFactorFor(provider, usedPercent, policy)) > 0;

/** Pure: one subscription window's pace. */
export function paceOf(i: PaceInput, rules: PacingRules, adjust: Readonly<Record<PaceState, number>>): PaceRow {
  const provider = i.id.split(':')[0]!;
  const base = { id: i.id, provider, usedPercent: i.usedPercent, capPercent: i.capPercent, endMs: i.endMs };
  const none = (why: string, state: PaceState = 'unknown'): PaceRow => ({ ...base, pace: null, state, factor: adjust[state], elapsedPercent: null, hoursLeft: i.endMs === null ? null : r1((i.endMs - i.nowMs) / 3_600_000), dailyTargetPercent: null, dailyActualPercent: null, projectedFullMs: null, why });
  if (i.usedPercent === null) return none('no usage fact');
  if (i.capPercent > 0 && i.usedPercent >= i.capPercent) return { ...none(`used ${i.usedPercent}% ≥ cap ${i.capPercent}%`, 'at_cap'), pace: null };
  if (i.windowMs === null || i.endMs === null || i.windowMs <= 0) return none('no window fact (end · length)');
  const leftMs = Math.max(0, i.endMs - i.nowMs);
  const elapsedMs = Math.min(i.windowMs, Math.max(0, i.windowMs - leftMs));
  const elapsedFrac = Math.max(elapsedMs / i.windowMs, rules.minElapsedPercent / 100);
  const usedFrac = i.capPercent > 0 ? i.usedPercent / i.capPercent : 1;
  const pace = usedFrac / elapsedFrac / rules.target;
  const hoursLeft = leftMs / 3_600_000;
  const daysLeft = Math.max(hoursLeft / 24, 1 / 24);
  const daysElapsed = Math.max(elapsedMs, (rules.minElapsedPercent / 100) * i.windowMs) / 86_400_000;
  const dailyActual = i.usedPercent / daysElapsed;
  const remaining = i.capPercent - i.usedPercent;
  const ratePerMs = i.usedPercent / Math.max(elapsedMs, 1);
  const projectedFullMs = i.usedPercent > 0 ? i.nowMs + remaining / ratePerMs : null;
  const state: PaceState = pace > rules.hotAbove ? 'hot' : pace > rules.warmAbove ? 'warm' : pace < rules.coldBelow && hoursLeft <= rules.coldWindowHours ? 'cold' : 'even';
  const why = state === 'hot' ? `pace ${r2(pace)} > ${rules.hotAbove} — burning faster than the window`
    : state === 'warm' ? `pace ${r2(pace)} > ${rules.warmAbove} — a little ahead of the window`
    : state === 'cold' ? `pace ${r2(pace)} < ${rules.coldBelow} with ${r1(hoursLeft)}h left — use it before it resets`
      : `pace ${r2(pace)}`;
  return { ...base, pace: r2(pace), state, factor: adjust[state], elapsedPercent: r1((elapsedMs / i.windowMs) * 100), hoursLeft: r1(hoursLeft),
    dailyTargetPercent: r1(remaining / daysLeft), dailyActualPercent: r1(dailyActual), projectedFullMs, why };
}

/** Live snapshots and the weekly simulator share this subscription-only adjustment. */
export function subscriptionPaceOf(input: PaceInput, policy: MixPolicy): PaceRow {
  // A window whose reset has passed says nothing about the new one — judge it as unknown (factor 1 · never the old used %).
  const expired = input.endMs !== null && input.endMs <= input.nowMs;
  const row = paceOf(expired ? { ...input, usedPercent: null } : input, policy.pacing, policy.adjust);
  const curveFactor = usageCurveFactor(policy, row.provider, row.usedPercent);
  // No rounding: a small positive tail (e.g. claude 79.9 % → 0.002) must reach the consumers, never a silent 0 before the end point.
  return { ...row, curveFactor, factor: row.factor * curveFactor,
    why: `${row.why} · curve ×${r2(curveFactor)} @${row.usedPercent ?? '?'}%` };
}

export interface UsageRowLike { readonly provider: string; readonly account: string; readonly usedPercent: number | null; readonly resetsIn?: string; readonly resetsAt?: number; readonly leftUsd?: number; readonly status: string }
/** Usage-snapshot provider names → payer names (the snapshot says `codex`). */
export const SNAPSHOT_PAYER: Readonly<Record<string, string>> = { codex: 'openai-codex' };

/** The window length of a payer account (`<provider>:<account>` wins over `<provider>`). */
export const windowHoursOf = (rules: PacingRules, id: string): number | null => rules.windowHours[id] ?? rules.windowHours[id.split(':')[0]!] ?? null;

/** Pure: snapshot rows → pace rows for every subscription window (a prepaid balance — leftUsd, or cap null — is not paced).
 *  `caps` = `<provider>:<account>` → accounts.yaml subscription_cap_percent (null = prepaid · absent = 100). */
export function paceRows(rows: readonly UsageRowLike[], caps: Readonly<Record<string, number | null>>, policy: MixPolicy, nowMs: number, snapshotTs = nowMs): PaceRow[] {
  return paceRowsWithBudgets(rows, caps, policy, nowMs, snapshotTs);
}

/** Snapshot row extended with optional daily USD spend (`openrouter /api/v1/key` usage_daily). */
export interface UsageRowWithDaily extends UsageRowLike { readonly spentTodayUsd?: number | null }
/** Daily budget and credit floor for a prepaid account (`<provider>:<account>`). */
export interface PrepaidBudgetSpec { readonly dailyCreditBudget: number | null; readonly creditFloor?: number | null }

function prepaidDailyRow(u: UsageRowWithDaily, id: string, spec: PrepaidBudgetSpec | undefined, policy: MixPolicy, nowMs: number): PaceRow | null {
  const dailyBudget = spec?.dailyCreditBudget ?? null;
  if (dailyBudget === null || dailyBudget <= 0) return null;
  const payer = SNAPSHOT_PAYER[u.provider] ?? u.provider;
  const dailyId = `${payer}:daily`;
  const wh = windowHoursOf(policy.pacing, dailyId) ?? windowHoursOf(policy.pacing, id);
  const spent = u.status === 'ok' && typeof u.spentTodayUsd === 'number' && Number.isFinite(u.spentTodayUsd) && u.spentTodayUsd >= 0
    ? u.spentTodayUsd
    : null;
  const usedPct = spent === null ? null : r1((spent / dailyBudget) * 100);
  const floor = spec?.creditFloor ?? null;
  if (u.status === 'ok' && floor !== null && typeof u.leftUsd === 'number' && u.leftUsd <= floor) {
    return {
      id: dailyId,
      provider: payer,
      usedPercent: usedPct,
      capPercent: 100,
      pace: null,
      state: 'at_cap',
      factor: policy.adjust.at_cap,
      elapsedPercent: null,
      hoursLeft: null,
      endMs: null,
      dailyTargetPercent: null,
      dailyActualPercent: null,
      projectedFullMs: null,
      why: `balance $${u.leftUsd} ≤ floor $${floor}`,
    };
  }
  if (wh === null) return null;
  const windowMs = wh * 3_600_000;
  const endMs = typeof u.resetsAt === 'number' ? u.resetsAt : (Math.floor(nowMs / windowMs) + 1) * windowMs;
  return paceOf({ id: dailyId, usedPercent: usedPct, capPercent: 100, windowMs, endMs, nowMs }, policy.pacing, policy.adjust);
}

/** Pure: snapshot rows → pace rows for every subscription window (and `<provider>:daily` when `prepaidBudgets` gives a daily budget). */
export function paceRowsWithBudgets(
  rows: readonly UsageRowWithDaily[],
  caps: Readonly<Record<string, number | null>>,
  policy: MixPolicy,
  nowMs: number,
  snapshotTs = nowMs,
  prepaidBudgets: Readonly<Record<string, PrepaidBudgetSpec>> = {},
): PaceRow[] {
  const out: PaceRow[] = [];
  const seenDaily = new Set<string>();
  for (const u of rows) {
    const payer = SNAPSHOT_PAYER[u.provider] ?? u.provider;
    const id = `${payer}:${u.account}`;
    // CLAUDE-STOP-80 (대표 12-13 14:2x): an ACP payer (claude · agy) has no accounts.yaml row — its cap is the provider-wide stop line
    // (`caps[<payer>]` = acp_windows ← hands.yaml claude_code.fuel.stop_at · accounts.yaml agy stop_at), never a silent 100.
    const cap = id in caps ? caps[id] : payer in caps ? caps[payer] : 100;
    if (typeof u.leftUsd === 'number' || cap === null || cap === undefined) {
      const daily = prepaidDailyRow(u, id, prepaidBudgets[id], policy, nowMs);
      if (daily && !seenDaily.has(daily.id)) { seenDaily.add(daily.id); out.push(daily); }
      continue;
    }
    const wh = windowHoursOf(policy.pacing, id);
    if (wh === null && u.usedPercent === null) continue; // not a window we know (e.g. zai extra-usage)
    const left = typeof u.resetsAt === 'number' ? u.resetsAt - nowMs : (() => { const ms = parseResetsIn(u.resetsIn); return ms === null ? null : ms - (nowMs - snapshotTs); })();
    out.push(subscriptionPaceOf({ id, usedPercent: u.status === 'ok' ? u.usedPercent : null, capPercent: cap, windowMs: wh === null ? null : wh * 3_600_000, endMs: left === null ? null : nowMs + left, nowMs }, policy));
  }
  return out;
}

/** The dated rows in force at `nowMs` (from ≤ now < until). */
export const datedInForce = (policy: MixPolicy, nowMs: number): DatedFactor[] => policy.dated.filter(d => (d.fromMs === null || d.fromMs <= nowMs) && nowMs < d.untilMs);

/** Declared pool membership comes from policy, never from a provider-name heuristic. */
function payerPools(policy: MixPolicy): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const key of new Set(Object.values(policy.payers).filter(p => p.includes(':')))) {
    const parent = key.split(':')[0]!;
    groups.set(parent, [...(groups.get(parent) ?? []), key]);
  }
  return groups;
}
function aggregatePools(factors: Record<string, number>, policy: MixPolicy): void {
  for (const [parent, pools] of payerPools(policy)) factors[parent] = Math.max(...pools.map(p => factors[p] ?? 0));
}

/** Pure: the rows that pay for a turn of this payer. Rows that are accounts: any of them can (the best one decides). Rows that are
 *  windows of one login (`plan_windows`): each of them must have room. When the vendor sends none under these names, every row it did
 *  send counts (as in the brain door: any of them may be the one that pays). undefined = the rows are accounts. */
function planRows(rows: readonly PaceRow[], payer: string, policy: MixPolicy | undefined): readonly PaceRow[] | undefined {
  const names = policy?.planWindows?.[payer];
  const all = names ? rows.filter(r => r.provider === payer) : [];
  if (!all.length) return undefined;
  const own = all.filter(r => names!.some(n => r.id === `${payer}:${n}`));
  return own.length ? own : all;
}

/** Pure: payer → factor = the best account's adjust factor (the llm-accounts route then puts that account first) × the eln phase
 *  factor × dated rows. Pool/account ids retain their own factor; missing pool rows use unknown_pool_factor.
 *  Parent phase/dated adjustments apply to both pools unless a pool-specific adjustment is declared. */
export function payerFactors(rows: readonly PaceRow[], policy: MixPolicy, opPhase: string | null, nowMs?: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    out[r.provider] = Math.max(out[r.provider] ?? 0, r.factor);
    // A used percent that was read is a fact, also when the vendor left out the reset time: only a pool nobody could read stays shut.
    out[r.id] = r.state === 'unknown' && r.usedPercent === null ? policy.pacing.unknownPoolFactor ?? 0 : r.factor;
  }
  for (const payer of Object.keys(policy.planWindows ?? {})) {
    const own = planRows(rows, payer, policy);
    const named = own?.every(r => policy.planWindows![payer]!.some(n => r.id === `${payer}:${n}`));
    if (own) out[payer] = Math.min(...own.map(r => named ? out[r.id]! : r.factor));
  }
  const ph = (opPhase && policy.phases[opPhase]) || {};
  const dated = nowMs === undefined ? [] : datedInForce(policy, nowMs);
  const payers = new Set([...Object.values(policy.payers), ...Object.keys(out), ...Object.keys(ph), ...dated.flatMap(d => Object.keys(d.payers))]);
  // 6 decimals for display stability — but a positive factor (usage-curve tail) never rounds to a silent 0 at the consumer.
  for (const p of payers) {
    const parent = p.split(':')[0]!;
    const unknown = p.includes(':') && rows.some(r => r.provider === parent) ? policy.pacing.unknownPoolFactor ?? 0 : policy.adjust.unknown;
    const raw = dated.reduce((f, d) => f * (d.payers[p] ?? d.payers[parent] ?? 1), (out[p] ?? unknown) * (ph[p] ?? ph[parent] ?? 1));
    const rounded = Math.round(raw * 1e6) / 1e6;
    out[p] = raw > 0 && rounded === 0 ? raw : rounded;
  }
  aggregatePools(out, policy);
  return out;
}

/** Pure: a payer's pace = its best (lowest) account pace, or its fastest window when its rows are windows of one login — null = no
 *  judged account. */
export function payerPace(rows: readonly PaceRow[], payer: string, policy?: MixPolicy): number | null {
  const plan = planRows(rows, payer, policy);
  const ps = (plan ?? rows.filter(r => r.provider === payer)).filter(r => r.pace !== null).map(r => r.pace!);
  return ps.length ? (plan ? Math.max(...ps) : Math.min(...ps)) : null;
}

/** Pure: base weights × payer factor → effective %. The share a factor < 1 takes away (at_cap · hot · warm) moves first to the
 *  members whose payer is not slowed (factor ≥ 1 · not a spill payer), else to the spill payers (pacing.spill_to — the prepaid
 *  one) — so an over-demand week throttles into prepaid instead of burning every window early together. A factor > 1 (cold)
 *  raises its member. Renormalised to 100 (all zero → all zero). */
export function effectiveMix(base: Readonly<Record<string, number>>, policy: MixPolicy, factors: Readonly<Record<string, number>>): Record<string, number> {
  const fOf = (m: string) => { const key = policy.payers[m] ?? m; return factors[key] ?? factors[key.split(':')[0]!] ?? 1; };
  const spill = new Set(policy.pacing.spillTo);
  const isSpill = (m: string) => spill.has(policy.payers[m] ?? m);
  const keys = Object.keys(base);
  const w: Record<string, number> = {};
  let subRemoved = 0;
  let spillRemoved = 0;
  for (const [m, b] of Object.entries(base)) {
    const f = fOf(m);
    w[m] = b * f;
    if (f < 1) {
      if (isSpill(m)) spillRemoved += b * (1 - f);
      else subRemoved += b * (1 - f);
    }
  }
  // LLM-HYDROGEN-SUB-FIRST (대표 12-07 13:0x~13:2x «구독 먼저 → 구독이 pace 상 막힌 몫만 OpenRouter»): with pacing.prepaid_last a spill
  // member's OWN base share moves to the subscription members still above 0 — OpenRouter then carries only the share the pace took
  // away (below, scaled by OpenRouter's own daily pace factor) or the whole row once every subscription member is at 0.
  const prepaidLast = policy.pacing.prepaidLast === true && keys.some(m => !isSpill(m) && w[m]! > 0);
  if (prepaidLast) {
    const subs = keys.filter(m => !isSpill(m) && w[m]! > 0);
    const subSum = subs.reduce((a, m) => a + w[m]!, 0);
    const moved = keys.filter(isSpill).reduce((a, m) => a + base[m]!, 0);
    for (const m of keys) if (isSpill(m)) w[m] = 0;
    if (moved > 0 && subSum > 0) for (const m of subs) w[m]! += moved * (w[m]! / subSum);
  }
  const free = keys.filter(m => fOf(m) >= 1 && !isSpill(m) && w[m]! > 0);
  const spillTo = keys.filter(m => isSpill(m) && fOf(m) > 0 && base[m]! > 0);
  if (free.length) {
    const removed = prepaidLast ? subRemoved : subRemoved + spillRemoved;
    const toSum = free.reduce((a, m) => a + w[m]!, 0);
    if (removed > 0 && toSum > 0) {
      const sh = Object.fromEntries(free.map(m => [m, w[m]!]));
      for (const m of free) w[m]! += removed * (sh[m]! / toSum);
    }
  } else if (spillTo.length && subRemoved > 0) {
    // Only non-spill removed share spills to spill_to, scaled by each spill member's payer pace factor (cold raises · hot cuts · at_cap = 0).
    const baseSum = spillTo.reduce((a, m) => a + base[m]!, 0);
    if (baseSum > 0) for (const m of spillTo) w[m]! += subRemoved * (base[m]! / baseSum) * fOf(m);
  }
  const sum = Object.values(w).reduce((a, x) => a + x, 0);
  return Object.fromEntries(keys.map(m => [m, sum > 0 ? r1((w[m]! / sum) * 100) : 0]));
}

/** FNV-1a ⊕ the murmur3 finaliser (sequential seeds like CELL-1, CELL-2 spread evenly) → [0, 1). */
export function seedUnit(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 0x1_0000_0000;
}

/** Pure: the weighted draw (only members in `chain` count). null = no positive weight. */
export function weightedPick(weights: Readonly<Record<string, number>>, chain: readonly string[], seed: string): string | null {
  const cand = chain.filter(m => (weights[m] ?? 0) > 0);
  const sum = cand.reduce((a, m) => a + weights[m]!, 0);
  if (sum <= 0) return null;
  let u = seedUnit(seed) * sum;
  for (const m of cand) { u -= weights[m]!; if (u < 0) return m; }
  return cand[cand.length - 1]!;
}

/** Pure: the reader's own chain with the drawn member first and the zero-weight mix members last (others keep their order). */
export function mixedOrder<T>(chain: readonly T[], key: (t: T) => string, weights: Readonly<Record<string, number>>, seed: string): { order: T[]; picked: string | null } {
  const picked = weightedPick(weights, chain.map(key), seed);
  const zero = (t: T) => key(t) in weights && (weights[key(t)] ?? 0) <= 0;
  const first = chain.filter(t => key(t) === picked);
  const rest = chain.filter(t => key(t) !== picked);
  return { order: [...first, ...rest.filter(t => !zero(t)), ...rest.filter(zero)], picked };
}

/** Pure: 먼저 끝나는 창 먼저 — windows with room, cold first, then by window end; at_cap / unknown-end after; prepaid last (named). */
export function burnOrder(rows: readonly PaceRow[], prepaid: readonly string[] = []): string[] {
  const prepaidProviders = new Set(prepaid.map(id => id.split(':')[0]!));
  const subRows = rows.filter(r => !prepaidProviders.has(r.provider) && !r.id.endsWith(':daily'));
  const open = subRows.filter(r => r.state !== 'at_cap' && r.endMs !== null && (r.usedPercent ?? 0) < r.capPercent);
  open.sort((a, b) => (a.state === 'cold' ? 0 : 1) - (b.state === 'cold' ? 0 : 1) || a.endMs! - b.endMs! || a.id.localeCompare(b.id));
  const rest = subRows.filter(r => !open.includes(r)).map(r => r.id);
  return [...open.map(r => r.id), ...rest, ...prepaid];
}

// ── lint ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface MixLintContext {
  /** hands.yaml models ids (hand-* members). */
  readonly handModels: readonly string[];
  /** hands.yaml runtimes kinds — each needs a payer (the DSP factor). */
  readonly kinds: readonly string[];
  /** uses.yaml loop-voice grades → route ids (loop-voice-* members). */
  readonly voiceGrades: Readonly<Record<string, readonly string[]>>;
  /** Known payers: accounts.yaml providers ⊕ claude ⊕ agy. */
  readonly payers: readonly string[];
  /** eln phases (op-phase.yaml) — absent = not checked. */
  readonly opPhases?: readonly string[];
  /** roles.yaml hand columns per phase (tier → hands.yaml models of order ⊕ fallback) — a hand mix member must be in its column. */
  readonly handColumns?: Readonly<Partial<Record<MixPhase, Readonly<Record<string, readonly string[]>>>>>;
  /** uses.yaml forbid (never a reviewer) — checked against review-like rows if one appears. */
  readonly forbidReview?: readonly string[];
}

/** Pure: every problem of mix.yaml against the rest of the pack. */
export function lintMix(policy: MixPolicy, ctx: MixLintContext, file = 'mix.yaml'): string[] {
  const out: string[] = [];
  const knownPayers = new Set([...ctx.payers, 'mixed']);
  for (const payer of Object.keys(policy.usageCurve?.points ?? {}))
    if (!Object.values(policy.payers).some(p => p.split(':')[0] === payer)) out.push(`${file} usage_curve.${payer}: not a mapped payer`);
  for (const k of ctx.kinds) if (!(k in policy.payers)) out.push(`${file} payers.${k}: the DSP worker kind ${k} has no payer`);
  for (const [m, p] of Object.entries(policy.payers)) if (!knownPayers.has(p.split(':')[0]!)) out.push(`${file} payers.${m}: ${p} is not a payer (${[...knownPayers].join(' · ')})`);
  for (const p of policy.pacing.spillTo) if (!knownPayers.has(p)) out.push(`${file} pacing.spill_to: ${p} is not a payer`);
  for (const k of Object.keys(policy.pacing.windowHours)) if (!knownPayers.has(k.split(':')[0]!)) out.push(`${file} pacing.window_hours.${k}: ${k.split(':')[0]} is not a payer`);
  for (const [i, d] of policy.dated.entries()) for (const p of Object.keys(d.payers)) if (!knownPayers.has(p)) out.push(`${file} dated[${i}].payers.${p}: not a payer`);
  for (const [ph, row] of Object.entries(policy.phases)) {
    if (ctx.opPhases && !ctx.opPhases.includes(ph)) out.push(`${file} phases.${ph}: not an eln phase (${ctx.opPhases.join(' · ')})`);
    for (const p of Object.keys(row)) if (!knownPayers.has(p)) out.push(`${file} phases.${ph}.${p}: not a payer`);
  }
  for (const [use, cols] of Object.entries(policy.mix)) {
    const members = use.startsWith('hand-') ? ctx.handModels : (ctx.voiceGrades[use.slice('loop-voice-'.length)] ?? []);
    for (const ph of MIX_PHASES) {
      const w = cols[ph];
      const key = `${file} mix.${use}.${ph}`;
      if (!w) { out.push(`${key}: missing — every mixed use states both phases`); continue; }
      const sum = Object.values(w).reduce((a, x) => a + x, 0);
      if (sum !== 100) out.push(`${key}: weights must sum to 100 (got ${sum})`);
      for (const m of Object.keys(w)) {
        if ((policy.forbidMembers.always ?? []).includes(m)) out.push(`${key}.${m}: forbidden member (forbid_members.always)`);
        if ((policy.forbidMembers[ph] ?? []).includes(m)) out.push(`${key}.${m}: forbidden in the ${ph} column (forbid_members.${ph})`);
        if (!members.includes(m)) out.push(`${key}.${m}: not a member of ${use} (${members.join(' · ') || 'none known'})`);
        const col = use.startsWith('hand-') ? ctx.handColumns?.[ph]?.[use.slice('hand-'.length)] : undefined;
        if (col && members.includes(m) && !col.includes(m)) out.push(`${key}.${m}: not in roles.yaml tiers.${use}.${ph} (order ⊕ fallback: ${col.join(' · ')}) — the draw could never pick it`);
        if (!(m in policy.payers)) out.push(`${key}.${m}: no payer (payers.${m})`);
        if (ctx.forbidReview && use.includes('review') && ctx.forbidReview.some(f => m.includes(f))) out.push(`${key}.${m}: never a reviewer (uses.yaml forbid)`);
      }
    }
  }
  return out;
}

// ── lines ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const kst = (ms: number | null): string => {
  if (ms === null || !Number.isFinite(ms)) return '-';
  const d = new Date(ms + 9 * 3_600_000);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const STATE_KO: Readonly<Record<PaceState, string>> = { at_cap: '상한 도달', hot: '과속', warm: '조금 빠름', cold: '남는 중(서둘러 쓰기)', even: '정상', unknown: '모름' };

/** `eln usage` — one line per window ⊕ the burn order. */
export function paceUsageLines(rows: readonly PaceRow[], order: readonly string[]): string[] {
  if (!rows.length) return [];
  const L = ['페이스 (graphs/policies/llm/mix.yaml · pace 1.0 = 창 끝에 상한에 딱 맞음)'];
  for (const r of rows) {
    const early = r.projectedFullMs !== null && r.endMs !== null && r.projectedFullMs < r.endMs;
    L.push(`  ${r.id.padEnd(22)} 사용 ${r.usedPercent ?? '?'}%/${r.capPercent}% · pace ${r.pace ?? '-'} · ${STATE_KO[r.state]} ×${r.factor}${r.curveFactor === undefined ? '' : ` · curve ×${r2(r.curveFactor)}`} · 하루 목표 ${r.dailyTargetPercent ?? '-'}%/일 · 실측 평균 ${r.dailyActualPercent ?? '-'}%/일 · 예상 소진 ${r.projectedFullMs === null ? '-' : kst(r.projectedFullMs)}${early ? ' ⚠ 창 끝 전' : ''} · 창 끝 ${kst(r.endMs)}`);
  }
  L.push(`  권장 소진 순서: ${order.join(' → ')}`);
  return L;
}

/** `eln llm policy show` — base → effective per mixed use for the phase. */
export function mixShowLines(policy: MixPolicy, phase: MixPhase, factors: Readonly<Record<string, number>>, opPhase: string | null): string[] {
  const L = [`mix (graphs/policies/llm/mix.yaml · ${phase} · eln phase ${opPhase ?? '-'}) — base% → now%`];
  const fl = Object.entries(factors).filter(([, f]) => f !== 1).map(([p, f]) => `${p}×${f}`);
  L.push(`  payer factors: ${fl.join(' · ') || 'all ×1'}`);
  if (policy.usageCurve?.enabled) {
    for (const [payer, points] of Object.entries(policy.usageCurve.points))
      L.push(`  curve ${payer}: ${points.map(([x, y]) => `${x}% ×${y}`).join(' · ')}`);
  } else L.push('  usage curve disabled');
  for (const d of policy.dated) L.push(`  dated: ${Object.entries(d.payers).map(([p, f]) => `${p}×${f}`).join(' · ')} ${d.fromMs === null ? '' : `from ${kst(d.fromMs)} `}until ${kst(d.untilMs)} — ${d.why}`);
  for (const [use, cols] of Object.entries(policy.mix)) {
    const base = cols[phase];
    if (!base) continue;
    const eff = effectiveMix(base, policy, factors);
    L.push(`  ${use.padEnd(18)} ${Object.entries(base).map(([m, w]) => `${m} ${w}${eff[m] !== w ? `→${eff[m]}` : ''}`).join(' · ')}`);
  }
  return L;
}

// ── live ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const llmMixPath = (dir?: string): string => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const d = dir ?? (require('./llm-pack.js') as typeof import('./llm-pack.js')).llmPackDir();
  return join(d, 'mix.yaml');
};

let fileCache: { key: string; policy: MixPolicy | null; errors: string[] } | null = null;
/** mix.yaml now (cached by stat). Absent = null policy, no error (the readers keep their own order). Never throws. */
export function loadMix(dir?: string): { policy: MixPolicy | null; errors: string[]; present: boolean } {
  const path = llmMixPath(dir);
  let key = '-';
  try { const s = statSync(path); key = `${path}|${s.mtimeMs}|${s.size}|${opsValuesSig()}`; } catch { return { policy: null, errors: [], present: false }; }
  if (fileCache?.key !== key) {
    try {
      const doc = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true });
      if (doc.errors.length) fileCache = { key, policy: null, errors: [`${path}: ${doc.errors.map(e => e.message).join('; ').slice(0, 200)}`] };
      // OPS-VALUES-LEDGER-DOORS: mix.<use>.<column> base shares read the ledger overlay (`eln ops-value set llm/mix.yaml#mix.…`).
      else { const r = parseMix(withOpsValues('llm/mix.yaml', doc.toJS()), path); fileCache = { key, policy: r.errors.length ? null : r.policy, errors: r.errors }; }
    } catch (e) { fileCache = { key, policy: null, errors: [`${path}: ${String(e).slice(0, 160)}`] }; }
  }
  return { policy: fileCache.policy, errors: fileCache.errors, present: true };
}

/** A required mix must never silently turn a routing failure into a fallback. */
export class MixLoadError extends Error {}

export function requireMix(dir?: string): MixPolicy {
  const { policy } = loadMix(dir);
  if (policy) return policy;
  const detail = 'AI mix llm/mix.yaml is missing or broken.';
  debug.log('llm-mix', detail, undefined, { level: 'warn' });
  throw new MixLoadError(detail);
}

// HQ is the single writer. Keep provider resets separate from periodic usage
// snapshots so a stale poll cannot reopen the pool or replace account data.
function relayQuotas(path: string): Map<string, number> {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (!isObj(data)) return new Map();
    const windows = new Map<string, number>();
    for (const [key, value] of Object.entries(data)) {
      const until = typeof value === 'string' ? Date.parse(value) : num(value);
      if (until !== null && Number.isFinite(until)) windows.set(key, until);
    }
    return windows;
  } catch { return new Map(); }
}

// COMPAT(parent-relay-quota) · introduced: #49914 · remove when parent-only markers have drained.
function migrateRelayQuotas(path: string, windows: Map<string, number>, policy: MixPolicy, rows: readonly PaceRow[]): void {
  const migrated = new Map(windows);
  const events: { parent: string; pools: string[]; until: number; reason: string }[] = [];
  for (const [parent, pools] of payerPools(policy)) {
    const until = migrated.get(parent);
    if (until === undefined) continue;
    const hit = rows.filter(r => pools.includes(r.id) && r.usedPercent !== null && r.usedPercent >= r.capPercent).map(r => r.id);
    const targets = hit.length ? hit : pools;
    for (const pool of targets) migrated.set(pool, Math.max(migrated.get(pool) ?? 0, until));
    migrated.delete(parent);
    events.push({ parent, pools: targets, until, reason: hit.length ? 'usage-at-limit' : 'no-limit-evidence-all-pools' });
  }
  if (!events.length) return;
  try { writeRelayQuotas(path, migrated); }
  catch { debug.log('llm-mix', 'relay-quota-migration-deferred', { parents: events.map(e => e.parent) }, { level: 'warn' }); return; }
  windows.clear();
  for (const [key, until] of migrated) windows.set(key, until);
  for (const event of events) debug.log('llm-mix', 'relay-quota-migrated', event);
}

export function recordRelayQuota(payer: string, until: number): void {
  const us = require('../../statusline/sources/llm-usage.js') as typeof import('../../statusline/sources/llm-usage.js');
  const path = us.llmUsageCachePath() + '.relay-quota';
  const windows = relayQuotas(path);
  windows.set(payer, Math.max(windows.get(payer) ?? 0, until));
  const policy = loadMix().policy;
  if (policy) {
    const snap = us.readLlmUsageSnapshot(us.llmUsageCachePath());
    const { caps, prepaidBudgets } = packPacingCaps();
    const rows = snap ? paceRowsWithBudgets(snap.accounts, caps, policy, Date.now(), snap.ts, prepaidBudgets) : [];
    migrateRelayQuotas(path, windows, policy, rows);
  }
  writeRelayQuotas(path, windows);
  liveMemo = null;
}

function writeRelayQuotas(path: string, windows: Map<string, number>): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = path + '.' + process.pid;
  writeFileSync(temp, JSON.stringify(Object.fromEntries(windows)));
  renameSync(temp, path);
}

export interface LivePacing { readonly exhausted?: ReadonlySet<string>; readonly policy: MixPolicy; readonly rows: readonly PaceRow[]; readonly factors: Readonly<Record<string, number>>; readonly opPhase: string | null; readonly phase: MixPhase; readonly order: readonly string[] }
const LIVE_MEMO_MS = 30_000; // not-policy: one claim / one voice turn burst reads the same snapshot
// HQ publishes by atomic rename. Check the file identity before reading so a concurrent
// replacement can only cause an extra refresh, never stamp old data with a new key.
function relayQuotaKey(path: string): string {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.ctimeNs}:${stat.size}` : '-';
}

let liveMemo: { quotaKey: string; expires: number; at: number; mixPath: string; usagePath: string; out: LivePacing | null } | null = null;
export function resetLivePacing(): void { liveMemo = null; fileCache = null; }

/** Read account caps, daily credit budgets/floors, and prepaid account IDs from `accounts.yaml`. */
export function packPacingCaps(): { readonly caps: Record<string, number | null>; readonly prepaidBudgets: Record<string, PrepaidBudgetSpec>; readonly prepaid: string[] } {
  const caps: Record<string, number | null> = {};
  const prepaidBudgets: Record<string, PrepaidBudgetSpec> = {};
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { loadLlmAccountPack } = require('./llm-accounts.js') as typeof import('./llm-accounts.js');
    for (const [p, pp] of Object.entries(loadLlmAccountPack().pack?.providers ?? {})) {
      for (const [a, ap] of Object.entries(pp.accounts)) {
        const id = `${p}:${a}`;
        caps[id] = ap.capPercent;
        if (ap.capPercent === null || ap.dailyCreditBudget !== null || ap.creditFloor !== null) {
          prepaidBudgets[id] = { dailyCreditBudget: ap.dailyCreditBudget, creditFloor: ap.creditFloor };
        }
      }
    }
    // CLAUDE-STOP-80: the ACP payers' stop lines (llm-pack acpWindowCaps) cap every account of that payer (`caps[<payer>]`).
    for (const [brain, w] of Object.entries(loadLlmAccountPack().pack?.acpWindows ?? {})) caps[brain] = w.capPercent;
  } catch { /* caps default 100 */ }
  const prepaid = Object.entries(caps).filter(([, c]) => c === null).map(([id]) => id);
  return { caps, prepaidBudgets, prepaid };
}

/** The pacing now: mix.yaml ⊕ usage snapshot ⊕ caps (llm-accounts) ⊕ eln phase ⊕ codex subscription phase. null = no mix.yaml. */
export function livePacing(nowMs = Date.now(), packDir?: string): LivePacing | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const us = require('../../statusline/sources/llm-usage.js') as typeof import('../../statusline/sources/llm-usage.js');
    const mixPath = llmMixPath(packDir);
    const usagePath = us.llmUsageCachePath();
    const quotaPath = usagePath + '.relay-quota';
    const quotaKey = relayQuotaKey(quotaPath);
    // Check before using the memo: a mix can disappear while its pacing is cached.
    const policy = requireMix(packDir);
    // A process can enter a different policy pack or isolated state during the memo window.
    if (liveMemo?.mixPath === mixPath && liveMemo.usagePath === usagePath && liveMemo.out?.policy === policy
      && liveMemo.quotaKey === quotaKey && nowMs < liveMemo.expires && nowMs >= liveMemo.at) return liveMemo.out;
    let expires = nowMs + LIVE_MEMO_MS;
    let out: LivePacing | null = null;
    if (policy) {
      /* eslint-disable @typescript-eslint/no-require-imports */
      let snap: { ts: number; accounts: readonly UsageRowLike[] } | null = null;
      try { snap = us.parseLlmUsageSnapshot(readFileSync(usagePath, 'utf8')); } catch { snap = null; }
      const { caps, prepaidBudgets, prepaid } = packPacingCaps();
      let opPhase: string | null = null;
      try { opPhase = (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).liveActive(undefined, nowMs).active.phase; } catch { opPhase = null; }
      let phase: MixPhase = 'no-subscription';
      try {
        const lp = require('./llm-pack.js') as typeof import('./llm-pack.js');
        const raw = lp.loadLlmPack().raw;
        if (raw?.roles) phase = (require('./llm-roles.js') as typeof import('./llm-roles.js')).currentSubscriptionPhase(raw).phase;
      } catch { /* default */ }
      /* eslint-enable @typescript-eslint/no-require-imports */
      const rows = snap ? paceRowsWithBudgets(snap.accounts, caps, policy, nowMs, snap.ts, prepaidBudgets) : [];
      const factors = payerFactors(rows, policy, opPhase, nowMs);
      const exhausted = new Set<string>();
      const quotas = relayQuotas(quotaPath);
      migrateRelayQuotas(quotaPath, quotas, policy, rows);
      for (const [payer, until] of quotas) {
        if (until <= nowMs) continue;
        exhausted.add(payer);
        factors[payer] = 0;
        for (const pool of payerPools(policy).get(payer) ?? []) { factors[pool] = 0; exhausted.add(pool); }
        expires = Math.min(expires, until);
      }
      aggregatePools(factors, policy);
      for (const parent of payerPools(policy).keys()) {
        if (factors[parent] === 0) exhausted.add(parent); else exhausted.delete(parent);
      }
      out = { policy, rows, factors, exhausted, opPhase, phase, order: burnOrder(rows, prepaid) };
    }
    liveMemo = { quotaKey, expires, at: nowMs, mixPath, usagePath, out };
    return out;
  } catch (e) {
    if (e instanceof MixLoadError) throw e;
    return null;
  }
}

/** The live effective weights of a mixed use (null = no mix row / no mix.yaml → the reader keeps its own order). */
export function liveMixWeights(use: MixUse, nowMs = Date.now()): Record<string, number> | null {
  const lp = livePacing(nowMs);
  const base = lp?.policy.mix[use]?.[lp.phase];
  return lp && base ? effectiveMix(base, lp.policy, lp.factors) : null;
}

/** LLM-CURVE-BYPASS-PATHS: the live usage-curve factor of a provider (its best account's used % → the curve · no live rows or
 *  unknown used % → 1). The payer stays choosable while ANY of its windows still has curve room. */
export function livePayerCurve(provider: string, nowMs = Date.now()): number {
  const lp = livePacing(nowMs);
  if (!lp) return 1;
  const key = lp.policy.payers[provider] ?? provider;
  if (key.includes(':') || payerPools(lp.policy).has(key)) return lp.factors[key] ?? lp.policy.pacing.unknownPoolFactor ?? 0;
  const payer = curvePayerOf(provider, lp.policy);
  if (lp.exhausted?.has(payer)) return 0;
  const plan = planRows(lp.rows, payer, lp.policy);
  const used = (plan ?? lp.rows).filter(r => curvePayerOf(r.provider, lp.policy) === payer && r.usedPercent !== null).map(r => r.usedPercent!);
  return used.length ? usageCurveFactor(lp.policy, payer, plan ? Math.max(...used) : Math.min(...used)) : 1;
}

/** The live pace of a payer (best account) — null = no mix.yaml / no judged account. */
export function livePayerPace(payer: string, nowMs = Date.now()): number | null {
  const lp = livePacing(nowMs);
  return lp ? payerPace(lp.rows, payer, lp.policy) : null;
}

/** DSP: the live payer factor of a worker kind (mixed / unknown payer = 1). */
export function liveKindFactor(kind: string, nowMs = Date.now()): number {
  const lp = livePacing(nowMs);
  const payer = lp?.policy.payers[kind];
  return lp && payer && payer !== 'mixed' ? lp.factors[payer] ?? 1 : 1;
}

/** Pace per account id for the llm-accounts route (hot → demoted · lower pace first inside a provider). */
export function livePaceById(nowMs = Date.now()): Record<string, { pace: number | null; state: PaceState; why: string }> {
  const { remoteHandHqEln, hqAccountPaceSync } = require('../remote-hand/hq-ledger.js') as typeof import('../remote-hand/hq-ledger.js');
  const hq = remoteHandHqEln();
  if (hq) {
    const result = hqAccountPaceSync(hq);
    if (!isObj(result)) throw new Error('HQ account pace: invalid response');
    const rows: Record<string, { pace: number | null; state: PaceState; why: string }> = {};
    for (const [id, value] of Object.entries(result)) {
      if (!isObj(value) || (value.pace !== null && num(value.pace) === null) || !PACE_STATES.includes(value.state as PaceState) || typeof value.why !== 'string') throw new Error('HQ account pace: invalid row');
      rows[id] = { pace: value.pace as number | null, state: value.state as PaceState, why: value.why };
    }
    return rows;
  }
  const lp = livePacing(nowMs);
  return Object.fromEntries((lp?.rows ?? []).map(r => [r.id, { pace: r.pace, state: r.state, why: r.why }]));
}

/** The lint context from the pack itself (hands.yaml models · runtimes kinds · uses.yaml loop-voice grades · accounts.yaml
 *  providers) ⊕ the eln phases (op-phase.yaml — absent/unreadable = not checked). */
export function mixLintContext(raw: { readonly accounts: Obj; readonly uses: Obj; readonly hands: Obj }, opPhases?: readonly string[]): MixLintContext {
  const handModels = isObj(raw.hands.models) ? Object.keys(raw.hands.models) : [];
  const kinds = new Set<string>();
  const rt = isObj(raw.hands.runtimes) ? raw.hands.runtimes : {};
  for (const sec of [rt.tiers, rt.p0]) if (isObj(sec)) for (const v of Object.values(sec)) if (Array.isArray(v)) for (const k of v) if (typeof k === 'string') kinds.add(k);
  const uses = isObj(raw.uses.uses) ? raw.uses.uses : {};
  const lv = isObj(uses['loop-voice']) ? uses['loop-voice'] as Obj : {};
  const voiceGrades: Record<string, string[]> = {};
  if (isObj(lv.grades)) for (const [g, steps] of Object.entries(lv.grades)) voiceGrades[g] = Array.isArray(steps) ? steps.map(x => (typeof x === 'string' ? x : isObj(x) && typeof x.route === 'string' ? x.route : '')).map(x => x.replace(/^route:/u, '').split('@')[0]!.trim()).filter(Boolean) : [];
  const payers = [...(isObj(raw.accounts.providers) ? Object.keys(raw.accounts.providers) : []), 'claude', 'agy'];
  const forbid = Array.isArray(raw.uses.forbid) ? raw.uses.forbid.filter((x): x is string => typeof x === 'string') : [];
  return { handModels, kinds: [...kinds], voiceGrades, payers, ...(opPhases ? { opPhases } : {}), forbidReview: forbid };
}

/** `eln llm policy lint|show`: mix.yaml problems against `raw` (the pack in the same directory). */
export function lintMixFile(raw: { readonly accounts: Obj; readonly uses: Obj; readonly hands: Obj; readonly roles?: Obj }, dir: string): string[] {
  const { policy, errors, present } = loadMix(dir);
  if (!present) return [];
  if (!policy) return errors;
  let opPhases: string[] | undefined;
  try { opPhases = Object.keys((require('../op-phase/live.js') as typeof import('../op-phase/live.js')).livePhasePolicy().phases); } catch { opPhases = undefined; }
  let handColumns: Partial<Record<MixPhase, Record<string, string[]>>> | undefined;
  try {
    const { derivedHandTiers } = require('./llm-roles.js') as typeof import('./llm-roles.js');
    handColumns = {};
    for (const ph of MIX_PHASES) { const t = derivedHandTiers(raw, ph); if (t) handColumns[ph] = t; }
  } catch { handColumns = undefined; }
  return lintMix(policy, { ...mixLintContext(raw, opPhases), ...(handColumns ? { handColumns } : {}) }, llmMixPath(dir));
}

export interface WeeklyPacingAccountView {
  readonly id: string;
  readonly provider: string;
  readonly account: string;
  readonly remainingPercent: number | null;
  readonly resetsAtMs: number | null;
  readonly hoursLeft: number | null;
  readonly pace: number | null;
  readonly state: PaceState;
  readonly factor: number;
}
export interface WeeklyPacingException {
  readonly kind: 'no-usage-fact' | 'hot-burn' | 'window-at-cap' | 'mix-invalid';
  readonly target: string;
  readonly detail: string;
}
export interface WeeklyPacingSummary {
  readonly accounts: readonly WeeklyPacingAccountView[];
  readonly burnPriority: readonly string[];
  readonly payerFactors: Readonly<Record<string, number>>;
  readonly exceptions: readonly WeeklyPacingException[];
  readonly handMixEffective?: Readonly<Record<string, number>>;
}

/**
 * Evaluate secret-free per-account weekly remaining/reset/pace, burn priority, mixed ratios,
 * and exception conditions under `mix.yaml` + account caps (for Guardian fuel & usage consumers).
 */
export function evaluateWeeklySubscriptionPacing(
  usage: readonly UsageRowLike[] | null,
  caps: Readonly<Record<string, number | null>>,
  now: Date,
  opPhase: string | null = null,
  mixOverride?: { readonly policy: MixPolicy | null; readonly errors: readonly string[] },
): WeeklyPacingSummary {
  const exceptions: WeeklyPacingException[] = [];
  const loadedMix = mixOverride ?? loadMix();
  if (!loadedMix.policy) {
    const detail = 'AI mix llm/mix.yaml is missing or broken.';
    debug.log('llm-mix', detail, undefined, { level: 'warn' });
    exceptions.push({
      kind: 'mix-invalid',
      target: 'llm/mix.yaml',
      detail,
    });
    return { accounts: [], burnPriority: [], payerFactors: {}, exceptions };
  }
  const prepaid = Object.entries(caps).filter(([, cap]) => cap === null).map(([id]) => id);
  const nowMs = now.getTime();
  const safeUsage = usage ?? [];
  for (const u of safeUsage) {
    if (u.status !== 'ok') {
      exceptions.push({
        kind: 'no-usage-fact',
        target: `${SNAPSHOT_PAYER[u.provider] ?? u.provider}:${u.account}`,
        detail: `usage status=${u.status} (held unknown factor without secrets)`,
      });
    }
  }
  const rows = paceRows(safeUsage, caps, loadedMix.policy, nowMs);
  for (const r of rows) {
    if (r.state === 'hot') {
      exceptions.push({ kind: 'hot-burn', target: r.id, detail: r.why });
    } else if (r.state === 'at_cap') {
      exceptions.push({ kind: 'window-at-cap', target: r.id, detail: r.why });
    }
  }
  const order = burnOrder(rows, prepaid);
  const factors = payerFactors(rows, loadedMix.policy, opPhase, nowMs);
  const handMedium = loadedMix.policy.mix['hand-medium'];
  const baseMix = handMedium?.subscription ?? Object.values(loadedMix.policy.mix)[0]?.subscription;
  const handMixEffective = baseMix ? effectiveMix(baseMix, loadedMix.policy, factors) : undefined;
  const accounts: WeeklyPacingAccountView[] = rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    account: r.id.includes(':') ? r.id.slice(r.id.indexOf(':') + 1) : r.id,
    remainingPercent: r.usedPercent === null ? null : Math.max(0, Math.round((r.capPercent - r.usedPercent) * 10) / 10),
    resetsAtMs: r.hoursLeft === null ? null : Math.round(nowMs + r.hoursLeft * 3_600_000),
    hoursLeft: r.hoursLeft,
    pace: r.pace,
    state: r.state,
    factor: r.factor,
  }));
  return {
    accounts,
    burnPriority: order,
    payerFactors: factors,
    exceptions,
    ...(handMixEffective ? { handMixEffective } : {}),
  };
}

/** Pool reads fail closed when usage is partial; payer-only reads keep their established fallback. */
export function livePoolFactor(key: string, nowMs = Date.now()): number {
  const lp = livePacing(nowMs);
  return lp?.factors[key] ?? (key.includes(':') ? lp?.policy.pacing.unknownPoolFactor ?? 0 : 1);
}
