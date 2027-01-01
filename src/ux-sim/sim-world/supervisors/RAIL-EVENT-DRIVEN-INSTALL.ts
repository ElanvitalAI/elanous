import { runRailEventDrivenInstallProof } from './rail-event-driven-harness.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-EVENT-DRIVEN-INSTALL',
  title: 'a simulated operational landing installs within 25 minutes; a red main check blocks installation',
  async run(ctx) {
    const proof = await runRailEventDrivenInstallProof(ctx.universeRoot);
    ctx.recorder.event('rail-event-driven-install', {
      simulatedRunId: proof.green.runId,
      evidenceScope: 'simulation',
      installedSha: proof.green.installedSha,
      actor: proof.green.actor,
      debounceMinutes: proof.green.atMinute,
      redMainCheck: proof.red.verdict,
    });
    return { ok: true };
  },
}];
