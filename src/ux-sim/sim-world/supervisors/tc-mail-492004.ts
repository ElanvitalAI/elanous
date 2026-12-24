import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-492004',
  title: 'Federation health scene request and E4 recovery',
  async run(ctx) {
    if (!existsSync(join(repo, path))) return { ok: false, reason: 'requested test missing', diff: path };
    const registered = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === 'GOAL-FED-HEALTH-HOURLY-HEAL-PROOF' && row.module === 'src/ux-sim/sim-world/supervisors/goal-fed-health-hourly-heal-proof.ts');
    if (!registered) return { ok: false, reason: 'proof not registered', diff: 'GOAL-FED-HEALTH-HOURLY-HEAL-PROOF' };
    const test = Bun.spawnSync([process.execPath, 'test', path], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    if (test.exitCode !== 0) return { ok: false, reason: 'requested test failed', diff: new TextDecoder().decode(test.stderr) };
    const root = join(ctx.universeRoot, `mail-492004-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const mail = openMsgStore(join(root, 'mail.sqlite'));
    try {
      const row = { cell: 'FED-HEALTH-HOURLY-HEAL', head: '4779499c256cc801751a0e5af1b3bfb188b60c8c', path };
      requestScene(mail, 'JUD', row);
      requestScene(mail, 'JUD', row);
      const messages = mail.list('TC');
      const expected = '[scene-missing] FED-HEALTH-HOURLY-HEAL@4779499c256cc801751a0e5af1b3bfb188b60c8c — supply and register src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) return { ok: false, reason: 'synthetic mail mismatch', diff: JSON.stringify(messages) };
    } finally { mail.close(); }
    const result = await exercise(join(ctx.universeRoot, `e4-492004-${ctx.seed}-${ctx.engine}`), ctx.seed);
    if (result.first.runs !== 1 || result.first.supply !== 1 || result.first.verdict !== 'scene-missing' || result.first.breakerOpen || result.first.receipts !== 1 || result.first.counted || result.first.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not reopen', diff: JSON.stringify(result) };
    }
    ctx.recorder.event('tc-mail-492004', { syntheticMail: 1, newHead: result.newHead, supplied: result.supplied });
    return { ok: true };
  },
}];
