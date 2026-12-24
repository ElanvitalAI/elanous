import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as previousProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-501107',
  title: 'Hourly health proof and E4 resume for mail 501107',
  async run(ctx) {
    // The earlier scene runs the hand proof and checks pack and isolated board discovery.
    const proof = await previousProof[0]!.run(ctx);
    if (!proof.ok) return proof;

    const root = join(ctx.universeRoot, `mail-501107-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const target = {
      cell: 'FED-HEALTH-HOURLY-HEAL',
      head: 'bacae83e22273a319bc87893b4d47845c63b3ebc',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts',
    };
    const mail = openMsgStore(join(root, 'request.sqlite'));
    try {
      requestScene(mail, 'JUD', target);
      requestScene(mail, 'JUD', target);
      const messages = mail.list('TC');
      const expected = '[scene-missing] FED-HEALTH-HOURLY-HEAL@bacae83e22273a319bc87893b4d47845c63b3ebc — supply and register src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) {
        return { ok: false, reason: 'mail 501107 request mismatch', diff: JSON.stringify(messages) };
      }
    } finally { mail.close(); }

    const result = await exercise(join(root, 'e4'), ctx.seed, target);
    ctx.recorder.event('tc-mail-501107.e4', result);
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen !== false || first.supply !== 1 || first.receipts !== 1 ||
        first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'mail 501107 E4 recovery mismatch', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
