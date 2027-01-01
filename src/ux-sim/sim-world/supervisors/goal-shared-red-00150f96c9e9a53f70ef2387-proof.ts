import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runReleaseLandGate } from '../../../../scripts/release-build.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-00150F96C9E9A53F70EF2387-PROOF',
  title: 'Installed release and port gates remain green',
  async run(ctx) {
    const unrelated = join(ctx.universeRoot, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    let error = '';
    try { runReleaseLandGate(); } catch (e) { error = String(e); }
    const intact = readFileSync(unrelated, 'utf8') === 'unrelated pull request change\n';
    ctx.recorder.event('installed.release-gates', { passed: error === '', intact, error });
    return error === '' && intact ? { ok: true } : { ok: false, diff: `release gates: ${error || 'passed'}; unrelated change intact: ${intact}` };
  },
}];
