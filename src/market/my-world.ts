// MARKET-CORE-MY-WORLD (0.4.9 P1):
// "My World" personal dashboard model (machines · agents · keys · costs)
// plus proof-gated savings metrics (cost & time saved — public numbers stay hidden until proven).

export interface MyWorldMachineSummary {
  readonly id: string;
  readonly platform: 'macos' | 'linux' | 'wsl';
  readonly status: 'ready' | 'offline';
}

export interface MyWorldAgentSummary {
  readonly id: string;
  readonly name: string;
  readonly kpiStatus: 'healthy' | 'attention';
  readonly securityBadge: 'strict-4/4';
}

/** Key metadata only — raw secret values are refused fail-closed. */
export interface MyWorldKeySlot {
  readonly id: string;
  readonly provider: string;
  readonly billingMode: 'subscription' | 'api-credit';
  readonly configured: boolean;
}

export interface MyWorldCostSummary {
  readonly periodDays: number;
  readonly paidCreditUsd: number;
  readonly subscriptionUtilizationPct: number;
}

export interface SavingsProofReceipt {
  readonly command: string;
  readonly measuredWindowDays: number;
  readonly sha256: string;
  readonly verified: boolean;
}

export interface SavingsInput {
  readonly estimatedCostSavedUsd: number;
  readonly estimatedHoursSaved: number;
  readonly proof?: SavingsProofReceipt | null;
  /**
   * Digest the ledger computed over the finalized snapshot and the proof body.
   * A presented receipt unlocks numbers only when its sha256 equals this digest.
   * Omitted by direct unit callers that already checked the receipt shape.
   */
  readonly expectedProofSha256?: string | null;
}

export interface PublicSavingsMetrics {
  readonly proofStatus: 'verified' | 'unverified';
  readonly publishable: boolean;
  readonly costSavedUsd: number | null;
  readonly hoursSaved: number | null;
  readonly displayLine: string;
  readonly proofReceipt: SavingsProofReceipt | null;
}

export interface MyWorldScreenModel {
  readonly screenId: 'my-world';
  readonly title: string;
  readonly machines: readonly MyWorldMachineSummary[];
  readonly agents: readonly MyWorldAgentSummary[];
  readonly keys: readonly MyWorldKeySlot[];
  readonly costs: MyWorldCostSummary;
  readonly savings: PublicSavingsMetrics;
}

const RAW_SECRET_SHAPE_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|xai-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/u;

/** Evaluate savings proof gate: numbers stay hidden (`null` / `pending-proof`) until a verified proof receipt is present. */
export function gateSavingsMetrics(input: SavingsInput): PublicSavingsMetrics {
  const proof = input.proof ?? null;
  const digestOk = input.expectedProofSha256 == null
    ? true
    : Boolean(proof) && input.expectedProofSha256.toLowerCase() === proof?.sha256.toLowerCase();
  const isProven = Boolean(
    proof &&
    proof.verified === true &&
    proof.command.trim().length > 0 &&
    proof.measuredWindowDays > 0 &&
    /^[a-f0-9]{64}$/i.test(proof.sha256) &&
    digestOk,
  );

  if (!isProven || !proof) {
    return {
      proofStatus: 'unverified',
      publishable: false,
      costSavedUsd: null,
      hoursSaved: null,
      displayLine: 'Savings: pending verified measurement proof (numbers hidden before proof)',
      proofReceipt: null,
    };
  }

  const cost = Number(input.estimatedCostSavedUsd.toFixed(2));
  const hours = Number(input.estimatedHoursSaved.toFixed(1));
  return {
    proofStatus: 'verified',
    publishable: true,
    costSavedUsd: cost,
    hoursSaved: hours,
    displayLine: `Verified savings (${proof.measuredWindowDays}d): $${cost.toFixed(2)} saved · ${hours.toFixed(1)}h saved (proof ${proof.sha256.slice(0, 12)})`,
    proofReceipt: proof,
  };
}

/** Build the consumer "My World" screen model, rejecting any raw secret shapes in key slots fail-closed. */
export function buildMyWorldScreen(input: {
  readonly machines: readonly MyWorldMachineSummary[];
  readonly agents: readonly MyWorldAgentSummary[];
  readonly keys: readonly MyWorldKeySlot[];
  readonly costs: MyWorldCostSummary;
  readonly savings: SavingsInput;
  /** When set, a proof whose digest does not match is treated as tampered and stays hidden. */
  readonly expectedProofSha256?: string | null;
}): MyWorldScreenModel {
  for (const slot of input.keys) {
    const fields = [slot.id, slot.provider, slot.billingMode];
    if (fields.some((field) => RAW_SECRET_SHAPE_RE.test(field))) {
      throw new Error('my-world refused: key slot appears to contain raw secret material');
    }
  }

  return {
    screenId: 'my-world',
    title: 'My World',
    machines: [...input.machines],
    agents: [...input.agents],
    keys: [...input.keys],
    costs: { ...input.costs },
    savings: gateSavingsMetrics({ ...input.savings, expectedProofSha256: input.expectedProofSha256 ?? input.savings.expectedProofSha256 }),
  };
}

/** Render a concise plain-English text view of the "My World" screen. */
export function renderMyWorldScreen(model: MyWorldScreenModel): string {
  const readyMachines = model.machines.filter((m) => m.status === 'ready').length;
  const healthyAgents = model.agents.filter((a) => a.kpiStatus === 'healthy').length;
  const configuredKeys = model.keys.filter((k) => k.configured).length;
  const machineLines = model.machines.map((m) => `Machine ${m.id} (${m.platform}): ${m.status}`);
  const agentLines = model.agents.map((a) => `Agent ${a.id} "${a.name}": ${a.kpiStatus} ${a.securityBadge}`);
  const keyLines = model.keys.map((k) => `Key ${k.id} provider=${k.provider} billing=${k.billingMode} configured=${k.configured ? 'yes' : 'no'}`);
  return [
    `# ${model.title}`,
    `Machines: ${readyMachines}/${model.machines.length} ready`,
    ...machineLines,
    `Agents: ${healthyAgents}/${model.agents.length} healthy`,
    ...agentLines,
    `Keys: ${configuredKeys}/${model.keys.length} configured (metadata only)`,
    ...keyLines,
    `Costs (${model.costs.periodDays}d): $${model.costs.paidCreditUsd.toFixed(2)} paid credits · ${model.costs.subscriptionUtilizationPct}% subscription utilization`,
    model.savings.displayLine,
  ].join('\n');
}
