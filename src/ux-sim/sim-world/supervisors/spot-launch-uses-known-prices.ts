// Real guardian graph, fake cloud; each case starts with a quote written by the product.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const id = 'aws-spot-r8g-2xl-c';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-LAUNCH-USES-KNOWN-PRICES', title: 'Spot launches reuse current prices and scores',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    for (const test of ['fresh', 'stale', 'missing', 'policy', 'cap', 'expiry'] as const) {
      const w = spotWorld(join(ctx.universeRoot, test), { pressure: true, offerIds: [id], scores: { [id]: 8 } });
      try {
        w.setPressure(true);
        await w.walk('guardian-spot-workers');
        const dir = join(w.root, 'spot-workers'), path = join(dir, 'offer-values.json');
        const rows = JSON.parse(readFileSync(path, 'utf8'));
        if (!rows[id]) return { ok: false, reason: 'quote-not-written', diff: test };
        if (test === 'stale' || test === 'expiry') {
          rows[id].priceAt = rows[id].scoreAt = test === 'stale' ? '2026-12-15T00:40:00.000Z' : '2026-12-15T00:51:00.000Z';
        }
        if (test === 'missing') delete rows[id];
        if (test === 'cap') rows[id].usd = 999;
        writeFileSync(path, JSON.stringify(rows));
        rmSync(join(dir, 'fleet.json'), { force: true });
        w.calls.length = 0; w.tick(1); w.setPressure(true);
        const deps = w.deps();
        if (test === 'policy') deps.policy = { ...deps.policy, price: { ...deps.policy.price, spikeRatio: 0.7 } };
        await w.walk('guardian-spot-workers', deps);
        const create = w.calls.findIndex(c => c.startsWith('launch:'));
        const before = create < 0 ? w.calls : w.calls.slice(0, create);
        const price = before.some(c => c.startsWith('price:'));
        const score = before.some(c => c.startsWith('score:'));
        if (test === 'cap') {
          if (create !== -1) return { ok: false, reason: 'over-cap-created', diff: JSON.stringify(w.calls) };
        } else {
          if (create < 0) return { ok: false, reason: 'create-missing', diff: JSON.stringify(w.calls) };
          if (test === 'fresh' ? price || score : !price || !score) return { ok: false, reason: 'wrong-cache-use', diff: JSON.stringify({ test, before }) };
          if (!before.some(c => c.startsWith('quota:'))) return { ok: false, reason: 'quota-not-fresh', diff: JSON.stringify(before) };
          const events = w.events().filter(e => e.kind === 'launch');
          const event = events.at(-1);
          if (!event || typeof event.secondsBeforeCreate !== 'number' || !Number.isFinite(event.secondsBeforeCreate) || event.secondsBeforeCreate < 0)
            return { ok: false, reason: 'launch-event-missing-create-seconds', diff: JSON.stringify(event ?? null) };
          const reused = event.valuesReused as string[], requested = event.valuesRequested as string[];
          if (test === 'fresh' ? !(reused.includes(`${id}:price`) && reused.includes(`${id}:score`) && requested.length === 0)
            : !(requested.includes(`${id}:price`) && requested.includes(`${id}:score`) && reused.length === 0))
            return { ok: false, reason: 'wrong-event-sources', diff: JSON.stringify(event) };
          if (test === 'fresh' && !w.calls.slice(create + 1).some(c => c.startsWith('price:'))) return { ok: false, reason: 'no-post-launch-refresh', diff: JSON.stringify(w.calls) };
        }
        ctx.recorder.event('spot-cache-case', { test, create, price, score });
      } finally { w.restoreEnv(); }
    }
    return { ok: true };
  },
}];
