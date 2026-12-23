// Keep the ops board run and the elan-organ proof on the same captain fanout and smart router check without duplicating elan-organ's scene id.
import assert from 'node:assert/strict';
import type { CaptainPlacement } from '../../../kit/elan-organ/live.js';
import type { SimWorldScenario } from '../types.js';

const ELAN_ORGAN_SCENARIO_MODULE = new URL(['..', 'elan-organ', 'm5-captain-fanout.js'].join('/'), import.meta.url).href;

export async function loadElanOrganCaptainFanoutScenario(): Promise<SimWorldScenario> {
  const mod = (await import(ELAN_ORGAN_SCENARIO_MODULE)) as { simWorldScenarios?: readonly SimWorldScenario[] };
  const scenario = mod.simWorldScenarios?.[0];
  if (!scenario) throw new Error('elan-organ/m5-captain-fanout did not export a scenario');
  return scenario;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-CAPTAIN-FANOUT-SMART-ROUTER-OPS',
  title: 'The captain records five fleet placement rows and smart router reasons for one union goal',
  async run(ctx) {
    const scenario = await loadElanOrganCaptainFanoutScenario();
    const receipts: CaptainPlacement[][] = [];
    const recorder = new Proxy(ctx.recorder, {
      get(target, prop, receiver) {
        if (prop === 'event') {
          return (kind: string, data?: Readonly<Record<string, unknown>>) => {
            if (kind === 'captain.receipt' && Array.isArray(data?.rows)) {
              receipts.push(data.rows as CaptainPlacement[]);
            }
            return target.event(kind, data);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const outcome = await scenario.run({ ...ctx, recorder });
    if (!outcome.ok) return outcome;
    assert.equal(receipts.length, 1);
    const rows = receipts[0]!;
    assert.equal(rows.length, 5);
    for (const row of rows) {
      assert.ok(typeof row.reason === 'string' && row.reason.trim().length > 0, `missing router reason on ${row.slot}`);
    }
    return { ok: true };
  },
}];
