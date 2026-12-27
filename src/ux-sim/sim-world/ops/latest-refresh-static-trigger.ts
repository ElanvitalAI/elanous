import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { migrateCrontabToTriggers } from '../../../loops/host-schedule-migrate.js';
import { classifyReserve, loadRunTimeoutPolicy, runTimeoutSec } from '../../../loops/trigger-launch.js';
import { listLiveTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export function verifyLatestRefresh(stateRoot: string) {
  const root = resolve(import.meta.dir, '../../../..');
  const dir = join(root, 'graphs/triggers');
  const ids = readdirSync(dir).filter(f => /\.ya?ml$/.test(f))
    .map(f => readGraphFile(join(dir, f))?.graph_id)
    .filter(id => id === 'latest-refresh' || /^cron-latest-refresh-/.test(id));
  deepStrictEqual(ids, ['latest-refresh']);

  const ops = join(stateRoot, 'seat-state/OPS/triggers');
  const migration = migrateCrontabToTriggers({
    crontab: '*/3 * * * * zsh relocated/seat-state/OPS/tools/latest-refresh.sh',
    dirs: { repo: ops, ops },
  });
  deepStrictEqual(migration.rows.map(r => r.bucket), ['retire']);
  deepStrictEqual(migration.written, []);

  const db = openTriggerRegistry(stateRoot);
  try {
    const decl = readTriggerDecl('graphs/triggers/latest-refresh.yaml', root);
    // An upgraded seat already has the old cron row. Registration must retire it atomically.
    mkdirSync(ops, { recursive: true });
    const legacy = join(ops, 'cron-latest-refresh-e8f2.yaml');
    writeFileSync(legacy, `graph_id: cron-latest-refresh-e8f2
loop:
  owner: GUARDIAN
  trigger: { cron: '*/3 * * * *' }
  goal: { kind: file-mtime, path: '{stateRoot}/loops/host-schedule/cron-latest-refresh-e8f2.stamp' }
`);
    registerTrigger(db, readTriggerDecl(legacy, root));
    deepStrictEqual(registerTrigger(db, decl).retired, ['cron-latest-refresh-e8f2']);
    const live = listLiveTriggers(db);
    deepStrictEqual(live.map(r => [r.graphId, r.cron, r.stage]), [['latest-refresh', '*/3 * * * *', 'live']]);
    const policy = classifyReserve(loadRunTimeoutPolicy(), live);
    const reserved = policy.reserve?.graphs.filter(id => id.includes('latest-refresh'));
    deepStrictEqual(reserved, ['latest-refresh']);
    equal(runTimeoutSec(policy, 'latest-refresh', decl.goalDeadlineMin), 600);
    return { ids, reserved, retired: migration.summary.retire };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LATEST-REFRESH-STATIC-TRIGGER',
  title: 'Latest refresh keeps its three-minute supervisor reservation across cron migrations',
  async run(ctx) {
    ctx.recorder.event('latest-refresh', verifyLatestRefresh(ctx.universeRoot));
    return { ok: true };
  },
}];
