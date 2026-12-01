// SIM-WORLD supervisors · SUP-BUS-ROLE-SUBSCRIPTION (0.4.2 P1):
// Exercises role-based bus subscriptions (`graphs/policies/seat-roles.yaml`), strict YAML digest capping
// (`graphs/policies/context-bus.yaml`), overdue-commitment supervision by the audit loop (-> 1 owner card),
// and all 5 mandatory failure paths across seeds 1..5 and both engines (legacy + graph).
import { join } from 'node:path';
import { busPost, readBus } from '../../../op-context-bus/bus.js';
import {
  auditOverdueCommitments,
  buildRoleBusDigest,
  listOverdueCommitmentCards,
} from '../../../op-context-bus/role-subscription.js';
import { loadBusDigestPolicy } from '../../../op-context-bus/seat-turn.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runBusRoleSubscription(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `bus-role-${ctx.engine}-s${ctx.seed}`);
  const t0 = Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000;
  const policy = loadBusDigestPolicy();

  // 1. Inject MK doc events + non-doc events; verify MK receives ONLY doc events.
  busPost(root, { type: 'decision', from: 'OP', body: `doc announcement s${ctx.seed}`, refs: ['topic:docs', `cell:DOCS-${ctx.seed}`] }, { space: 'HQ', now: t0 });
  busPost(root, { type: 'handoff', from: 'OP', body: `website copy s${ctx.seed}`, refs: ['path:website/home.md'] }, { space: 'HQ', now: t0 + 1_000 });
  busPost(root, { type: 'decision', from: 'TC', body: `kernel lock s${ctx.seed}`, refs: ['topic:engineering', 'path:src/els/core.ts'] }, { space: 'HQ', now: t0 + 2_000 });
  busPost(root, { type: 'status', from: 'RES', body: `slot scale s${ctx.seed}`, refs: ['topic:infra', 'cell:RES-1'] }, { space: 'HQ', now: t0 + 3_000 });

  const items = readBus(root, 'HQ');
  const mk = buildRoleBusDigest({ seat: 'MK', items, isOwnSpace: false });
  if (!mk.ok || mk.received.length !== 2 || mk.filteredOut.length !== 2 || mk.digestChars > policy.otherMaxChars) {
    return fail('mk-role-filter-mismatch', { ok: mk.ok, received: mk.received.length, filteredOut: mk.filteredOut.length, chars: mk.digestChars });
  }

  // 2. Empty events + oversized digest check (failure path 5).
  const emptyRes = buildRoleBusDigest({ seat: 'MK', items: [], isOwnSpace: false });
  if (!emptyRes.ok || emptyRes.received.length !== 0 || emptyRes.digestChars !== 0) {
    return fail('empty-events-mismatch', emptyRes);
  }
  const bigRoot = join(root, 'oversized');
  for (let i = 0; i < 25; i++) {
    busPost(
      bigRoot,
      { type: 'decision', from: 'OP', body: `doc item ${i} ${'release-copy-block '.repeat(12)}`, refs: ['topic:docs'] },
      { space: 'HQ', now: t0 + i * 1_000 },
    );
  }
  const bigDigest = buildRoleBusDigest({ seat: 'MK', items: readBus(bigRoot, 'HQ'), isOwnSpace: false });
  if (!bigDigest.ok || !bigDigest.truncated || bigDigest.digestChars > policy.otherMaxChars) {
    return fail('digest-cap-exceeded', { chars: bigDigest.digestChars, cap: policy.otherMaxChars, truncated: bigDigest.truncated });
  }

  // 3. Overdue commitment + concurrent detection (failure path 3) + audit loop restart (failure path 4) -> 1 owner card.
  const auditRoot = join(root, 'audit');
  const dueIso = new Date(t0 - 3_600_000).toISOString();
  busPost(
    auditRoot,
    {
      type: 'commitment',
      from: 'MK',
      owner: 'MK',
      due: dueIso,
      doneWhen: `docs published s${ctx.seed}`,
      body: `overdue doc promise s${ctx.seed}`,
      refs: ['topic:docs'],
    },
    { space: 'HQ', now: t0 - 7_200_000 },
  );
  const [c1, c2] = await Promise.all([
    Promise.resolve().then(() => auditOverdueCommitments({ stateRoot: auditRoot, space: 'HQ', nowMs: t0 })),
    Promise.resolve().then(() => auditOverdueCommitments({ stateRoot: auditRoot, space: 'HQ', nowMs: t0 })),
  ]);
  const afterRestart = auditOverdueCommitments({ stateRoot: auditRoot, space: 'HQ', nowMs: t0 + 600_000 });
  const cards = listOverdueCommitmentCards(auditRoot);
  if (
    !c1.ok
    || !c2.ok
    || c1.createdCards.length + c2.createdCards.length !== 1
    || !afterRestart.ok
    || afterRestart.createdCards.length !== 0
    || afterRestart.totalCardsOnDisk !== 1
    || cards.length !== 1
    || cards[0]?.owner !== 'MK'
  ) {
    return fail('overdue-audit-card-mismatch', { c1, c2, afterRestart, cards });
  }

  // 4. Failure path 1: unreadable subscription config fails closed.
  const badConfig = buildRoleBusDigest({ seat: 'MK', items, seatRolesPath: join(root, 'no-seat-roles.yaml') });
  if (badConfig.ok || !badConfig.error) {
    return fail('bad-config-not-observed', badConfig);
  }

  // 5. Failure path 2: owner card write failure recorded and 0 cards created.
  const failRoot = join(root, 'write-fail');
  busPost(
    failRoot,
    { type: 'commitment', from: 'MK', owner: 'MK', due: dueIso, doneWhen: 'docs live', body: 'fail write test', refs: ['topic:docs'] },
    { space: 'HQ', now: t0 - 7_200_000 },
  );
  const writeFail = auditOverdueCommitments({
    stateRoot: failRoot,
    space: 'HQ',
    nowMs: t0,
    writeCard: () => {
      throw new Error('injected write failure');
    },
  });
  if (writeFail.ok || writeFail.writeFailures.length !== 1 || writeFail.createdCards.length !== 0 || listOverdueCommitmentCards(failRoot).length !== 0) {
    return fail('write-failure-not-observed', writeFail);
  }

  ctx.recorder.event('bus-role-subscription', {
    seed: ctx.seed,
    engine: ctx.engine,
    mkReceived: mk.received.length,
    mkFilteredOut: mk.filteredOut.length,
    bigDigestChars: bigDigest.digestChars,
    maxChars: policy.otherMaxChars,
    overdueCards: cards.length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-BUS-ROLE-SUBSCRIPTION',
    title: 'BUS-ROLE-SUBSCRIPTION: seat-roles.yaml MK doc-only subscription + context-bus.yaml digest cap + overdue commitment audit loop (1 owner card) + 5 fault paths',
    run: runBusRoleSubscription,
  },
];
