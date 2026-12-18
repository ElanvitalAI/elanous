import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { listTriggers, openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-TRIGGER-REGISTRY-B91F90',
  title: 'Trigger declarations round-trip through the registry and reject ambiguous schedules',
  async run(ctx) {
    const root = ctx.universeRoot;
    const file = 'sample.yaml';
    const graph = `graph_id: sample
loop:
  owner: OP
  goal: { kind: file-mtime, path: receipt }
  trigger:
    cron: '15 * * * *'
`;
    writeFileSync(join(root, file), graph);
    const db = openTriggerRegistry(join(root, 'state'), root);
    try {
      const register = () => registerTrigger(db, readTriggerDecl(file, root), { packageRoot: root });
      const first = register();
      const again = register();
      writeFileSync(join(root, file), graph + '    condition: {}\n');
      let refusal = '';
      try { register(); } catch (error) { refusal = (error as Error).message; }
      const rows = listTriggers(db);
      const actual = {
        created: first.created, repeated: again.created, updated: again.updated, refusal,
        rows: rows.map(({ graphId, stage, owner, cron, maxAttempts, goalDeadlineMin }) =>
          [graphId, stage, owner, cron, maxAttempts, goalDeadlineMin]),
      };
      ctx.recorder.event('trigger.registration', actual);
      // Shipped defaults in graphs/policies/trigger-registry.yaml.
      const ok = isDeepStrictEqual(actual, {
        created: true, repeated: false, updated: false,
        refusal: 'trigger sample: loop.trigger needs exactly one of cron | condition',
        rows: [['sample', 'live', 'OP', '15 * * * *', 3, 20]],
      });
      return ok ? { ok: true } : { ok: false, reason: 'Unexpected trigger registration', diff: JSON.stringify(actual) };
    } finally { db.close(); }
  },
}];
