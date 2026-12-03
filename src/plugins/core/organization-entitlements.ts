export type EntitlementPlanTemplate = {
  id: string;
  revision: number;
  features: Readonly<Record<string, boolean>>;
  seatLimit: number | null;
  usageLimits: Readonly<Record<string, number | null>>;
};

export type OrganizationEntitlementOverride = {
  features?: Readonly<Record<string, boolean>>;
  seatLimit?: number | null;
  usageLimits?: Readonly<Record<string, number | null>>;
};

export type ResolvedOrganizationEntitlements = {
  organizationId: string;
  planId: string;
  planRevision: number;
  features: Readonly<Record<string, boolean>>;
  seatLimit: number | null;
  usageLimits: Readonly<Record<string, number | null>>;
};

export type EntitlementAuditEvent = {
  organizationId: string;
  actorId: string;
  action: "override.updated" | "usage.accepted" | "usage.denied";
  subject: string;
  at: string;
  before?: unknown;
  after?: unknown;
};

export type UsageState = {
  organizationId: string;
  period: string;
  totals: Readonly<Record<string, number>>;
};

export type UsageRecordResult = {
  accepted: boolean;
  state: UsageState;
  audit: EntitlementAuditEvent;
};

function assertIdentifier(value: string, label: string): void {
  if (!value.trim()) throw new Error(`${label} must not be empty`);
}

function assertNonNegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite non-negative number`);
  }
}

function assertSeatLimit(value: number | null, label: string): void {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error(`${label} must be a non-negative safe integer or null`);
  }
}

function validateUsageLimits(limits: Readonly<Record<string, number | null>>, label: string): void {
  for (const [metric, limit] of Object.entries(limits)) {
    assertIdentifier(metric, `${label} metric`);
    if (limit !== null) assertNonNegativeFinite(limit, `${label}.${metric}`);
  }
}

/** Resolve a plan template and organization override without mutating either input. */
export function resolveOrganizationEntitlements(input: {
  organizationId: string;
  plan: EntitlementPlanTemplate;
  override?: OrganizationEntitlementOverride;
}): ResolvedOrganizationEntitlements {
  const { organizationId, plan, override } = input;
  assertIdentifier(organizationId, "organizationId");
  assertIdentifier(plan.id, "plan.id");
  if (!Number.isSafeInteger(plan.revision) || plan.revision < 1) {
    throw new Error("plan.revision must be a positive safe integer");
  }
  assertSeatLimit(plan.seatLimit, "plan.seatLimit");
  validateUsageLimits(plan.usageLimits, "plan.usageLimits");

  const features: Record<string, boolean> = { ...plan.features };
  for (const [feature, enabled] of Object.entries(override?.features ?? {})) {
    assertIdentifier(feature, "override feature");
    if (typeof enabled !== "boolean") throw new Error(`override feature ${feature} must be boolean`);
    features[feature] = enabled;
  }

  const seatLimit = override?.seatLimit === undefined ? plan.seatLimit : override.seatLimit;
  assertSeatLimit(seatLimit, "override.seatLimit");
  const usageLimits: Record<string, number | null> = { ...plan.usageLimits };
  for (const [metric, limit] of Object.entries(override?.usageLimits ?? {})) {
    assertIdentifier(metric, "override usage metric");
    if (limit !== null) assertNonNegativeFinite(limit, `override.usageLimits.${metric}`);
    usageLimits[metric] = limit;
  }

  return {
    organizationId,
    planId: plan.id,
    planRevision: plan.revision,
    features,
    seatLimit,
    usageLimits,
  };
}

/** Enforce a seat cap; null represents an explicitly unlimited plan. */
export function canAddOrganizationSeat(seatLimit: number | null, currentSeats: number): boolean {
  assertSeatLimit(seatLimit, "seatLimit");
  if (!Number.isSafeInteger(currentSeats) || currentSeats < 0) {
    throw new Error("currentSeats must be a non-negative safe integer");
  }
  return seatLimit === null || currentSeats < seatLimit;
}

/** Record metered usage immutably and emit an auditable accepted/denied event. */
export function recordOrganizationUsage(input: {
  entitlements: ResolvedOrganizationEntitlements;
  state: UsageState;
  metric: string;
  amount: number;
  actorId: string;
  at: string;
}): UsageRecordResult {
  const { entitlements, state, metric, amount, actorId, at } = input;
  assertIdentifier(entitlements.organizationId, "entitlements.organizationId");
  assertIdentifier(state.organizationId, "state.organizationId");
  assertIdentifier(state.period, "state.period");
  assertIdentifier(metric, "metric");
  assertIdentifier(actorId, "actorId");
  if (!Number.isFinite(Date.parse(at))) throw new Error("at must be a valid timestamp");
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("amount must be a finite positive number");
  }
  if (state.organizationId !== entitlements.organizationId) {
    throw new Error("usage state organization does not match entitlements");
  }

  const current = state.totals[metric] ?? 0;
  assertNonNegativeFinite(current, `state.totals.${metric}`);
  const next = current + amount;
  if (!Number.isFinite(next)) throw new Error("resulting usage total must be finite");
  const limit = entitlements.usageLimits[metric];
  const accepted = limit === undefined || limit === null || next <= limit;
  const nextState: UsageState = accepted
    ? { ...state, totals: { ...state.totals, [metric]: next } }
    : state;
  const audit: EntitlementAuditEvent = {
    organizationId: entitlements.organizationId,
    actorId,
    action: accepted ? "usage.accepted" : "usage.denied",
    subject: metric,
    at,
    before: current,
    after: accepted ? next : current,
  };
  return { accepted, state: nextState, audit };
}

/** Build an audit event for an explicit organization override change. */
export function auditOrganizationOverride(input: {
  organizationId: string;
  actorId: string;
  at: string;
  before: OrganizationEntitlementOverride;
  after: OrganizationEntitlementOverride;
}): EntitlementAuditEvent {
  assertIdentifier(input.organizationId, "organizationId");
  assertIdentifier(input.actorId, "actorId");
  if (!Number.isFinite(Date.parse(input.at))) throw new Error("at must be a valid timestamp");
  return {
    organizationId: input.organizationId,
    actorId: input.actorId,
    action: "override.updated",
    subject: "organization-entitlement-override",
    at: input.at,
    before: structuredClone(input.before),
    after: structuredClone(input.after),
  };
}
