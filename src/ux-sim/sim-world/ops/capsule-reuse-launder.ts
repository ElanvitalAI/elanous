// Done-when 1: Three jobs on the same capsule leave no previous file, env, process or context visible to the next job.
// Done-when 2: Cleanup salvages committed and dirty work, clears the seven residue classes, and issues a zero-residue receipt.
// Done-when 3: Elanous dormancy uses the same zero-residue contract; a failed scan forbids reuse and destroys the capsule.
// Done-when 4: The single-machine 16GB profile admits clean reuse and rejects an over-budget capsule.
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launderCapsule } from '../../../worker/capsule-launder.js';
import { simWorldScenarios as workerScenarios } from '../worker/capsule-reuse-launder.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-REUSE-LAUNDER',
  title: 'Warm capsule reuse launders prior task residue or destroys the capsule',
  async run(ctx) {
    // The existing worker scene drives real git/process/registry paths and checks all four contracts.
    const worker = workerScenarios.find((scenario) => scenario.id === 'W-CAPSULE-REUSE-LAUNDER');
    if (!worker) return { ok: false, diff: 'worker launder scene missing', reason: 'worker launder scene missing' };
    ctx.recorder.step('worker-contract');
    const result = await worker.run(ctx);
    if (!result.ok) return result;

    // Additional independent literal probes on fake devices rooted in this universe.
    const root = join(ctx.universeRoot, 'capsule');
    mkdirSync(root, { recursive: true });
    for (const job of [1, 2, 3]) {
      const file = join(root, 'scratch');
      const env: Record<string, string | undefined> = { JOB_SECRET: `job-${job}` };
      const messages = [`job-${job}`];
      const processes = new Set([job]);
      writeFileSync(file, `job-${job}`);
      ctx.recorder.step(`launder-job-${job}`);
      const receipt = await launderCapsule({
        capsuleId: 'same-capsule', kind: 'subagent', jobId: `job-${job}`, mode: 'reuse-warm',
        capsuleRoot: root,
        contextMemo: { messages },
        processes: { targets: [{ pid: job }], stopProcess: ({ pid }) => { processes.delete(pid); }, listAlive: () => [...processes].map((pid) => ({ pid })) },
        artifacts: { tempPaths: [file] },
        envSecrets: { envKeys: ['JOB_SECRET'], envStore: env },
        machineBudget: { observedRssMb: 250, activeWarmCapsules: 1 },
      });
      ctx.recorder.event('capsule.probe', { job, verdict: receipt.verdict, residue: receipt.residueFound.length });
      if (receipt.verdict !== 'reusable-clean' || receipt.residueFound.length !== 0 || existsSync(file) || env.JOB_SECRET !== undefined || messages.length !== 0 || processes.size !== 0)
        return { ok: false, diff: 'previous job residue visible after laundering', reason: 'previous job residue visible after laundering' };
    }
    return { ok: true };
  },
}];
