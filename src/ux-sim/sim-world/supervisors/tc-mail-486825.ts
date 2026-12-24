import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/graph-v2/author/m1-e2e.sim.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486825',
  title: 'Canvas M1 scene and E4 recovery',
  async run(ctx) {
    if (!existsSync(join(repo, path))) return { ok: false, reason: 'requested scene missing', diff: path };
    const test = Bun.spawnSync([process.execPath, 'test', path], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    if (test.exitCode !== 0) return { ok: false, reason: 'requested scene failed', diff: new TextDecoder().decode(test.stderr) };
    const root = join(ctx.universeRoot, `canvas-e4-${ctx.seed}-${ctx.engine}`);
    mkdirSync(join(root, 'src/graph-v2/author'), { recursive: true });
    const result = await exercise(root, ctx.seed, { cell: 'CANVAS-M1-E2E-SCENE', head: '86a0ba83de37af65f30f2a34ffc243d56bdbb6cc', path });
    if (result.first.runs !== 1 || result.first.supply !== 1 || result.first.verdict !== 'scene-missing' || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not reopen', diff: JSON.stringify(result) };
    }
    ctx.recorder.event('tc-mail-486825', { test: 'passed', syntheticMail: 1, newHead: result.newHead, supplied: result.supplied });
    return { ok: true };
  },
}];
