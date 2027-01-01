// Synthetic machine-mail cells, based on the TC-MAIL refusal ledger described in the landed change (#51916).
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { actsPath } from '../../../kit/elan-organ/act-doors.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REFUSED-THREE-TIMES-STOPS',
  title: 'Three identical refusals stop the mail drain and hand off the reason',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'release'), { recursive: true });
    const db = new Database(join(root, 'release', 'features.sqlite'));
    db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
      CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));`);
    for (const n of [31, 32, 33, 34]) {
      db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [`TC-MAIL-${n}`, `[LAND-GRAPH mail#${n}] [land-graph incident] pr-${n}-tsc`, 'TC', '2026-12-23T00:00:00.000Z']);
      db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [`TC-MAIL-${n}`, '0.4.16', 'yellow', `2026-12-23T00:0${n - 30}:00.000Z`, 'sim']);
    }
    db.close();
    const calls: string[] = [], cards: string[] = [];
    const mail = { unread: () => [], reply: () => {}, ack: () => {},
      get: (id: number) => ({ id, from: 'LAND-GRAPH', body: `[land-graph incident] pr-${id}-tsc` }),
      cosCard: (_: string, body: string) => { cards.push(body); return true; } };
    const organs = loadOrgans().flatMap(x => x.spec ? [x.spec] : []);
    const tick = (minute: number) => observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent',
      now: new Date(Date.parse('2026-12-23T04:00:00.000Z') + minute * 60_000), organs, mail,
      actPort: { run: (_: string, item: { id: string }) => { calls.push(item.id); return { ok: false, detail: `rc=1 ${item.id}: use the judge door` }; } } });
    const first = await tick(0);
    const second = await tick(5);
    const rows = readFileSync(actsPath(root, 'tc'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { item: string; ok: boolean; why: string });
    const line = 'mail-drain stopped: refused 3 times with «rc=# <cell>: use the judge door» · 1 waiting · JUDGE-BUTLER can act on them';
    const got = { calls, rows: rows.map(r => [r.item, r.ok, r.why.includes('door refused: rc=1')]),
      first: [first.acts?.failed, first.acts?.stopped?.count, first.acts?.stopped?.waiting, first.acts?.stopped?.reason, first.acts?.stopped?.to],
      second: [second.acts?.failed, second.acts?.stopped?.count], whyLine: first.why.includes(line), cardLines: cards.filter(c => c.includes(line)).length };
    const want = { calls: ['TC-MAIL-31', 'TC-MAIL-32', 'TC-MAIL-33'], rows: [['TC-MAIL-31', false, true], ['TC-MAIL-32', false, true], ['TC-MAIL-33', false, true]],
      first: [3, 3, 1, 'rc=# <cell>: use the judge door', 'JUDGE-BUTLER'], second: [0, 3], whyLine: true, cardLines: 1 };
    ctx.recorder.event('refusal-stop', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(want)}; got ${JSON.stringify(got)}` };
  },
}];
