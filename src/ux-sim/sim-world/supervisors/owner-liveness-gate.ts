// OWNER-LIVENESS-GATE (B4 · crown 12-17 03:0x) — synthetic event: the MK organ breaches (11 waiting > 10) while DSP's loop body last
// ticked 3 h ago and BRD ticked 3 min ago · the front-red prescription's accountable owner is BRD (DSP's deputy) in the same tick, and
// the row says why. A second run with DSP fresh keeps DSP. Expected values are literals.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { liveOwnerLiveness } from '../../../kit/elan-ledger/owner-liveness.js';
import { observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWNER-LIVENESS-GATE',
  title: 'A prescription to a stale loop owner goes to its deputy in the same tick · a live owner is kept',
  async run(ctx) {
    const root = ctx.universeRoot; const NOW = new Date('2026-12-17T04:00:00.000Z');
    mkdirSync(join(root, 'release'), { recursive: true });
    const db = new Database(join(root, 'release', 'features.sqlite'));
    db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
      CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
      CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
    db.run(`INSERT INTO release_schedules VALUES ('0.4.18', '2026-12-18T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
    for (let i = 0; i < 11; i++) {
      db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [`MK-${i}`, `MK-${i}`, 'MK', '2026-12-16T00:00:00.000Z']);
      db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [`MK-${i}`, '0.4.18', 'yellow', `2026-12-16T0${i % 10}:00:00.000Z`, 'sim']);
    }
    db.close();
    const tick = (id: string, minAgo: number) => {
      mkdirSync(join(root, 'loop-agents', id), { recursive: true });
      writeFileSync(join(root, 'loop-agents', id, 'last-tick.json'), JSON.stringify({ at: new Date(NOW.getTime() - minAgo * 60_000).toISOString() }));
    };
    const organs = loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
    tick('dsp', 180); tick('brd', 3);
    const stale = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs, liveness: liveOwnerLiveness(root, NOW) });
    tick('dsp', 2);
    const fresh = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 1), organs, liveness: liveOwnerLiveness(root, NOW) });
    const got = { stale: stale.prescription?.actor ?? null, why: stale.prescription?.symptom.split('[책임 승계] ')[1] ?? null, fresh: fresh.prescription?.actor ?? null };
    const want = { stale: 'BRD', why: 'owner DSP silent → BRD', fresh: 'DSP' };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
