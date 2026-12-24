import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import * as featureStore from '../../../release-loop/feature-store.js';
import { readOpChecklistGreen } from '../../../release-loop/checklist-readonly.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-FAE7F460BA917C25D7AE';
const file = 'src/cli/ops-30m-check.test.ts';
const version = '0.3.33';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FAE7F460BA917C25D7AE-PROOF',
  title: 'Read the real immutable checklist, retry its failed capsule and harvest its open PR',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ledger ?#% 한글');
    let missingThrows = false;
    try { readOpChecklistGreen(version, root); } catch { missingThrows = true; }
    if (!missingThrows || existsSync(join(root, 'release'))) return simWorldFailure('missing ledger did not fail without creation');
    featureStore.list(version, '', '0.3.33-dev.0', root);
    const path = join(root, 'release', 'features.sqlite');
    const db = new Database(path, { strict: true });
    try {
      db.query('INSERT INTO imported_versions (version, json_hash) VALUES (?, ?)').run(version, null);
      db.query('INSERT INTO features (id, title, created_at) VALUES (?, ?, ?)').run('fixture', 'Fixture', '2026-01-01');
      db.query('INSERT INTO assignments (feature_id, version, status, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)').run('fixture', version, 'green', '2026-01-01', 'fixture');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.query("UPDATE assignments SET status = 'red' WHERE feature_id = 'fixture'").run();
      const paths = [path, `${path}-wal`, `${path}-shm`];
      const before = paths.map(p => readFileSync(p).toString('base64'));
      const result = JSON.parse(readOpChecklistGreen(version, root));
      if (result.green !== 1 || result.red !== 0 || JSON.stringify(before) !== JSON.stringify(paths.map(p => readFileSync(p).toString('base64'))))
        return simWorldFailure('immutable snapshot did not read green without changing ledger', JSON.stringify(result));
    } finally { db.close(); }

    let batch = '', views = 0;
    const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), id, () => false, {
      readBatch: () => batch || null,
      prView: () => { views++; return { state: 'OPEN', branch: 'sim/change', head: 'a'.repeat(40), isDraft: true, labels: [], title: 'sim' }; },
    });
    world.hosts = ['host-a', 'host-b'];
    let deps = world.d(new Date('2026-12-12T12:00:00Z'));
    const ledger = readLedger(deps);
    ledger.goals[id]!.files = [file];
    writeFileSync(join(world.dir, 'ledger.json'), JSON.stringify(ledger));
    const first = nodePlace(deps);
    batch = JSON.stringify({ envelopes: [{ id, state: 'failed', summary: 'ssh: connect to host host-a port 22: connection timed out' }] });
    const failed = nodeHarvest(deps);
    nodeAutopsy(deps);
    const requeued = readLedger(deps).goals[id];
    batch = '';
    deps = world.d(new Date('2026-12-12T12:01:00Z'));
    const retry = nodePlace(deps);
    const retryBatch = world.launches[1]?.batch;
    batch = JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=321 head=aaaaaaaaaaaa` }] });
    const openPr = deps.ports.prView(321);
    const harvest = nodeHarvest(deps);
    const after = readLedger(deps);
    const checks = {
      first: first.outcome === 'placed' && world.launches[0]?.host === 'host-a',
      failed: failed.outcome === 'failures' && requeued?.status === 'verified' && requeued.cls === 'infra',
      pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
      harvested: harvest.outcome === 'ok' && JSON.stringify(harvest.queued) === '[321]' && openPr?.state === 'OPEN' && views > 0 && after.goals[id]?.status === 'done' && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
    };
    ctx.recorder.event('recovery.conductor', { checks, views });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
  },
}];
