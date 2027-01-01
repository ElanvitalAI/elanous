import { simWorldScenarios as original } from './host-literal-count-metric-rest-c1-rest-preflight-compatibility-rest-e1-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62442-PROOF',
  title: 'Both host metric preflight contracts remain effective',
  async run(ctx) {
    const seen = new Map<string, Readonly<Record<string, unknown>> | undefined>();
    const recorder = new Proxy(ctx.recorder, {
      get(target, key) {
        if (key === 'event') return (kind: string, data?: Readonly<Record<string, unknown>>) => {
          seen.set(kind, data);
          target.event(kind, data);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const result = await original[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const left = seen.get('preflight-compatibility');
    const right = seen.get('host-literal-compatibility');
    if (left?.preflight !== 0 || left.full !== 0 || left.rejected !== 1 || left.growth !== 1 ||
        right?.before !== 2 || right.after !== 2 || right.preflight !== 'pass' || right.violation !== 'rejected') {
      return simWorldFailure(`both compatibility contracts must run: ${JSON.stringify([...seen])}`);
    }
    return { ok: true };
  },
}];
