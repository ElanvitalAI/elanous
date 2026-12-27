// TC-MAIL-465545: a controlled reproduction, not a recording of the historical host or its missing path.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { catchTick } from '../../../kit/director-catch/live.js';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-465545',
  title: 'Detect policy read and incident evidence boundary',
  async run(ctx) {
    const runtime = join(ctx.universeRoot, 'installation');
    const policies = join(runtime, 'graphs/policies');
    mkdirSync(policies, { recursive: true });
    cpSync(join(process.cwd(), 'graphs/policies/ops-values.yaml'), join(policies, 'ops-values.yaml'));
    cpSync(join(process.cwd(), 'graphs/policies/ops-values'), join(policies, 'ops-values'), { recursive: true });
    const previous = process.env.ELANOUS_RUNTIME_ROOT;
    process.env.ELANOUS_RUNTIME_ROOT = runtime;
    resetOpsValuesMemo();
    try {
      let error: NodeJS.ErrnoException | undefined;
      try {
        catchTick(join(ctx.universeRoot, 'state'), Date.parse('2026-12-21T05:51:00Z'), {
          decisions: [], snapshot: null, hosts: () => [],
          git: () => ({ status: 1, stdout: '', stderr: 'unavailable' }),
          door: () => ({ rc: 1, out: '' }),
        });
      } catch (e) { error = e as NodeJS.ErrnoException; }
      const expected = join(runtime, 'graphs/policies/director-catch.yaml');
      ctx.recorder.event('missing-policy-reproduction', { code: error?.code, path: error?.path });
      if (error?.code !== 'ENOENT' || error.path !== expected)
        return simWorldFailure(JSON.stringify({ code: error?.code, path: error?.path }), 'detect must propagate the missing policy read and its full installation path');
      const trigger = readGraphFile(join(process.cwd(), 'graphs/triggers/director-catch-watch.yaml'));
      if (trigger.loop.owner !== 'FED-AUDITOR' || trigger.nodes[0].recipe !== 'cmd:director-catch' || trigger.loop.failure.max_attempts !== 1)
        return simWorldFailure(JSON.stringify(trigger), 'watch must be owned by FED-AUDITOR and invoke detect once');
      const health = parse(readFileSync(join(process.cwd(), 'src/loops/trigger-health-owner.policy.yaml'), 'utf8'));
      if (health.responsible !== 'RUN-DOCTOR' || !health.repair_at_once.includes('director-catch-watch'))
        return simWorldFailure(JSON.stringify(health), 'current trigger-health recovery policy must assign RUN-DOCTOR');
      ctx.recorder.event('evidence-boundary', { watchOwner: trigger.loop.owner, healthRecoveryOwner: health.responsible,
        limitation: 'synthetic missing file; historical missing path, cause and owner not established' });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = previous;
      resetOpsValuesMemo();
    }
  },
}];
