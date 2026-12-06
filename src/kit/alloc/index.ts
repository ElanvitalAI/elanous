// kit/alloc — LLM-SPEND-METERING (0.4.3 P0 · owner GUARDIAN):
// Records every completed LLM call's verified identity (seat · loop-agent · chain), purpose,
// tokens (in/out), and USD cost (subscription vs paid) atomically onto the existing allocation
// lease ledger (`resource-ledger/events.jsonl`), so `eln alloc who` and `eln alloc top --provider openai-codex`
// show real per-seat/per-agent token & cost shares with ≤ 5% unattributed calls.
import { allocView, newAllocId, type AllocDeps } from '../../allocation/alloc.js';
import type {
  AllocBilling,
  AllocBudgetPolicy,
  AllocConsumer,
  AllocIdentity,
  AllocIdentityLink,
  AllocLedgerEvent,
  AllocPurpose,
  AllocPurposeKind,
} from '../../allocation/alloc-events.js';
import { ALLOC_PURPOSE_KINDS, validAllocId } from '../../allocation/alloc-events.js';
import { byPurpose, byWho, foldAllocations, meteringKpi, topConsumers, type AllocGroup, type AllocRow } from '../../allocation/fold.js';
import { resolveCallerIdentity, UNATTRIBUTED, type AllocEnv } from '../../allocation/identity.js';
import { effectivePolicy, normalizeProvider } from '../../allocation/policy.js';
import { recordAllocEvents, recordAllocEventsWith, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';

export { allocView, byPurpose, byWho, effectivePolicy, foldAllocations, meteringKpi, normalizeProvider, topConsumers };
export type { AllocBilling, AllocBudgetPolicy, AllocGroup, AllocIdentity, AllocPurpose, AllocPurposeKind, AllocRow };

const SEAT_RE = /^[A-Z][A-Z0-9_-]{0,63}$/;

export interface SpendIdentityInput {
  readonly env?: AllocEnv;
  readonly cwd?: string;
  readonly seatHint?: string | null;
  readonly loopAgentHint?: string | null;
  readonly roleHint?: string | null;
}

/** Resolve spend attribution from process context plus ambient seat/loop/role hints (never invents fake seats). */
export function resolveSpendIdentity(input: SpendIdentityInput = {}): AllocIdentity {
  const base = resolveCallerIdentity(input.env ?? process.env, input.cwd ?? process.cwd());
  const chain: AllocIdentityLink[] = [...base.chain];

  if (!chain.some(l => l.kind === 'seat') && input.seatHint) {
    const up = input.seatHint.trim().toUpperCase();
    if (SEAT_RE.test(up) && up !== 'LOCAL' && up !== 'UNKNOWN') {
      chain.unshift({ kind: 'seat', id: up, source: 'ambient:seat' });
    }
  }
  if (!chain.some(l => l.kind === 'loop-agent')) {
    const explicitAgent = (input.loopAgentHint ?? '').trim();
    const fallbackRole = chain.length === 0 ? (input.roleHint ?? '').trim() : '';
    const agentRaw = explicitAgent || fallbackRole;
    if (agentRaw && validAllocId(agentRaw) && agentRaw.toLowerCase() !== 'unknown') {
      chain.push({ kind: 'loop-agent', id: agentRaw.toLowerCase(), source: 'ambient:agent' });
    }
  }

  const principal = chain.at(-1);
  return principal ? { ...principal, chain } : UNATTRIBUTED;
}

export interface SpendPurposeInput {
  readonly purpose?: AllocPurpose | AllocPurposeKind;
  readonly site?: string;
  readonly role?: string;
  readonly jobKind?: string;
  readonly ref?: string;
}

/** Map explicit purpose or call-site metadata (site · role · jobKind) to a canonical AllocPurposeKind. */
export function inferSpendPurpose(input: SpendPurposeInput = {}): AllocPurpose {
  const ref = input.ref?.trim() || undefined;
  if (input.purpose) {
    if (typeof input.purpose === 'string') {
      if ((ALLOC_PURPOSE_KINDS as readonly string[]).includes(input.purpose) && input.purpose !== 'unspecified') {
        return { kind: input.purpose as AllocPurposeKind, ...(ref ? { ref } : {}) };
      }
    } else if (input.purpose.kind !== 'unspecified') {
      return { ...input.purpose, ...(ref && !input.purpose.ref ? { ref } : {}) };
    }
  }
  const probe = [input.role, input.jobKind, input.site].filter(Boolean).join(' ').toLowerCase();
  if (/p0[-_]?cell/u.test(probe)) return { kind: 'p0-cell', ...(ref ? { ref } : {}), inferred: true };
  if (/\bcut\b|release[-_]?cut/u.test(probe)) return { kind: 'cut', ...(ref ? { ref } : {}), inferred: true };
  if (/review|self-review/u.test(probe)) return { kind: 'review', ...(ref ? { ref } : {}), inferred: true };
  if (/compact/u.test(probe)) return { kind: 'compaction', ...(ref ? { ref } : {}), inferred: true };
  if (/voice/u.test(probe)) return { kind: 'voice', ...(ref ? { ref } : {}), inferred: true };
  if (/gate|pregate|test/u.test(probe)) return { kind: 'gate', ...(ref ? { ref } : {}), inferred: true };
  if (/experiment|sim|bench/u.test(probe)) return { kind: 'experiment', ...(ref ? { ref } : {}), inferred: true };
  if (/author|judge|agent-turn|hand|mission|domain-|chat|worker|loop/u.test(probe)) {
    return { kind: 'work', ...(ref ? { ref } : {}), inferred: true };
  }
  return { kind: 'unspecified', ...(ref ? { ref } : {}) };
}

export interface MeterLlmCallSpendInput {
  readonly provider: string;
  readonly model?: string;
  readonly account?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly usd?: number;
  readonly billing?: AllocBilling;
  readonly consumer?: AllocConsumer;
  readonly purpose?: AllocPurpose | AllocPurposeKind;
  readonly site?: string;
  readonly role?: string;
  readonly jobKind?: string;
  readonly ref?: string;
  readonly who?: AllocIdentity;
  readonly seatHint?: string | null;
  readonly loopAgentHint?: string | null;
  readonly id?: string;
}

export interface MeterLlmCallSpendResult {
  readonly recorded: boolean;
  readonly id: string;
  readonly who: AllocIdentity;
  readonly purpose: AllocPurpose;
  readonly provider: string;
  readonly tokens: number;
  readonly usd: number;
}

function finiteNonNeg(n: number | undefined): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Atomically record a completed LLM call's identity, purpose, tokens, and USD cost onto the allocation lease ledger.
 *  Never throws (fail-soft metering must never disrupt an LLM turn). */
export function meterLlmCallSpend(input: MeterLlmCallSpendInput, deps: AllocDeps = {}): MeterLlmCallSpendResult {
  const now = (deps.now ?? (() => new Date()))();
  const provider = normalizeProvider(input.provider || 'unknown');
  const who = input.who ?? resolveSpendIdentity({
    env: deps.env,
    cwd: deps.cwd,
    seatHint: input.seatHint,
    loopAgentHint: input.loopAgentHint,
    roleHint: input.role,
  });
  const purpose = inferSpendPurpose({
    purpose: input.purpose,
    site: input.site,
    role: input.role,
    jobKind: input.jobKind,
    ref: input.ref,
  });
  const inputTokens = finiteNonNeg(input.inputTokens) ?? 0;
  const outputTokens = finiteNonNeg(input.outputTokens) ?? 0;
  const tokens = inputTokens + outputTokens;
  const usdRaw = finiteNonNeg(input.usd) ?? 0;
  const usd = Math.round(usdRaw * 1e6) / 1e6;
  const consumer: AllocConsumer = input.consumer ?? 'seat-turn';
  const id = input.id ?? newAllocId(consumer, now);
  const at = now.toISOString();

  const path = deps.path ?? (process.env.ELANOUS_SPEND_METER_PATH?.trim() || resourceLedgerPath());
  // Guard: never pollute the production ledger during unit tests unless an explicit test ledger path was provided.
  if (!deps.path && !process.env.ELANOUS_SPEND_METER_PATH?.trim() && (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test')) {
    return { recorded: false, id, who, purpose, provider, tokens, usd };
  }

  try {
    const resource = {
      type: 'llm' as const,
      provider,
      ...(input.model ? { model: input.model } : {}),
      ...(input.account ? { account: input.account } : {}),
    };
    const billing: AllocBilling = input.billing ?? (provider === 'openrouter' ? 'paid' : 'unknown');
    const reserve: AllocLedgerEvent = {
      event: 'alloc.reserve',
      at,
      id,
      who,
      purpose,
      resource,
      amount: { ...(tokens > 0 ? { tokens } : {}), ...(usd > 0 ? { usd } : {}) },
      ttlMs: 60_000, // 출처: single settled LLM call spend record
      consumer,
    };
    const grantRow: AllocLedgerEvent = {
      event: 'alloc.grant',
      at,
      id,
      resource,
      expiresAt: at,
      mode: 'granted',
      reason: 'metered:llm-call-spend',
      alerts: [],
    };
    const releaseRow: AllocLedgerEvent = {
      event: 'alloc.release',
      at,
      id,
      by: who.id,
      usage: {
        inputTokens,
        outputTokens,
        usd,
        billing,
        basis: 'caller',
      },
    };
    // SPEND-METER-APPEND-ONLY: a fresh random id cannot already be in the ledger — append without the 132 MB read ⊕ fold
    // inside the global lock. Only a caller-supplied id (a retry of the same call) is de-duplicated against the ledger.
    if (input.id === undefined) {
      recordAllocEvents(path, [reserve, grantRow, releaseRow]);
      return { recorded: true, id, who, purpose, provider, tokens, usd };
    }
    const appended = recordAllocEventsWith(path, (events) => {
      const existing = foldAllocations(events, now).some(r => r.id === id);
      return existing ? [] : [reserve, grantRow, releaseRow];
    });
    return { recorded: appended.length > 0, id, who, purpose, provider, tokens, usd };
  } catch {
    return { recorded: false, id, who, purpose, provider, tokens, usd };
  }
}

/** Format `eln alloc top --provider <p>` report lines with per-identity token & USD breakdown and unattributed KPI. */
export function formatTopSpendTable(
  rows: readonly AllocRow[],
  policy: AllocBudgetPolicy,
  provider?: string,
): { readonly groups: readonly AllocGroup[]; readonly kpi: ReturnType<typeof meteringKpi>; readonly text: string } {
  const filtered = provider ? rows.filter(r => r.resource.type === 'llm' && normalizeProvider(r.resource.provider) === normalizeProvider(provider)) : rows;
  const groups = topConsumers(rows, policy, provider);
  const kpi = meteringKpi(filtered);
  const lines = groups.length
    ? groups.map(g => `${g.key.padEnd(28)} ${String(g.grants).padStart(4)}건  ${String(Math.round(g.share * 100)).padStart(3)}%  tok ${g.tokens}  $${g.usd.toFixed(4)} (유료 $${g.paidUsd.toFixed(4)})`)
    : ['(없음)'];
  lines.push(`— 미터링 KPI: 미귀속 ${kpi.unattributed}/${kpi.total} (${Math.round(kpi.unattributedShare * 100)}%) · 목적 미상 ${kpi.unspecified}/${kpi.total} (${Math.round(kpi.unspecifiedShare * 100)}%)`);
  return { groups, kpi, text: lines.join('\n') };
}
