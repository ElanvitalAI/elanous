// Live coordinator ticks over isolated release and train ledgers; no LLM or cell status writes.
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const now = new Date('2026-12-09T08:00:00.000Z');
const old = '2026-12-06T08:00:00.000Z';
const next = '2026-12-07T08:00:00.000Z';
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'stale-close');
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, evidence TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE evidence (feature_id TEXT, version TEXT, ref TEXT, at TEXT, by TEXT);
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
    INSERT INTO release_schedules VALUES ('0.4.10', '2026-12-10T19:00:00.000Z', '2026-12-01', 'sim');`);
  for (const [id, updated] of [['TC-LANDS', old], ['TC-NEXT', next]]) {
    db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id!, id!, 'TC', updated!]);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL, NULL)', [id!, '0.4.10', 'yellow', updated!, 'sim']);
  }
  const tick = () => observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now, actPort: false });
  const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(value) });
  try {
    const first = await tick();
    if (first.frontRed?.unit !== 'TC-LANDS@0.4.10') return fail('initial front red', first);
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), '{"event":"train.done","landed":[47711]}\n');
    db.run("UPDATE assignments SET evidence = '#47711 MERGED' WHERE feature_id = 'TC-LANDS'");
    const second = await tick();
    const rows = readRx(prescriptionsPath(root, 'tc'));
    const landed = rows.filter(r => r.id.startsWith('tc:TC-LANDS@'));
    if (second.kpi.seatCellsWaiting !== 1 || second.kpi.oldestCellWaitMin !== 2880 || second.frontRed?.unit !== 'TC-NEXT@0.4.10' ||
        JSON.stringify(second.landedYellow) !== '[{"unit":"TC-LANDS@0.4.10","pr":47711}]' ||
        landed.length !== 1 || landed[0]?.status !== 'done' || !landed[0]?.why?.includes('landed (#47711)') ||
        !rows.some(r => r.id.startsWith('tc:TC-NEXT@') && r.status === 'open')) return fail('landed close and next red', { second, rows });
    await tick();
    const after = readRx(prescriptionsPath(root, 'tc'));
    if (after.filter(r => r.id.startsWith('tc:TC-LANDS@')).length !== 1) return fail('close once', after);
    // The next prescribed target leaves the hand door without landing.
    db.run("UPDATE assignments SET status = 'green' WHERE feature_id = 'TC-NEXT'");
    const green = await tick();
    if (JSON.stringify(green.staleClosed) !== '["tc:TC-NEXT@0.4.10@2026-12-07T08:00:00.000Z"]') return fail('green closes before sweep', green);
    ctx.recorder.event('stale-close', { closed: landed[0]?.id, next: second.frontRed.unit });
    return { ok: true };
  } finally { db.close(); }
}
export const simWorldScenarios: ReadonlyArray<SimWorldScenario> = [{ id: 'TC-STALE-PRESCRIPTION-CLOSE', title: 'Close landed prescriptions and advance the front red', run }];
