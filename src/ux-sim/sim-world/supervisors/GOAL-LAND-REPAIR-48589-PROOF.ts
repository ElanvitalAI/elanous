import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as fleet } from '../fleet/pr-triage-fleet-organ.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48589-PROOF',
  title: 'Fleet migration and recovery stay green and landing requires the repaired head receipt',
  async run(ctx) {
    const behaviour = await fleet.find(scene => scene.id === 'GOAL-PR-TRIAGE-FLEET-REPO-PATH-PROOF')!.run(ctx);
    if (!behaviour.ok) return behaviour;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 48589,
        files: ['src/cli/land-graph-cli.ts', 'src/kit/host-readiness/index.ts', 'src/kit/pr-aging/fleet-triage.ts'],
        receiptHead: undefined,
      });
      await world.tick();
      const refusal = world.lastClass(48589);
      if (refusal !== 'no-receipt' || world.merges.size) {
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(refusal) };
      }
      pr.receiptHead = '135490e6b8169339f97cbfd9bb6779ac7009a7af';
      await world.tick();
      const stale = world.lastClass(48589);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      const merges = world.merges.get(48589);
      ctx.recorder.event('fleet-retry.landing', { refusal, stale, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
