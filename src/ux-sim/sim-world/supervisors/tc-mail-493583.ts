import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldScenarios as previous } from './tc-mail-485665.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493583',
  title: 'Federation health missing scene and E4 recovery',
  async run(ctx) {
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, `mail-493583-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const mail = openMsgStore(join(root, 'mail.sqlite'));
    try {
      const row = {
        cell: 'FED-HEALTH-HOURLY-HEAL',
        head: '74f8d8ca39d807ed85f84e0c103591dcd1ade753',
        path: 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts',
      };
      requestScene(mail, 'JUD', row);
      requestScene(mail, 'JUD', row);
      const messages = mail.list('TC');
      const expected = '[scene-missing] FED-HEALTH-HOURLY-HEAL@74f8d8ca39d807ed85f84e0c103591dcd1ade753 — supply and register src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) return { ok: false, reason: 'synthetic mail mismatch', diff: JSON.stringify(messages) };
      ctx.recorder.event('tc-mail-493583', { syntheticMail: 1, existingProof: 'passed' });
      return { ok: true };
    } finally { mail.close(); }
  },
}];
