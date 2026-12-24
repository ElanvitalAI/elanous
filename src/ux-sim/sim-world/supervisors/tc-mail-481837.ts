import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts';
const head = 'bdc4babacdeeb59d42cc44f3c28b13a6c2349e6c';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-481837',
  title: 'CLEAR-FU proof discovery and missing-scene recovery',
  async run(ctx) {
    if (!existsSync(join(repo, path))) return { ok: false, reason: 'requested test missing', diff: path };
    const test = Bun.spawnSync([process.execPath, 'test', `./${path}`], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    if (test.exitCode !== 0) return { ok: false, reason: 'requested test failed', diff: new TextDecoder().decode(test.stderr) };
    const pack = parse(readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/GOAL-CLEAR-FU-49225-PROOF.yaml'), 'utf8'));
    if (!pack.scenarios.some((row: { id: string; module: string }) => row.id === 'GOAL-CLEAR-FU-49225-PROOF' && row.module === 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.ts')) {
      return { ok: false, reason: 'proof scene not registered', diff: JSON.stringify(pack) };
    }
    const result = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49225', head, path });
    if (result.first.runs !== 1 || result.first.supply !== 1 || result.first.verdict !== 'scene-missing' || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not reopen', diff: JSON.stringify(result) };
    }
    ctx.recorder.event('tc-mail-481837', { test: 'passed', syntheticMail: 1, newHead: result.newHead, supplied: result.supplied });
    return { ok: true };
  },
}];
