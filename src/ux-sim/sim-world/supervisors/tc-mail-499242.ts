import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openMsgStore } from '../../../msg/msg-store.js';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as priorProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts';
const head = 'd2b7afdc34355f0747401018aa16799811d693f9';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-499242',
  title: 'Federation health proof and E4 resume for mail 499242',
  async run(ctx) {
    // Existing proof checks the real hand test, pack registration and isolated board lookup.
    const proof = await priorProof[0]!.run(ctx);
    if (!proof.ok) return proof;
    const root = join(ctx.universeRoot, `mail-499242-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const mail = openMsgStore(join(root, 'messages.sqlite'));
    try {
      const row = { cell: 'FED-HEALTH-HOURLY-HEAL', head, path };
      requestScene(mail, 'JUD', row);
      requestScene(mail, 'JUD', row);
      const messages = mail.list('TC');
      const expected = '[scene-missing] FED-HEALTH-HOURLY-HEAL@d2b7afdc34355f0747401018aa16799811d693f9 — supply and register src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) return { ok: false, reason: 'synthetic request mismatch', diff: JSON.stringify(messages) };
    } finally { mail.close(); }
    const result = await exercise(join(ctx.universeRoot, `e4-499242-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'FED-HEALTH-HOURLY-HEAL', head, path });
    ctx.recorder.event('tc-mail-499242.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not resume correctly', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
