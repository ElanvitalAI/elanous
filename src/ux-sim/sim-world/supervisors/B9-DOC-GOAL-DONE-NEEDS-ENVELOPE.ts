import { join } from 'node:path';
import { capsuleScene } from '../fleet/subagent-capsule-path.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'B9-DOC-GOAL-DONE-NEEDS-ENVELOPE-1', title: 'A missing or broken document envelope is retried and blocked',
    async run(ctx) {
      for (const level of ['L1', 'L2a'] as const) for (const artifact of ['empty', 'broken'] as const) {
        const r = await capsuleScene(join(ctx.universeRoot, `${level}-${artifact}`), false, undefined, false, undefined, undefined, undefined, false, { level, artifact });
        const row = r.result.envelopes[0]!;
        if (row.state === 'done' || !/turns [2-9]/.test(row.summary) || !row.summary.includes('done without artifact: no elan-artifact@1 envelope'))
          return { ok: false, reason: `${level} ${artifact} did not retry and block`, diff: `${row.state} ${row.summary}` };
      }
      return { ok: true };
    },
  },
  {
    id: 'B9-DOC-GOAL-DONE-NEEDS-ENVELOPE-2', title: 'A document batch names its checked envelope and artifact folder',
    async run(ctx) {
      for (const level of ['L1', 'L2a'] as const) {
        const r = await capsuleScene(join(ctx.universeRoot, `${level}-valid`), false, undefined, false, undefined, undefined, undefined, false, { level, artifact: 'valid' });
        const row = r.result.envelopes[0]!;
        if (row.state !== 'done' || !row.summary.includes('test.report') || !row.summary.includes(r.artifacts[0]!))
          return { ok: false, reason: `${level} did not return the artifact`, diff: `${row.state} ${row.summary}` };
      }
      return { ok: true };
    },
  },
];
