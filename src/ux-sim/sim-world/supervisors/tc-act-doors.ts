// TC-ACT-DOORS (crown 12-17 03:0x · TC-SUPER-ELAN §4.4 A1) — synthetic event: TC-MAIL cells on an old board (two from machine senders ·
// one from a person) · the shipped TC organ tick runs its own mail-drain door: the two machine cells close (undo file written first ·
// one act row each), the person's cell stays. Expected values are literals.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-ACT-DOORS',
  title: 'The TC organ closes its machine-mail cells through its own L2 door (undo first · capped · act rows)',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'release'), { recursive: true });
    const db = new Database(join(ctx.universeRoot, 'release', 'features.sqlite'));
    db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
      CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));`);
    for (const [id, title, i] of [['TC-MAIL-21', '[LAND-GRAPH mail#21] [land-graph incident] pr-2-tsc', 0], ['TC-MAIL-22', '[BRD mail#22] 차단 원인', 1], ['TC-MAIL-23', '[RUN-DOCTOR mail#23] HAND-07 stalled', 2]] as const) {
      db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, title, 'TC', '2026-12-16T00:00:00.000Z']);
      db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [id, '0.4.16', 'yellow', `2026-12-16T00:0${i}:00.000Z`, 'sim']);
    }
    db.close();
    const closed: string[] = [];
    const port = ctx.recorder.wrapSeams({ run: (_door: string, item: { id: string }) => { closed.push(item.id); return true; } });
    const originals: Record<number, { id: number; from: string; body: string }> = { 21: { id: 21, from: 'LAND-GRAPH', body: '[land-graph incident] pr-2-tsc' }, 23: { id: 23, from: 'RUN-DOCTOR', body: 'HAND-07 stalled' } };
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => originals[id] ?? null };
    const o = await observeCoordinatorOrgan({ stateRoot: ctx.universeRoot, agentId: 'tc-super-agent', now: new Date('2026-12-17T04:00:00.000Z'),
      organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])), mail, actPort: port });
    const undo = o.acts?.undoFile ? (JSON.parse(readFileSync(o.acts.undoFile, 'utf8')) as { items: { id: string }[] }).items.map(i => i.id) : [];
    const got = { closed, acted: o.acts?.acted ?? 0, undo };
    const want = { closed: ['TC-MAIL-21', 'TC-MAIL-23'], acted: 2, undo: ['TC-MAIL-21', 'TC-MAIL-23'] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
