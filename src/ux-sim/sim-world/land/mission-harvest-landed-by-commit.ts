// Exercise the conductor's real registration, harvest and landing reads over isolated git repos.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { landedByCommitScene } from '../supervisors/GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-HARVEST-LANDED-BY-COMMIT',
  title: 'Mission results land by their own commit',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'harvest-'));
    try {
      const { observed: o } = await landedByCommitScene(root);
      const checks: Record<string, boolean> = {
        registered: JSON.stringify(o.registered) === JSON.stringify([true, true, true, true, true, true, true]),
        oldPrNotLanded: o.incident.landed === 0 && o.incident.ship.length === 1 && /^SIM-HLC-GOAL · SIM-HLC-CELL · head [0-9a-f]{12} · cellPr #951000$/.test(o.incident.ship[0]!),
        correctGoalShipped: o.incident.shipped.length === 1 && /^\[OP\] p0 SIM-HLC-GOAL — SIM-HLC-CELL title · head [0-9a-f]{12} · 칸: SIM-HLC-CELL \/ 골: SIM-HLC-GOAL$/.test(o.incident.shipped[0]!) && o.incident.status === 'done · #951101',
        adoptedNamesBoth: JSON.stringify(o.incident.adopted) === JSON.stringify(['SIM-HLC-GOAL · SIM-HLC-CELL']),
        before: JSON.stringify(o.relanding.before) === JSON.stringify({ landed: false, missing: 1 }),
        after: !('error' in o.relanding.after) && o.relanding.after.landed === true && o.relanding.after.via === 'patch-id' && o.relanding.after.pr === 951001,
        ancestry: o.landedEvents.some(e => /^SIM-HLC-FF · SIM-HLC-FF · ancestor · [0-9a-f]{12} · #null · head [0-9a-f]{12}$/.test(e)),
        twin: o.landedEvents.some(e => /^SIM-HLC-TWIN · SIM-HLC-TWIN · patch-id · [0-9a-f]{12} · #951002 · head [0-9a-f]{12}$/.test(e)) && o.landedEvents.length === 2,
        stranded: o.stranded.landed === 0 && o.stranded.status === 'card' && o.stranded.events.length === 1 && /^SIM-HLC-STRANDED · worker-a · head [0-9a-f]{12} · OP · mailed true$/.test(o.stranded.events[0]!) && o.stranded.mails.length === 1 && o.stranded.mails[0]!.endsWith('→ OP · host·branch·commit named'),
        unread: o.down.landed === 0 && o.down.shipped === 0 && o.down.status === 'placed' && JSON.stringify(o.down.unread) === JSON.stringify(['landing read · branch fetch']),
        partialAndWhitespace: JSON.stringify(o.edges) === JSON.stringify({ ws: ['ship missing 1'], partial: ['ship missing 1'], shipped: ['SIM-HLC-PARTIAL', 'SIM-HLC-WHITESPACE'] }),
        refsCleaned: o.leftRefs === '',
      };
      ctx.recorder.event('mission.harvest.commit-evidence', { observed: o, checks });
      const failed = Object.keys(checks).filter(k => !checks[k]);
      return failed.length ? { ok: false, reason: 'commit landing checks failed', diff: failed.join(', ') } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
