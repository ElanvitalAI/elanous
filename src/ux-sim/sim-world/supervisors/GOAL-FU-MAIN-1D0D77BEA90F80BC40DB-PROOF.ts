// Exercise the real judge and fleet board, with an old scene order, and the existing synthetic outside ports.
import { simWorldScenarios as supply } from './GOAL-JUDGE-SCENE-AUTHOR-SUPPLY-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-1D0D77BEA90F80BC40DB-PROOF',
  title: 'The scene that landed for an old order reaches the cell of the judge',
  async run(ctx) {
    const events = new Map<string, Readonly<Record<string, unknown>>>();
    const recorder = new Proxy(ctx.recorder, {
      get(target, key) {
        if (key === 'event') return (kind: string, data: Readonly<Record<string, unknown>> = {}) => {
          events.set(kind, data);
          target.event(kind, data);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const scene = supply.find(row => row.id === 'GOAL-JUDGE-SCENE-AUTHOR-SUPPLY-PROOF');
    if (!scene) return simWorldFailure('Missing judge supply entry point');
    const result = await scene.run({ ...ctx, recorder, scenarioId: 'GOAL-JUDGE-SCENE-AUTHOR-SUPPLY-PROOF' });
    if (!result.ok) return result;
    const expected = JSON.stringify({ id: 'SYNTHETIC-CELL', prs: [44562, 44563] });
    const board = JSON.stringify(events.get('fleet-pass'));
    if (board !== expected) return simWorldFailure(`Fleet evidence: expected ${expected}, observed ${board}`);
    const red = events.get('red')?.refused as Array<{ why?: string }> | undefined;
    if (!red?.[0]?.why?.includes('scene-red')) return simWorldFailure('A red scene must be refused');
    const signed = JSON.stringify(events.get('green')?.signed);
    if (signed !== '["SYNTHETIC-CELL"]') return simWorldFailure(`Green scene signature: ${signed}`);
    ctx.recorder.event('proof', { board: [44562, 44563], red: 'scene-red', signed: 'SYNTHETIC-CELL' });
    return { ok: true };
  },
}];
