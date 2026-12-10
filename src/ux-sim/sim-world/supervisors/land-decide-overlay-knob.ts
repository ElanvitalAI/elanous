// Real policy ledger → live dependency loader → tickLand; only PRs, receipts and elapsed work are synthetic.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveLandDeskDeps } from '../../../cli/land-graph-cli.js';
import { setOverride } from '../../../kit/resource-facts/llm-override.js';
import { tickLand, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DECIDE-OVERLAY-KNOB',
  title: 'Landing 600s override for 2h expires back to 180s on actual ticks',
  async run(ctx) {
    const root = join(ctx.universeRoot, `land-overlay-${ctx.engine}-${ctx.seed}`);
    mkdirSync(join(root, 'graphs/loop-agents/train-manager'), { recursive: true });
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    writeFileSync(join(root, 'graphs/loop-agents/train-manager/agent.yaml'), 'policies:\n  decide_budget_sec: 180\n');
    writeFileSync(join(root, 'graphs/policies/land-train.yaml'), readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml')));
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    const prs: PrInfo[] = Array.from({ length: 8 }, (_, i) => ({ number: i + 1, head: String(i + 1).padStart(40, '0'), base: 'main', draft: false, state: 'OPEN', title: 'test', author: 'test', files: [`src/${i}.ts`] }));
    const run = async (name: string, ageMs: number | null) => {
      const ledger = join(root, `${name}.jsonl`);
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      if (ageMs !== null) {
        const set = setOverride({ by: 'OP', scope: 'land-decide', action: 'land-budget:600', why: 'isolated simulation', until: '2h', now: new Date(Date.now() - ageMs) }, ledger);
        if (!('event' in set)) throw new Error(set.error);
      }
      let clock = 0;
      const stateRoot = join(root, name);
      const policy = liveLandDeskDeps(stateRoot, root, { includeFactsDesk: false });
      const result = await tickLand({ ...policy, desk: undefined, finisherDesk: undefined, now: () => new Date(), stateRoot, mode: 'live', slots: 1,
        listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
        receipt: () => { clock += 100_000; return null; }, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }),
        post: () => {}, record: () => {}, clock: () => clock });
      return { budgetSec: policy.decideBudgetSec, deferred: result.budget?.deferredDecides ?? null };
    };
    try {
      const baseline = await run('baseline', null);
      const active = await run('active', 60 * 60_000);
      const expired = await run('expired', 2 * 60 * 60_000 + 60_000);
      const observed = { baseline, active, expired };
      ctx.recorder.event('land.decide-overlay', observed);
      if (baseline.budgetSec !== 180 || baseline.deferred !== 6 || active.budgetSec !== 600 || active.deferred !== 2 || expired.budgetSec !== 180 || expired.deferred !== 6)
        return { ok: false, reason: 'landing-overlay-budget-mismatch', diff: JSON.stringify(observed) };
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previous;
    }
  },
}];
