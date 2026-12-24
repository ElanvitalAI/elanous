// Reuse the existing production-node scenario, and independently check its observed events at the land entrance.
import { simWorldScenarios as existing } from '../supervisors/goal-one-52045-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-52045-PROOF',
  title: 'Shipping missions release slots without blocking new missions',
  async run(ctx) {
    const capture: { observed?: Readonly<Record<string, unknown>> } = {};
    const recorder = new Proxy(ctx.recorder, {
      get(target, property) {
        if (property === 'event') return (kind: string, data?: Readonly<Record<string, unknown>>) => {
          if (kind === 'shipping-and-unknown') capture.observed = data;
          target.event(kind, data);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const result = await existing[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const observed = capture.observed;
    const first = observed?.first as Record<string, unknown> | undefined;
    const unknown = observed?.unknown as Record<string, unknown> | undefined;
    // The fixture has two silent-limit batches; no expected result comes from the product.
    const c1 = first?.before === 2 && first.after === 0 && first.shipping === 2 && first.limited === false && first.launched === 1;
    const e1 = unknown?.placed === 2 && unknown.limited === true;
    const u1 = observed?.count === 2 && first?.shipping === 2;
    ctx.recorder.event('done-when', { c1, e1, u1 });
    return c1 && e1 && u1 ? { ok: true } : { ok: false, reason: 'shipping or unknown mission outcome differs', diff: JSON.stringify({ observed, c1, e1, u1 }) };
  },
}];
