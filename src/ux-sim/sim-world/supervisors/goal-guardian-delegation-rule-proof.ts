// GUARDIAN-DELEGATION-RULE — Real-path SimWorld proof covering:
// - C1: routes domain-matched findings to declared subs with (owner, due, verify) and keeps
//       cross-domain, first-seen, sub-conflict, budget/irreversible, and outcome-verification on GUARDIAN.
// - C2: overdue or 2x-failed sub prescription is taken over in the same tick via runResidentPulse with a missing-organ row;
//       delegation ratio rises when guardian body queue exceeds policy budget.
// - E1: a finding spanning two sub domains stays with the guardian body, never split silently.
// - U1: injects missing-ledger-spot, retired-els-host, repeated-infra-failure, and orphan-worktree -> lands on quartermaster, host-baseline, patrol, macrophage.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  guardianDelegationQueuePath,
  loadGuardianDelegationPolicy,
  planGuardianDelegations,
  readGuardianDelegationState,
  type DelegationFinding,
} from '../../../kit/guardian-delegation/index.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { readMissingOrgans } from '../../../kit/elan-resident/contract.js';
import { GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const baseTime = Date.parse('2026-12-09T06:00:00Z');
const minuteMs = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-GUARDIAN-DELEGATION-RULE-PROOF',
    title: 'Guardian delegates domain findings to matching subs, keeps cross-domain/reserved work, takes over overdue/2x-failed subs, and scales delegation past queue budget',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const policy = loadGuardianDelegationPolicy();
      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const mem = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR });

      // U1 + C1 + E1: 4 synthetic universe findings + 5 guardian-body retention classes (including cross-domain E1).
      const findings: DelegationFinding[] = [
        { id: 'u1-spot', summary: 'spot host missing from world ledger', domains: ['missing-ledger-spot'] },
        { id: 'u1-els', summary: 'retired host left in els/hosts.json', domains: ['retired-els-host'] },
        { id: 'u1-infra', summary: 'repeated infra failure on test lane', domains: ['repeated-infra-failure'] },
        { id: 'u1-wt', summary: 'orphan worktree past hygiene TTL', domains: ['orphan-worktree'] },
        { id: 'e1-cross', summary: 'overloaded host also exhausted LLM quota', domains: ['host-overload', 'fuel-90'] },
        { id: 'c1-first', summary: 'first-seen unknown scheduler anomaly', domains: ['liveness'], firstSeen: true },
        { id: 'c1-conflict', summary: 'lease and macrophage disagree on host drain', domains: ['host-overload'], conflict: true },
        { id: 'c1-budget', summary: 'paid VM teardown above monthly threshold', domains: ['burst-lease'], budgetOrIrreversible: true },
        { id: 'c1-verify', summary: 'verify outcome of prior purge', domains: ['worktree-hygiene'], outcomeVerify: true },
        { id: 'c2-assist', summary: 'routine host pressure check', domains: ['host-overload'], preferBodyWhenUnderBudget: true },
      ];

      const queuePath = guardianDelegationQueuePath(stateRoot);
      mkdirSync(join(stateRoot, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(queuePath, JSON.stringify({ findings, bodyQueueCount: policy.bodyQueueBudget }), 'utf8');

      const pulseDeps = (now: Date): PulseDeps => ({
        stateRoot,
        now,
        memory: mem,
        probes: () => [{ host: 'sim-h1', reachable: true, load1: 0.4, ncpu: 4, jobs: 0, hq: false, reserved: false, memAvailGb: 16 }],
        fuelSnapshot: () => null,
        refreshFuel: () => {},
        credentials: () => [],
        scanSecrets: () => [],
        supervisors: () => [],
        post: () => null,
        heavy: () => {
          throw new Error('heavy not needed in delegation scenario');
        },
        beat: () => {},
      });

      // Tick 1 (via real runResidentPulse): delegates the 4 U1 events to their declared subs & keeps E1/C1 on body.
      await runResidentPulse(pulseDeps(new Date(baseTime)));
      const afterTick1 = readGuardianDelegationState(stateRoot);
      if (!afterTick1) return { ok: false, reason: 'missing-delegation-state-after-tick1', diff: 'null' };

      const ownerOf = new Map(afterTick1.activePrescriptions.map((p) => [p.findingId, p]));
      const u1Owners = {
        spot: ownerOf.get('u1-spot')?.owner,
        els: ownerOf.get('u1-els')?.owner,
        infra: ownerOf.get('u1-infra')?.owner,
        wt: ownerOf.get('u1-wt')?.owner,
      };
      if (
        u1Owners.spot !== 'quartermaster'
        || u1Owners.els !== 'host-baseline'
        || u1Owners.infra !== 'patrol'
        || u1Owners.wt !== 'macrophage'
      ) {
        return { ok: false, reason: 'u1-wrong-sub-routing', diff: JSON.stringify(u1Owners) };
      }

      // Check C1 due + verify + E1 cross-domain non-splitting via plan.
      const underBudgetPlan = planGuardianDelegations({
        now: new Date(baseTime),
        findings,
        bodyQueueCount: policy.bodyQueueBudget,
        policy,
      });
      const overBudgetPlan = planGuardianDelegations({
        now: new Date(baseTime),
        findings,
        bodyQueueCount: policy.bodyQueueBudget + 2,
        policy,
      });
      if (overBudgetPlan.delegationRatio <= underBudgetPlan.delegationRatio) {
        return {
          ok: false,
          reason: 'delegation-ratio-did-not-rise-over-budget',
          diff: JSON.stringify({ under: underBudgetPlan.delegationRatio, over: overBudgetPlan.delegationRatio }),
        };
      }
      const crossKept = underBudgetPlan.keptByBody.find((k) => k.findingId === 'e1-cross');
      if (!crossKept || crossKept.reason !== 'cross-domain' || ownerOf.has('e1-cross')) {
        return { ok: false, reason: 'e1-cross-domain-not-kept-by-body', diff: JSON.stringify({ crossKept }) };
      }
      const keptReasons = new Set(underBudgetPlan.keptByBody.map((k) => k.reason));
      for (const req of ['cross-domain', 'first-seen', 'sub-conflict', 'budget-or-irreversible', 'outcome-verification'] as const) {
        if (!keptReasons.has(req)) {
          return { ok: false, reason: `missing-keep-reason-${req}`, diff: JSON.stringify([...keptReasons]) };
        }
      }

      // C2: inject 2 failures on patrol (u1-infra) and advance past quartermaster due (u1-spot) -> same-tick takeover + missing-organ.
      const patrolRxId = ownerOf.get('u1-infra')!.id;
      const failTwiceOutcomes = [
        { prescriptionId: patrolRxId, ok: false, why: 'sub error 1' },
      ];
      writeFileSync(
        queuePath,
        JSON.stringify({ findings, bodyQueueCount: policy.bodyQueueBudget, outcomes: failTwiceOutcomes }),
        'utf8',
      );
      await runResidentPulse(pulseDeps(new Date(baseTime + minuteMs)));

      const quartermasterDueMin = policy.subs.find((s) => s.id === 'quartermaster')!.dueMin;
      writeFileSync(
        queuePath,
        JSON.stringify({ findings, bodyQueueCount: policy.bodyQueueBudget, outcomes: failTwiceOutcomes }),
        'utf8',
      );
      await runResidentPulse(pulseDeps(new Date(baseTime + (quartermasterDueMin + 5) * minuteMs)));

      const afterTick3 = readGuardianDelegationState(stateRoot);
      const missingRows = readMissingOrgans(stateRoot);
      const takenOverSubs = new Set((afterTick3?.takeovers ?? []).map((t) => `${t.sub}:${t.reason}`));
      if (!takenOverSubs.has('patrol:failed-twice') || !takenOverSubs.has('quartermaster:due-missed')) {
        return { ok: false, reason: 'c2-missing-takeovers', diff: JSON.stringify(afterTick3?.takeovers ?? []) };
      }
      if (!missingRows.some((m) => m.organ === 'sub:patrol') || !missingRows.some((m) => m.organ === 'sub:quartermaster')) {
        return { ok: false, reason: 'c2-missing-organ-rows-not-recorded', diff: JSON.stringify(missingRows) };
      }

      ctx.recorder.event('guardian.delegation', {
        u1Owners,
        underBudgetRatio: underBudgetPlan.delegationRatio,
        overBudgetRatio: overBudgetPlan.delegationRatio,
        takenOver: [...takenOverSubs].sort(),
        missingOrgansCount: missingRows.length,
      });
      return { ok: true };
    },
  },
];
