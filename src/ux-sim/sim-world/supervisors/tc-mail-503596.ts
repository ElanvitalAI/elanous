import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as existingProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-503596',
  title: 'Hourly health hand proof and E4 resume for mail 503596',
  async run(ctx) {
    // The existing proof executes the hand test and checks pack and isolated board discovery.
    const proof = await existingProof[0]!.run(ctx);
    if (!proof.ok) return proof;

    const target = {
      cell: 'FED-HEALTH-HOURLY-HEAL',
      head: '75a3e30e27f107f2401b8f289c9630dc3502f3e3',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts',
    };
    const root = join(ctx.universeRoot, `mail-503596-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const mail = openMsgStore(join(root, 'mail.sqlite'));
    try {
      requestScene(mail, 'JUD', target);
      requestScene(mail, 'JUD', target);
      const messages = mail.list('TC');
      const expected = '[scene-missing] FED-HEALTH-HOURLY-HEAL@75a3e30e27f107f2401b8f289c9630dc3502f3e3 — supply and register src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) return { ok: false, reason: 'mail request mismatch', diff: JSON.stringify(messages) };
    } finally { mail.close(); }

    const result = await exercise(join(root, 'e4'), ctx.seed, target);
    ctx.recorder.event('tc-mail-503596.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen !== false || f.supply !== 1 || f.receipts !== 1 ||
        f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 recovery mismatch', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
