// GOAL-REPLAN (내부 문서 `GOAL-CONTRACT` §4.5) — mechanical contract comparison, learned-fact filtering,
// and revision/same-reason budget guards. Another brain's "ok" never overrides a mechanical "no".
import { isDeepStrictEqual } from 'node:util';
import type { GoalContract, GoalProof } from './index.js';

export type ReplanAuthority = 'none' | 'graph' | 'tc' | 'person';

export interface ReplacedProof {
  readonly id: string;
  readonly before: GoalProof;
  readonly after: GoalProof;
  readonly oldPreserved: boolean;
}

export interface ContractComparison {
  readonly authority: ReplanAuthority;
  readonly diff: string;
  readonly reasons: readonly string[];
  readonly changedRows: readonly string[];
  readonly replacedProofs: readonly ReplacedProof[];
}

export interface LearnedFact {
  readonly plan: string;
  readonly actual: string;
  readonly evidence: string;
}

export interface ReplanPolicyLimits {
  readonly maxReplans: number;
  readonly sameReasonSplit: number;
}

export const DEFAULT_REPLAN_LIMITS: ReplanPolicyLimits = {
  maxReplans: 2,
  sameReasonSplit: 2,
};

const PROOF_KIND_RANK: Readonly<Record<GoalProof['kind'], number>> = {
  test: 1,
  synthetic: 2,
  sim: 3,
  device: 4,
};

const AUTHORITY_RANK: Readonly<Record<ReplanAuthority, number>> = {
  none: 0,
  graph: 1,
  tc: 2,
  person: 3,
};

function elevate(current: ReplanAuthority, next: ReplanAuthority): ReplanAuthority {
  return AUTHORITY_RANK[next] > AUTHORITY_RANK[current] ? next : current;
}

function sameProof(a: GoalProof, b: GoalProof): boolean {
  return a.kind === b.kind && a.ref === b.ref && (a.command ?? '') === (b.command ?? '');
}

function allProofs(contract: GoalContract): GoalProof[] {
  return [
    ...contract.core.map(r => r.proof),
    ...contract.edges.map(r => r.proof),
    ...(contract.universe ?? []).map(r => r.proof),
  ];
}

/** Mechanically compare `before` and `after` contracts to determine who must approve the change. */
export function compareContracts(before: GoalContract, after: GoalContract): ContractComparison {
  let authority: ReplanAuthority = 'none';
  const reasons: string[] = [];
  const changedRows: string[] = [];
  const replacedProofs: ReplacedProof[] = [];
  const diffParts: string[] = [];
  const afterProofPool = allProofs(after);

  if ((before.goal ?? '') !== (after.goal ?? '')) {
    authority = elevate(authority, 'person');
    reasons.push('goal id changed');
  }
  if ((before.red_test ?? '') !== (after.red_test ?? '')) {
    authority = elevate(authority, 'graph');
    reasons.push('red_test changed');
    diffParts.push('red_test ~');
  }

  // Compare sim device
  if (before.sim && !after.sim) {
    authority = elevate(authority, 'tc');
    reasons.push('sim device removed');
    diffParts.push('sim -');
  } else if (!isDeepStrictEqual(before.sim, after.sim)) {
    authority = elevate(authority, 'graph');
    reasons.push('sim device changed');
    diffParts.push(before.sim ? 'sim ~' : 'sim +');
  }

  // Compare proof_budget
  const bSeeds = before.proof_budget?.seeds;
  const aSeeds = after.proof_budget?.seeds;
  const bMax = before.proof_budget?.scenes_max;
  const aMax = after.proof_budget?.scenes_max;
  if ((bSeeds !== undefined && (aSeeds === undefined || aSeeds < bSeeds)) || (bMax !== undefined && (aMax === undefined || aMax < bMax))) {
    authority = elevate(authority, 'tc');
    reasons.push('proof_budget reduced');
    diffParts.push('proof_budget -');
  } else if (!isDeepStrictEqual(before.proof_budget, after.proof_budget)) {
    authority = elevate(authority, 'graph');
    reasons.push('proof_budget updated');
    diffParts.push('proof_budget ~');
  }

  // Compare live_proof
  const bLive = Array.isArray(before.live_proof) ? before.live_proof : undefined;
  const aLive = Array.isArray(after.live_proof) ? after.live_proof : undefined;
  if (bLive && (!aLive || aLive.length < bLive.length)) {
    authority = elevate(authority, 'tc');
    reasons.push('live_proof removed or reduced');
    diffParts.push('live_proof -');
  } else if (!isDeepStrictEqual(before.live_proof, after.live_proof)) {
    authority = elevate(authority, 'graph');
    reasons.push('live_proof updated');
    diffParts.push('live_proof ~');
  }

  // Compare fault_without_edge
  if (!before.fault_without_edge && after.fault_without_edge && before.edges.length > 0) {
    authority = elevate(authority, 'tc');
    reasons.push('edges replaced with fault_without_edge');
  }

  // Compare core rows
  const bCore = new Map(before.core.map(r => [r.id, r]));
  const aCore = new Map(after.core.map(r => [r.id, r]));
  const coreTokens: string[] = [];
  for (const [id, b] of bCore) {
    const a = aCore.get(id);
    if (!a) {
      authority = elevate(authority, 'tc');
      reasons.push(`core row ${id} removed`);
      changedRows.push(id);
      coreTokens.push(`-${id}`);
      continue;
    }
    if (!isDeepStrictEqual(b, a)) {
      changedRows.push(id);
      coreTokens.push(`~${id}`);
      if (b.claim !== a.claim) {
        authority = elevate(authority, 'person');
        reasons.push(`core ${id} claim changed`);
      }
      if (b.security4 !== a.security4) {
        authority = elevate(authority, 'person');
        reasons.push(`core ${id} security4 changed (${b.security4} -> ${a.security4})`);
      }
      if (!sameProof(b.proof, a.proof)) {
        const oldPreserved = afterProofPool.some(p => sameProof(p, b.proof));
        replacedProofs.push({ id, before: b.proof, after: a.proof, oldPreserved });
        if (PROOF_KIND_RANK[a.proof.kind] < PROOF_KIND_RANK[b.proof.kind]) {
          authority = elevate(authority, 'tc');
          reasons.push(`core ${id} proof kind lowered (${b.proof.kind} -> ${a.proof.kind})`);
        } else {
          authority = elevate(authority, 'graph');
          reasons.push(`core ${id} proof replaced (${b.proof.kind} -> ${a.proof.kind})`);
        }
      } else if (b.proof.status !== a.proof.status) {
        authority = elevate(authority, 'graph');
      }
    }
  }
  for (const id of aCore.keys()) {
    if (!bCore.has(id)) {
      authority = elevate(authority, 'graph');
      changedRows.push(id);
      coreTokens.push(`+${id}`);
      reasons.push(`core row ${id} added`);
    }
  }
  if (coreTokens.length) diffParts.push(`core ${coreTokens.join(' ')}`);

  // Compare edge rows
  const bEdges = new Map(before.edges.map(r => [r.id, r]));
  const aEdges = new Map(after.edges.map(r => [r.id, r]));
  const edgeTokens: string[] = [];
  for (const [id, b] of bEdges) {
    const a = aEdges.get(id);
    if (!a) {
      authority = elevate(authority, 'tc');
      reasons.push(`edge row ${id} removed`);
      changedRows.push(id);
      edgeTokens.push(`-${id}`);
      continue;
    }
    if (!isDeepStrictEqual(b, a)) {
      changedRows.push(id);
      edgeTokens.push(`~${id}`);
      if (b.expect === 'fixed' && a.expect === 'pinned') {
        authority = elevate(authority, 'tc');
        reasons.push(`edge ${id} expect weakened (fixed -> pinned)`);
      } else if (b.expect !== a.expect || b.case !== a.case) {
        authority = elevate(authority, 'graph');
        reasons.push(`edge ${id} updated`);
      }
      if (!sameProof(b.proof, a.proof)) {
        const oldPreserved = afterProofPool.some(p => sameProof(p, b.proof));
        replacedProofs.push({ id, before: b.proof, after: a.proof, oldPreserved });
        if (PROOF_KIND_RANK[a.proof.kind] < PROOF_KIND_RANK[b.proof.kind]) {
          authority = elevate(authority, 'tc');
          reasons.push(`edge ${id} proof kind lowered (${b.proof.kind} -> ${a.proof.kind})`);
        } else {
          authority = elevate(authority, 'graph');
          reasons.push(`edge ${id} proof replaced (${b.proof.kind} -> ${a.proof.kind})`);
        }
      }
    }
  }
  for (const id of aEdges.keys()) {
    if (!bEdges.has(id)) {
      authority = elevate(authority, 'graph');
      changedRows.push(id);
      edgeTokens.push(`+${id}`);
      reasons.push(`edge row ${id} added`);
    }
  }
  if (edgeTokens.length) diffParts.push(`edges ${edgeTokens.join(' ')}`);

  // Compare universe rows
  const bUni = new Map((before.universe ?? []).map(r => [r.id, r]));
  const aUni = new Map((after.universe ?? []).map(r => [r.id, r]));
  const uniTokens: string[] = [];
  for (const [id, b] of bUni) {
    const a = aUni.get(id);
    if (!a) {
      authority = elevate(authority, 'tc');
      reasons.push(`universe row ${id} removed`);
      changedRows.push(id);
      uniTokens.push(`-${id}`);
      continue;
    }
    if (!isDeepStrictEqual(b, a)) {
      changedRows.push(id);
      uniTokens.push(`~${id}`);
      if (!sameProof(b.proof, a.proof)) {
        const oldPreserved = afterProofPool.some(p => sameProof(p, b.proof));
        replacedProofs.push({ id, before: b.proof, after: a.proof, oldPreserved });
        if (PROOF_KIND_RANK[a.proof.kind] < PROOF_KIND_RANK[b.proof.kind]) {
          authority = elevate(authority, 'tc');
          reasons.push(`universe ${id} proof kind lowered (${b.proof.kind} -> ${a.proof.kind})`);
        } else {
          authority = elevate(authority, 'graph');
          reasons.push(`universe ${id} proof replaced`);
        }
      } else {
        authority = elevate(authority, 'graph');
        reasons.push(`universe ${id} updated`);
      }
    }
  }
  for (const id of aUni.keys()) {
    if (!bUni.has(id)) {
      authority = elevate(authority, 'graph');
      changedRows.push(id);
      uniTokens.push(`+${id}`);
      reasons.push(`universe row ${id} added`);
    }
  }
  if (uniTokens.length) diffParts.push(`universe ${uniTokens.join(' ')}`);

  return {
    authority,
    diff: diffParts.join(' · ') || 'no-change',
    reasons,
    changedRows,
    replacedProofs,
  };
}

/** Parse `learned.json` (`{ facts: [{ plan, actual, evidence }] }`), dropping any line without concrete evidence. */
export function parseLearnedFacts(raw: unknown): LearnedFact[] {
  let doc = raw;
  if (typeof doc === 'string') {
    try { doc = JSON.parse(doc); }
    catch { return []; }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return [];
  const facts = (doc as { facts?: unknown }).facts;
  if (!Array.isArray(facts)) return [];
  const out: LearnedFact[] = [];
  for (const row of facts) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const { plan, actual, evidence } = row as Record<string, unknown>;
    if (typeof plan !== 'string' || !plan.trim()) continue;
    if (typeof actual !== 'string' || !actual.trim()) continue;
    if (typeof evidence !== 'string' || !evidence.trim()) continue;
    out.push({ plan: plan.trim(), actual: actual.trim(), evidence: evidence.trim() });
  }
  return out;
}

export interface ReplanBudgetInput {
  readonly replanCount: number;
  readonly sameReasonCount: number;
  readonly limits?: ReplanPolicyLimits;
}

export type ReplanBudgetDecision =
  | { readonly action: 'allow' }
  | { readonly action: 'split'; readonly why: string }
  | { readonly action: 'person'; readonly why: string };

/** Enforce policy bounds: same-reason saturation routes to split; max replans routes to TC (person). */
export function checkReplanBudget(input: ReplanBudgetInput): ReplanBudgetDecision {
  const limits = input.limits ?? DEFAULT_REPLAN_LIMITS;
  if (input.sameReasonCount >= limits.sameReasonSplit) {
    return {
      action: 'split',
      why: `same refusal reason occurred ${input.sameReasonCount} times (limit ${limits.sameReasonSplit}): split goal via goal-decompose`,
    };
  }
  if (input.replanCount >= limits.maxReplans) {
    return {
      action: 'person',
      why: `goal contract already replanned ${input.replanCount} times (limit ${limits.maxReplans}): escalate to TC`,
    };
  }
  return { action: 'allow' };
}
