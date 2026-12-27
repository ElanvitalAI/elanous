import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintBehavior } from '../../elan-sim/behavior.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-GUARDIAN',
  title: 'Guardian idle behavior declaration and pulse',
  async run(ctx) {
    const table = join(REPO_ROOT, 'graphs/loop-agents/guardian/behavior.yaml');
    const rows = lintBehavior(readFileSync(table, 'utf8'), 'guardian');
    for (const row of ['spot-idle-scale-in', 'ondemand-covered-refuse', 'budget-over-card']) {
      if (!rows.has(row)) return { ok: false, diff: `missing ${row} behavior row` };
    }
    const file = join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/guardian/GUARDIAN-HQ-SWAP-94-SELF-MAIL-1213.yaml');
    const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
    if (!parsed.scene) return { ok: false, diff: parsed.errors.join(' · ') };
    const receipt = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
    if (receipt.verdict !== 'pass' || receipt.kind !== 'guardian.pulse' || receipt.lint?.ok !== true || receipt.ticks[1]?.events.filter(e => e.kind === 'acted' && e.row === 'ack').length !== 1 || receipt.ticks[1]?.events.filter(e => e.kind === 'card' && e.to === 'OP').length !== 1) {
      return { ok: false, diff: 'guardian pulse did not acknowledge mail and issue the OP card' };
    }
    const replay = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
    if (JSON.stringify(receipt) !== JSON.stringify(replay)) return { ok: false, diff: 'guardian pulse receipt is nondeterministic' };
    ctx.recorder.event('guardian.partial', { row: 'spot-idle-scale-in', kind: receipt.kind, digest: receipt.digest });
    return { ok: true };
  },
}];
