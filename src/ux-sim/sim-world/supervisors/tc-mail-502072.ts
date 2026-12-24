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
  id: 'TC-MAIL-502072',
  title: 'Federation health scene availability and E4 recovery for mail 502072',
  async run(ctx) {
    if (!existsSync(join(repo, path))) return { ok: false, reason: 'requested test missing', diff: path };
    const registered = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === 'GOAL-FED-HEALTH-HOURLY-HEAL-PROOF' && row.module === 'src/ux-sim/sim-world/supervisors/goal-fed-health-hourly-heal-proof.ts');
    if (!registered) return { ok: false, reason: 'proof not registered', diff: 'GOAL-FED-HEALTH-HOURLY-HEAL-PROOF' };
    const test = Bun.spawnSync([process.execPath, 'test', path], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    if (test.exitCode !== 0) return { ok: false, reason: 'requested test failed', diff: new TextDecoder().decode(test.stderr) };
    const target = { cell: 'FED-HEALTH-HOURLY-HEAL', head: 'a0b8581160e5beda15f6d9ab631b7ed88b03cfa0', path };
    const root = join(ctx.universeRoot, `mail-502072-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const mail = openMsgStore(join(root, 'mail.sqlite'));
    try {
      requestScene(mail, 'JUD', target);
      requestScene(mail, 'JUD', target);
      const messages = mail.list('TC');
      const expected = '[scene-missing] FED-HEALTH-HOURLY-HEAL@a0b8581160e5beda15f6d9ab631b7ed88b03cfa0 — supply and register src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) return { ok: false, reason: 'synthetic mail mismatch', diff: JSON.stringify(messages) };
    } finally { mail.close(); }
    const result = await exercise(join(ctx.universeRoot, `e4-502072-${ctx.seed}-${ctx.engine}`), ctx.seed, target);
    const f = result.first;
    ctx.recorder.event('tc-mail-502072', result);
    if (f.runs !== 1 || f.supply !== 1 || f.verdict !== 'scene-missing' || f.breakerOpen || f.receipts !== 1 || f.counted || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not reopen', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
