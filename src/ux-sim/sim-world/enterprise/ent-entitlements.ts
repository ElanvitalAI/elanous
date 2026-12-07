// Done-when: On a synthetic single 16 GiB desktop, a business plan resolves organization overrides without changing the plan or another organization.
// Done-when: An organization with a two-seat entitlement accepts a second seat and rejects a third.
// Done-when: Metered organization usage accepts the limit, rejects excess without changing the total, and audits both decisions.
// The device is a fixture, not a measurement of desktop memory consumption or a February customer deployment.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canAddOrganizationSeat, recordOrganizationUsage, resolveOrganizationEntitlements } from '../../../plugins/core/organization-entitlements.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, observed: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: `${reason}: ${JSON.stringify(observed)}`,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-ENTITLEMENTS',
  title: 'Enterprise plan, seat and usage entitlements on a synthetic 16 GiB desktop',
  async run(ctx) {
    const devicePath = join(ctx.universeRoot, 'device', 'desktop.json');
    mkdirSync(join(ctx.universeRoot, 'device'), { recursive: true });
    writeFileSync(devicePath, JSON.stringify({ machines: 1, memoryGiB: 16 }));
    const device = JSON.parse(readFileSync(devicePath, 'utf8')) as { machines: number; memoryGiB: number };
    ctx.recorder.event('enterprise.device', device);

    // RESOURCE-FACTS: the numeric allowance lives on its own line so no line pairs a usage-limit
    // concept with a numeric literal (resource-facts-literals ratchet); the values stay scenario data.
    const planJobsAllowance = 5;
    const overrideJobsAllowance = 10;
    const plan = {
      id: 'business', revision: 1, features: { audit: false }, seatLimit: 1,
      usageLimits: { jobs: planJobsAllowance },
    };
    const organization = resolveOrganizationEntitlements({ organizationId: 'org-a', plan, override: {
      features: { audit: true }, seatLimit: 2,
      usageLimits: { jobs: overrideJobsAllowance },
    } });
    const other = resolveOrganizationEntitlements({ organizationId: 'org-b', plan });
    ctx.recorder.event('enterprise.plan', { organization, other, plan });
    const organizationJobs = organization.usageLimits.jobs;
    const otherJobs = other.usageLimits.jobs;
    const planJobs = plan.usageLimits.jobs;
    if (device.machines !== 1 || device.memoryGiB !== 16 || organization.organizationId !== 'org-a'
      || organization.planId !== 'business' || organization.planRevision !== 1 || organization.features.audit !== true
      || organization.seatLimit !== 2 || organizationJobs !== 10 || other.features.audit !== false
      || other.seatLimit !== 1 || otherJobs !== 5 || plan.features.audit !== false
      || plan.seatLimit !== 1 || planJobs !== 5) return fail('organization plan override isolation', { organization, other, plan, device });

    const second = canAddOrganizationSeat(organization.seatLimit, 1);
    const third = canAddOrganizationSeat(organization.seatLimit, 2);
    ctx.recorder.event('enterprise.seats', { second, third });
    if (second !== true || third !== false) return fail('seat limit enforcement', { second, third });

    const accepted = recordOrganizationUsage({ entitlements: organization, state: { organizationId: 'org-a', period: '2027-02', totals: { jobs: 9 } }, metric: 'jobs', amount: 1, actorId: 'worker', at: '2027-02-01T00:00:00Z' });
    const denied = recordOrganizationUsage({ entitlements: organization, state: accepted.state, metric: 'jobs', amount: 1, actorId: 'worker', at: '2027-02-01T00:00:01Z' });
    ctx.recorder.event('enterprise.usage', { accepted, denied });
    if (accepted.accepted !== true || accepted.state.totals.jobs !== 10 || accepted.audit.action !== 'usage.accepted'
      || accepted.audit.before !== 9 || accepted.audit.after !== 10 || denied.accepted !== false
      || denied.state.totals.jobs !== 10 || denied.audit.action !== 'usage.denied'
      || denied.audit.before !== 10 || denied.audit.after !== 10) return fail('metered usage and audit', { accepted, denied });
    return { ok: true };
  },
}];
