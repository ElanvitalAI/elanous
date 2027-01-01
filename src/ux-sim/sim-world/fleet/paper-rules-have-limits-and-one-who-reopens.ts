import assert from 'node:assert/strict';
import { createFinancePaperRegistry } from '../../../graph-runner/capability-providers/finance-paper.js';
import { recordPaperRule, reopenPaperRules } from '../../../domains/finance-paper-ledger.js';
import type { SimWorldScenario } from '../types.js';

const rule = { symbol: 'ABC', side: 'buy', quantity: 2, when: 'at-or-below', price: 100 };
const event = { symbol: 'ABC', price: 90, day: '2026-12-31' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAPER-RULES-HAVE-LIMITS-AND-ONE-WHO-REOPENS',
  title: 'Paper rules use saved limits and only a person can reopen them',
  async run(ctx) {
    const registry = createFinancePaperRegistry(ctx.universeRoot);
    const provider = registry.providers[0]!;
    const invoke = (nodeInput: unknown, verifiedOwnerId?: string) => provider.invoke({
      graphId: ctx.scenarioId, runId: `run-${ctx.seed}`, nodeId: ctx.scenarioId, input: nodeInput, nodeInput, outputs: {},
      ...(verifiedOwnerId === undefined ? {} : { verifiedOwnerId }),
    });
    const missing = await invoke({ rule, event: { ...event, id: `missing-${ctx.seed}` } });
    assert.equal(missing.ok, false);
    assert.match(missing.error ?? '', /limits are missing/);

    const limited = recordPaperRule(ctx.universeRoot, rule, { ...event, id: `limited-${ctx.seed}` }, { dailyOrderLimit: 1 });
    assert.equal(limited.matched, true);
    assert.throws(() => recordPaperRule(ctx.universeRoot, rule, { ...event, id: `blocked-${ctx.seed}` }), /daily_limit/);

    const fromInput = await invoke({ action: 'reopen', reopen: true, approvedBy: 'AI', approvalConfirmed: true });
    assert.equal(fromInput.ok, false);
    assert.match(fromInput.error ?? '', /explicit human approval/);
    const fromWeave = await invoke({ action: 'reopen' });
    assert.equal(fromWeave.ok, false);
    const fromPerson = await invoke({ action: 'reopen' }, 'person-owner');
    assert.equal(fromPerson.ok, true);
    assert.equal((fromPerson.result as { stopped: boolean }).stopped, false);

    // An older ledger without limits remains readable once the workspace has a saved limit.
    const old = recordPaperRule(ctx.universeRoot, rule, { ...event, id: `old-${ctx.seed}` });
    assert.equal(old.replayed, false);
    assert.equal(ctx.readProduct('plugins/finance/README.md').includes('saved workspace limits'), true);
    ctx.recorder.event('paper-rules.checked', { missing: true, approvalBoundary: true, savedLimits: true });
    return { ok: true };
  },
}];
