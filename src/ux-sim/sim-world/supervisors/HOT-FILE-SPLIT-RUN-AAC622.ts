import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-RUN-AAC622';
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const { fixture } = parse(read(`../../worlds/packs/supervisors/${id}.yaml`));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'DSP dispatch and malformed world through the Elan scene runner',
  async run(ctx) {
    const { scene, errors } = parseElanSimScene(read(fixture.scene));
    if (!scene) return { ok: false, diff: errors.join(' · ') };
    const valid = await runElanSimScene(scene);
    const invalid = await runElanSimScene({ ...scene, world: fixture.invalidWorld });
    ctx.recorder.event('dsp-dispatch', { verdict: valid.verdict, rejected: invalid.reason });
    if (valid.verdict !== 'pass') return { ok: false, diff: valid.reason ?? JSON.stringify(valid.expect) };
    if (invalid.verdict !== 'error' || invalid.reason !== fixture.error || invalid.ticks.length) {
      return { ok: false, diff: JSON.stringify(invalid) };
    }
    return { ok: true };
  },
}];
