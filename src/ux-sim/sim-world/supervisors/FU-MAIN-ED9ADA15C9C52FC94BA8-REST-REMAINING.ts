import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as existing } from './JUDGE-NO-ROWS-NO-SIGN.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-ED9ADA15C9C52FC94BA8-REST-REMAINING';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The no-rows signing boundary survives repeated isolated runs',
  async run(ctx) {
    const scene = existing.find(s => s.id === 'JUDGE-NO-ROWS-NO-SIGN');
    if (!scene) return { ok: false, diff: 'The original no-rows scene is missing' };
    for (const run of ['first', 'repeat']) {
      const root = join(ctx.universeRoot, run);
      mkdirSync(root, { recursive: true });
      const ticks: unknown[] = [];
      const recorder = { ...ctx.recorder, event(kind: string, data?: Readonly<Record<string, unknown>>) {
        if (kind === 'judge.no-rows') ticks.push(data?.signed);
        ctx.recorder.event(kind, data);
      } };
      const result = await scene.run({ ...ctx, universeRoot: root, recorder });
      if (!result.ok) return { ok: false, diff: `${run}: original scene failed: ${result.diff}` };
      if (JSON.stringify(ticks) !== JSON.stringify([['WITH-ROWS'], [], ['NO-ROWS']]))
        return { ok: false, diff: `${run}: unexpected signing sequence: ${JSON.stringify(ticks)}` };
    }
    return { ok: true };
  },
}];
