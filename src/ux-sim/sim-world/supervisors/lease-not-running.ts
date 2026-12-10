// LEASE-NOT-RUNNING-1 — a claim is a lease with an expiry.
// A claim without leaseMs must not stay active forever (orphan row / hidden session).
// Out-of-condition input (a claim that already names leaseMs) keeps the current main result.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElanLedger, type ElanClaim, type ElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const LEASE_NOT_RUNNING_CELL = 'LEASE-NOT-RUNNING-1';

export interface LeaseClaimInput {
  template: string;
  area: string;
  goal: string;
  owner: string;
  parent: string | null;
  holder: string;
  maxActive?: number | null;
  staleMs?: number | null;
  reuse: string | null;
  lane?: string | null;
  holderPid?: number;
  leaseMs?: number | null;
}

export interface LeaseClaimResult {
  readonly cell: typeof LEASE_NOT_RUNNING_CELL;
  readonly claim: ElanClaim;
  readonly red: boolean;
  readonly why: string;
}

function baseLedger(now: () => Date = () => new Date('2026-12-09T00:00:00.000Z')): ElanLedger {
  const root = mkdtempSync(join(tmpdir(), 'lease-not-running-'));
  return createElanLedger(root, now, { host: 'lease-not-running' });
}

/** Real exported handler. A missing lease is refused — it must not leave a non-expiring active row. */
export function claimWithLease(input: LeaseClaimInput, ledger: ElanLedger = baseLedger()): LeaseClaimResult {
  if (input.leaseMs == null || input.leaseMs <= 0) {
    return {
      cell: LEASE_NOT_RUNNING_CELL,
      claim: {
        ok: false,
        refused: 'locked',
        detail: 'claim without leaseMs would stay active with no expiry',
      },
      red: true,
      why: 'leaseMs missing — running forever is refused',
    };
  }
	  const claim = ledger.claim({
	    template: input.template,
	    area: input.area,
	    goal: input.goal,
	    owner: input.owner,
	    parent: input.parent,
	    holder: input.holder,
	    maxActive: input.maxActive ?? 1,
	    staleMs: input.staleMs ?? input.leaseMs,
	    reuse: input.reuse,
	    lane: input.lane,
	    holderPid: input.holderPid,
	    leaseMs: input.leaseMs,
	  });
  return {
    cell: LEASE_NOT_RUNNING_CELL,
    claim,
    red: false,
    why: claim.ok ? `lease ${input.leaseMs}ms` : claim.detail,
  };
}

/** Baseline on current main: createElanLedger.claim without leaseMs leaves a non-expiring active row. */
export function baselineClaimWithoutLease(input: Omit<LeaseClaimInput, 'leaseMs'>, ledger: ElanLedger = baseLedger()): LeaseClaimResult {
	  const claim = ledger.claim({
	    template: input.template,
	    area: input.area,
	    goal: input.goal,
	    owner: input.owner,
	    parent: input.parent,
	    holder: input.holder,
	    maxActive: input.maxActive ?? 1,
	    staleMs: input.staleMs ?? 0,
	    reuse: input.reuse,
	    lane: input.lane,
	    holderPid: input.holderPid,
	  });
  const nonExpiring = claim.ok && claim.row.state === 'active' && (claim.row.leaseMs == null);
  return {
    cell: LEASE_NOT_RUNNING_CELL,
    claim,
    red: nonExpiring,
    why: nonExpiring
      ? 'createElanLedger.claim without leaseMs left an active row with no expiry'
      : 'baseline did not leave a non-expiring active row',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LEASE-NOT-RUNNING',
    title: 'Real handler refuses non-expiring claim, observes lease expiry reclaim, and keeps named leaseMs behavior',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const baseMs = Date.parse('2026-12-09T00:00:00.000Z') + ctx.seed * 1_000;
      let nowMs = baseMs;
      const now = () => new Date(nowMs);

      const baseRoot = join(ctx.universeRoot, `s${ctx.seed}-baseline`);
      mkdirSync(baseRoot, { recursive: true });
      const baseInput: LeaseClaimInput = {
        template: 'lease-not-running',
        area: `area-${ctx.seed}`,
        goal: 'exercise lease',
        owner: 'HAND-100',
        parent: null,
        holder: `cli-${process.pid}-base`,
        reuse: null,
      };
      const baseRes = baselineClaimWithoutLease(baseInput, createElanLedger(baseRoot, now, { host: 'host-a' }));
      if (!baseRes.red || !baseRes.claim.ok) {
        return { ok: false, reason: 'LEASE-NOT-RUNNING', diff: `expected baseline red row, got ${JSON.stringify(baseRes)}` };
      }

      const simRoot = join(ctx.universeRoot, `s${ctx.seed}-lease`);
      mkdirSync(simRoot, { recursive: true });
      const refused = claimWithLease(baseInput, createElanLedger(simRoot, now, { host: 'host-a' }));
      if (!refused.red || refused.claim.ok) {
        return { ok: false, reason: 'LEASE-NOT-RUNNING', diff: `expected refusal without leaseMs, got ${JSON.stringify(refused)}` };
      }

      const hostALedger = createElanLedger(simRoot, now, { host: 'host-a', alive: () => true });
      const first = claimWithLease({ ...baseInput, leaseMs: 120_000, holder: 'cli-1-first', holderPid: 111 }, hostALedger);
      if (first.red || !first.claim.ok || first.claim.row.leaseMs !== 120_000) {
        return { ok: false, reason: 'LEASE-NOT-RUNNING', diff: `expected active finite-lease claim, got ${JSON.stringify(first)}` };
      }

      // Same time window from another host: live lease holds the lock.
      const hostBLedger = createElanLedger(simRoot, now, { host: 'host-b', alive: () => true });
      const contested = claimWithLease({ ...baseInput, leaseMs: 120_000, holder: 'cli-2-second', holderPid: 222 }, hostBLedger);
      if (contested.claim.ok || contested.claim.refused !== 'locked') {
        return { ok: false, reason: 'LEASE-NOT-RUNNING', diff: `expected active lease lock refusal, got ${JSON.stringify(contested)}` };
      }

      // Past leaseMs on another host: expired lease is reclaimed as orphan without leaving a running-forever row.
      nowMs += 125_000;
      const reclaimed = claimWithLease({ ...baseInput, leaseMs: 120_000, holder: 'cli-2-second', holderPid: 222 }, hostBLedger);
      if (!reclaimed.claim.ok || reclaimed.claim.orphansRetired.length !== 1) {
        return { ok: false, reason: 'LEASE-NOT-RUNNING', diff: `expected orphan retire after lease expiry, got ${JSON.stringify(reclaimed)}` };
      }

      ctx.recorder.event('lease-not-running', {
        seed: ctx.seed,
        baselineRed: baseRes.red,
        missingLeaseRefused: !refused.claim.ok,
        activeLockRefused: !contested.claim.ok,
        orphansRetired: reclaimed.claim.orphansRetired.length,
      });
      return { ok: true };
    },
  },
];
