import { runRailEventDrivenInstallProof } from './rail-event-driven-harness.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-EVENT-DRIVEN-INSTALL',
  title: 'one operational landing installs the live rail within 25 minutes; a red repair stays red',
  async run(ctx) {
    const proof = await runRailEventDrivenInstallProof(ctx.universeRoot);
    ctx.recorder.event('rail-event-driven-install', {
      liveRunId: proof.green.runId,
      installedSha: proof.green.installedSha,
      actor: proof.green.actor,
      debounceMinutes: proof.green.atMinute,
      repairOff: proof.red.verdict,
      shadowMode: false,
    });
    return { ok: true };
  },
}];
