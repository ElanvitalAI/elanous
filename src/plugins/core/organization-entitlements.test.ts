import { describe, expect, test } from "bun:test";
import {
  auditOrganizationOverride,
  canAddOrganizationSeat,
  recordOrganizationUsage,
  resolveOrganizationEntitlements,
  type EntitlementPlanTemplate,
} from "./organization-entitlements";

const plan: EntitlementPlanTemplate = {
  id: "business",
  revision: 2,
  features: { analytics: true, sso: false },
  seatLimit: 10,
  usageLimits: { reports: 100 },
};

const entitlements = resolveOrganizationEntitlements({
  organizationId: "org-1",
  plan,
});

const initialState = {
  organizationId: "org-1",
  period: "2026-12",
  totals: { reports: 90 },
};

describe("organization entitlements", () => {
  test("merges organization overrides without mutating the plan", () => {
    const resolved = resolveOrganizationEntitlements({
      organizationId: "org-1",
      plan,
      override: {
        features: { sso: true },
        seatLimit: 25,
        usageLimits: { reports: 250, exports: null },
      },
    });

    expect(resolved).toEqual({
      organizationId: "org-1",
      planId: "business",
      planRevision: 2,
      features: { analytics: true, sso: true },
      seatLimit: 25,
      usageLimits: { reports: 250, exports: null },
    });
    expect(plan.features).toEqual({ analytics: true, sso: false });
    expect(plan.usageLimits).toEqual({ reports: 100 });
  });

  test("supports explicit unlimited seat and usage overrides", () => {
    const resolved = resolveOrganizationEntitlements({
      organizationId: "org-1",
      plan,
      override: { seatLimit: null, usageLimits: { reports: null } },
    });
    expect(canAddOrganizationSeat(resolved.seatLimit, 1_000_000)).toBe(true);
    expect(resolved.usageLimits.reports).toBeNull();
  });

  test("enforces finite seat limits and validates counts", () => {
    expect(canAddOrganizationSeat(2, 1)).toBe(true);
    expect(canAddOrganizationSeat(2, 2)).toBe(false);
    expect(() => canAddOrganizationSeat(-1, 0)).toThrow();
    expect(() => canAddOrganizationSeat(2, 1.5)).toThrow();
  });

  test("records accepted usage immutably with an audit event", () => {
    const result = recordOrganizationUsage({
      entitlements,
      state: initialState,
      metric: "reports",
      amount: 5,
      actorId: "user-1",
      at: "2026-12-03T12:00:00.000Z",
    });
    expect(result.accepted).toBe(true);
    expect(result.state.totals.reports).toBe(95);
    expect(initialState.totals.reports).toBe(90);
    expect(result.audit).toMatchObject({
      organizationId: "org-1",
      actorId: "user-1",
      action: "usage.accepted",
      subject: "reports",
      before: 90,
      after: 95,
    });
  });

  test("denies over-limit usage without changing totals and audits the denial", () => {
    const result = recordOrganizationUsage({
      entitlements,
      state: initialState,
      metric: "reports",
      amount: 11,
      actorId: "user-1",
      at: "2026-12-03T12:00:00.000Z",
    });
    expect(result.accepted).toBe(false);
    expect(result.state).toBe(initialState);
    expect(result.audit).toMatchObject({
      action: "usage.denied",
      before: 90,
      after: 90,
    });
  });

  test("allows an unmetered metric and rejects state from another organization", () => {
    const result = recordOrganizationUsage({
      entitlements,
      state: initialState,
      metric: "unmetered-operation",
      amount: 0.5,
      actorId: "system",
      at: "2026-12-03T12:00:00.000Z",
    });
    expect(result.accepted).toBe(true);
    expect(result.state.totals["unmetered-operation"]).toBe(0.5);
    expect(() => recordOrganizationUsage({
      entitlements,
      state: { ...initialState, organizationId: "org-2" },
      metric: "reports",
      amount: 1,
      actorId: "user-1",
      at: "2026-12-03T12:00:00.000Z",
    })).toThrow("usage state organization does not match entitlements");
  });

  test("rejects invalid limits and usage values", () => {
    expect(() => resolveOrganizationEntitlements({
      organizationId: "org-1",
      plan: { ...plan, seatLimit: 1.5 },
    })).toThrow();
    expect(() => recordOrganizationUsage({
      entitlements,
      state: initialState,
      metric: "reports",
      amount: 0,
      actorId: "user-1",
      at: "2026-12-03T12:00:00.000Z",
    })).toThrow("amount must be a finite positive number");
  });

  test("rejects usage totals that overflow to infinity even when unmetered", () => {
    const unmetered = resolveOrganizationEntitlements({
      organizationId: "org-1",
      plan,
      override: { usageLimits: { unlimited: null } },
    });
    expect(() => recordOrganizationUsage({
      entitlements: unmetered,
      state: { ...initialState, totals: { unlimited: Number.MAX_VALUE } },
      metric: "unlimited",
      amount: Number.MAX_VALUE,
      actorId: "user-1",
      at: "2026-12-03T12:00:00.000Z",
    })).toThrow("resulting usage total must be finite");
  });

  test("audits organization override changes without retaining caller-owned objects", () => {
    const before = { seatLimit: 10 };
    const after = { seatLimit: 20 };
    const event = auditOrganizationOverride({
      organizationId: "org-1",
      actorId: "admin-1",
      at: "2026-12-03T12:00:00.000Z",
      before,
      after,
    });
    after.seatLimit = 30;
    expect(event).toMatchObject({
      action: "override.updated",
      subject: "organization-entitlement-override",
      before: { seatLimit: 10 },
      after: { seatLimit: 20 },
    });
  });
});
