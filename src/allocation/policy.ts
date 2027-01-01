// ALLOCATION-BUDGET policy — budgets are data on the lease ledger (`alloc-budget-policy` rows written by OP · RES · GUARDIAN);
// the values below are only the fallback when no such row exists yet (OPS «운영 config 최소화 · 기본값은 코드로»).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AllocBudgetPolicy, AllocBudgetPolicyEvent, AllocPurposeKind } from './alloc-events.js';
import { ALLOC_PURPOSE_KINDS } from './alloc-events.js';
import { loadOpsPolicyPack } from '../definitions/ops-policy.js';
import { llmPackFile, readOne } from '../kit/resource-facts/llm-pack-reader.js';
import { withOpsValues } from '../kit/ops-values/live.js';

function accountValues() {
  const { raw } = readOne(llmPackFile('accounts'));
  if (!raw || raw.version !== 1) return { daily: 0, grok: 0 };
  const providers = (withOpsValues('llm/accounts.yaml', raw) as typeof raw).providers as any;
  const daily = providers?.openrouter?.accounts?.default?.daily_credit_budget;
  const grok = providers?.grok?.weekly_cap_percent;
  return {
    daily: typeof daily === 'number' && Number.isFinite(daily) && daily >= 0 ? daily : 0,
    grok: typeof grok === 'number' && Number.isFinite(grok) && grok >= 0 && grok <= 100 ? grok : 0,
  };
}

const defaultAccounts = accountValues();

/** Who may author a budget row that the allocator trusts (others are kept in the ledger but ignored). */
export const POLICY_WRITERS = ['OP', 'RES', 'GUARDIAN', 'loop:guardian'] as const;

export const DEFAULT_ALLOC_POLICY: AllocBudgetPolicy = {
  version: 'default-1127',
  providers: {
    // 95 % = MODEL-BY-DIFFICULTY ACCOUNT_CAP = 연료관 FUEL_EXHAUSTED (new cells step a tier down there).
    codex: { windowCapPct: 95, stepDownTo: 'openrouter' },
    claude: { windowCapPct: 95, stepDownTo: 'codex' },
    zai: { windowCapPct: 95, stepDownTo: 'openrouter' },
    // grok: the account policy supplies the weekly ceiling.
    grok: { windowCapPct: defaultAccounts.grok, stepDownTo: 'openrouter' },
    // OpenRouter = paid credits (CEO: allowed, tracked against the daily cap).
    // A paid request without its own estimate reserves estUsdPerGrant until the release settles the real $ (no unbounded grants).
    openrouter: { paid: true, dailyUsd: defaultAccounts.daily, estUsdPerGrant: 0.25 },
  },
  paidDailyCapUsd: defaultAccounts.daily,
  alertAtPct: 80,
  scarceAtPct: 80,
  seatShareMaxPct: 40,
  purposeCeilingPct: { 'p0-cell': 100, cut: 100, review: 95, gate: 95, work: 90, compaction: 90, voice: 80, experiment: 70, unspecified: 85 },
  // 컷·발행 창 (KST 03:00–06:30 · CEO «컷은 늦게 · 발행 06:00»).
  cutWindow: { start: '03:00', end: '06:30', reservePct: 20 },
  // Host capacity is RES's call; unlisted hosts are unmeasured (granted and recorded, never blocked).
  hostSlots: {},
  // Empty = the resource-facts host census (unpaid, non-HQ, by priority) at grant time — no host names in code (RESOURCE-FACTS).
  hostOrder: [],
};

/** Provider names follow the usage snapshot (codex · claude · grok · openrouter · zai); router spellings fold in. */
export function normalizeProvider(p: string): string {
  const v = p.trim().toLowerCase();
  return v === 'openai-codex' || v === 'openai' ? 'codex' : v === 'anthropic' ? 'claude' : v === 'glm' || v === 'z-ai' ? 'zai' : v === 'xai' ? 'grok' : v;
}

export const purposeRank = (k: AllocPurposeKind): number => ALLOC_PURPOSE_KINDS.indexOf(k);
export const isUrgent = (k: AllocPurposeKind): boolean => k === 'p0-cell' || k === 'cut';

/** Merge a partial policy over a base: top-level fields replace, nested maps merge key by key (a provider entry field by field). */
export function mergePolicy(base: AllocBudgetPolicy, p: Partial<AllocBudgetPolicy>): AllocBudgetPolicy {
  const providers: Record<string, AllocBudgetPolicy['providers'][string]> = { ...base.providers };
  for (const [k, v] of Object.entries(p.providers ?? {})) providers[k] = { ...(base.providers[k] ?? {}), ...v };
  return { ...base, ...p, providers, purposeCeilingPct: { ...base.purposeCeilingPct, ...p.purposeCeilingPct },
    cutWindow: { ...base.cutWindow, ...p.cutWindow }, hostSlots: { ...base.hostSlots, ...p.hostSlots },
    ...(base.vmHourlyUsd || p.vmHourlyUsd ? { vmHourlyUsd: { ...base.vmHourlyUsd, ...p.vmHourlyUsd } } : {}) };
}

/** The latest trusted policy row merged over the defaults (a row may set only some fields). */
export function effectivePolicy(events: readonly { event: string }[]): AllocBudgetPolicy & { source: string } {
  const row = [...events].reverse().find((e): e is AllocBudgetPolicyEvent =>
    e.event === 'alloc-budget-policy' && (POLICY_WRITERS as readonly string[]).includes((e as AllocBudgetPolicyEvent).by));
  let pack = DEFAULT_ALLOC_POLICY;
  let packSource = 'default';
  try { pack = loadOpsPolicyPack().allocationBudget; packSource = 'ops-policy-pack'; } catch { /* preserve defaults on invalid pack */ }
  const values = accountValues();
  pack = mergePolicy(pack, { paidDailyCapUsd: values.daily, providers: { openrouter: { dailyUsd: values.daily }, grok: { windowCapPct: values.grok } } });
  const base = row ? mergePolicy(pack, row.policy) : pack;
  const source = row ? `${row.by}@${row.at} ⊕ ${packSource}` : packSource;
  // LLM-ACCOUNT-POLICY-WIRING: the grok weekly cap is the policy pack's (one source) — a trusted budget row overrides it
  // only when that row itself sets grok's windowCapPct.
  if (row?.policy.providers?.grok?.windowCapPct !== undefined) return { ...base, source };
  let grokCap: number | undefined;
  try { grokCap = (require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js')).decidedGrokWeeklyCap('alloc-budget'); } catch { grokCap = undefined; }
  if (grokCap === undefined || !base.providers.grok) return { ...base, source };
  return { ...mergePolicy(base, { providers: { grok: { ...base.providers.grok, windowCapPct: grokCap } } }), source: `${source} ⊕ llm-accounts` };
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** KST wall-clock minutes of the day. */
export const kstMinutes = (now: Date): number => (now.getUTCHours() * 60 + now.getUTCMinutes() + 540) % 1440;
/** KST calendar day (YYYY-MM-DD). */
export const kstDay = (now: Date): string => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
export function inCutWindow(policy: AllocBudgetPolicy, now: Date): boolean {
  const m = kstMinutes(now); const s = minutes(policy.cutWindow.start); const e = minutes(policy.cutWindow.end);
  return s <= e ? m >= s && m < e : m >= s || m < e;
}

export interface CutReserveResult {
  readonly reservePct: number;
  readonly unreadable: boolean;
  readonly alert?: string;
}

export interface CutReserveInput {
  readonly rows: readonly {
    readonly id: string;
    readonly purpose: { readonly kind: string };
    readonly state: string;
    readonly grantedAt?: string;
    readonly releasedAt?: string;
    readonly resource: { readonly type: string; readonly provider?: string };
  }[];
  readonly snap: {
    readonly accounts: readonly { readonly provider: string; readonly usedPercent: number | null; readonly leftUsd?: number; readonly status: string }[];
  } | null;
  readonly provider?: string;
  /** Optional direct reader of release subscription use % (0-100); null/undefined/throw = unreadable. */
  readonly readReleaseUsePct?: () => number | null | undefined;
  /** Key (or ledger path) for persisting last-known reserve across unreadable reads and process restarts. */
  readonly stateKey?: string;
}

interface CutReserveProviderState {
  lastReservePct: number;
  cutStarts: Record<string, number>;
  measurement?: 'alone' | 'not measured alone';
  accountFigurePct?: number;
}
type CutReserveStateMap = Record<string, CutReserveProviderState>;

const cutReserveStateMem = new Map<string, CutReserveStateMap>();

function stateFilePath(stateKey?: string): string | null {
  if (!stateKey || (!stateKey.includes('/') && !stateKey.includes('\\'))) return null;
  return join(dirname(stateKey), 'cut-reserve-state.json');
}

function loadCutReserveState(stateKey?: string): CutReserveStateMap {
  const memKey = stateKey ?? '__default__';
  const file = stateFilePath(stateKey);
  if (file && existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as CutReserveStateMap;
      if (parsed && typeof parsed === 'object') {
        cutReserveStateMem.set(memKey, parsed);
        return parsed;
      }
    } catch { /* fall back to in-memory state */ }
  }
  const existing = cutReserveStateMem.get(memKey);
  if (existing) return existing;
  const fresh: CutReserveStateMap = {};
  cutReserveStateMem.set(memKey, fresh);
  return fresh;
}

function saveCutReserveState(stateKey: string | undefined, state: CutReserveStateMap): void {
  const memKey = stateKey ?? '__default__';
  cutReserveStateMem.set(memKey, state);
  const file = stateFilePath(stateKey);
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, file);
  } catch { /* non-fatal: in-memory state remains valid */ }
}

function readSnapProviderUsedPct(snap: CutReserveInput['snap'], provider: string): number | null {
  const p = normalizeProvider(provider);
  const ok = (snap?.accounts ?? []).filter(a => normalizeProvider(a.provider) === p && a.status === 'ok');
  if (p === 'openrouter') return ok.length ? (ok.some(a => (a.leftUsd ?? 1) > 0) ? 0 : 100) : null;
  const used = ok.map(a => a.usedPercent).filter((u): u is number => typeof u === 'number' && Number.isFinite(u));
  if (!used.length) return null;
  return p === 'zai' ? Math.max(...used) : Math.min(...used);
}

/** Record the provider's baseline usedPercent when a cut (release/publishing) allocation is granted. */
export function noteCutStart(stateKey: string | undefined, provider: string, cutId: string, usedPct: number | null): void {
  if (usedPct === null || !Number.isFinite(usedPct)) return;
  const prov = normalizeProvider(provider);
  const state = loadCutReserveState(stateKey);
  const entry = state[prov] ?? (state[prov] = { lastReservePct: 0, cutStarts: {} });
  if (entry.cutStarts[cutId] === undefined) {
    entry.cutStarts[cutId] = usedPct;
    saveCutReserveState(stateKey, state);
  }
}

/**
 * Capacity (%) reserved for publishing (`purpose: 'cut'`), determined by actual subscription usage
 * rather than a fixed wall-clock window. When no release is running, reserve is 0 at any hour.
 * When usage cannot be read, the last known reserve stays and an owner alert is returned.
 */
export function cutReservePct(input: CutReserveInput): CutReserveResult {
  const prov = input.provider ? normalizeProvider(input.provider) : '_default';
  const state = loadCutReserveState(input.stateKey);
  const entry = state[prov] ?? (state[prov] = { lastReservePct: 0, cutStarts: {} });

  const activeCuts = input.rows.filter(
    r => r.purpose.kind === 'cut'
      && (r.state === 'active' || r.state === 'expired')
      && r.resource.type === 'llm'
      && (!input.provider || normalizeProvider(r.resource.provider ?? '') === prov),
  );

  if (activeCuts.length === 0) {
    if (entry.lastReservePct !== 0 || Object.keys(entry.cutStarts).length > 0 || entry.measurement !== undefined || entry.accountFigurePct !== undefined) {
      entry.lastReservePct = 0;
      entry.cutStarts = {};
      delete entry.measurement;
      delete entry.accountFigurePct;
      saveCutReserveState(input.stateKey, state);
    }
    return { reservePct: 0, unreadable: false };
  }

  if (input.readReleaseUsePct) {
    let raw: number | null | undefined;
    let failed = false;
    try { raw = input.readReleaseUsePct(); } catch { failed = true; }
    if (failed || raw === null || raw === undefined || typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      return {
        reservePct: entry.lastReservePct,
        unreadable: true,
        alert: `release use unreadable for ${prov}; keeping last reserve ${entry.lastReservePct}% (owner: OP)`,
      };
    }
    const pct = Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
    const changed = entry.lastReservePct !== pct || entry.measurement !== 'alone' || entry.accountFigurePct !== undefined;
    entry.lastReservePct = pct;
    entry.measurement = 'alone';
    delete entry.accountFigurePct;
    if (changed) saveCutReserveState(input.stateKey, state);
    return { reservePct: pct, unreadable: false };
  }

  const used = input.provider ? readSnapProviderUsedPct(input.snap, prov) : null;
  if (used === null) {
    return {
      reservePct: entry.lastReservePct,
      unreadable: true,
      alert: `release use unreadable for ${prov}; keeping last reserve ${entry.lastReservePct}% (owner: OP)`,
    };
  }

  // Account-wide snapshot delta conflates non-ledger work with release usage; keep last per-release reserve
  // and report the account figure separately instead of attributing account growth to the release.
  const changed = entry.measurement !== 'not measured alone' || entry.accountFigurePct !== used;
  entry.measurement = 'not measured alone';
  entry.accountFigurePct = used;
  if (changed) saveCutReserveState(input.stateKey, state);
  return {
    reservePct: entry.lastReservePct,
    unreadable: true,
    alert: `release use not measured alone for ${prov}; account figure ${used}% (owner: OP)`,
  };
}
