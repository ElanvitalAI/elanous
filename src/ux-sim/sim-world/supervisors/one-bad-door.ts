import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readActDoors } from '../../../kit/elan-organ/act-doors.js';
import { observationPath, observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

const SHIPPED = join(import.meta.dir, '../../../../graphs/policies/coordinator-authority.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-BAD-DOOR-STOPS-ONLY-ITSELF',
  title: 'An act door that cannot be read is left out and named; every other door of the organ still runs',
  async run({ universeRoot, recorder }) {
    try {
      const text = readFileSync(SHIPPED, 'utf8'), whole = readActDoors('tc').doors.map(d => d.id);
      assert.ok(whole.includes('mail-drain') && whole.includes('close') && whole.includes('rail-now'));
      // The row that stopped every TC door on 12-23: another organ's door whose check no machine can read.
      const file = join(universeRoot, 'authority.yaml');
      mkdirSync(universeRoot, { recursive: true });
      writeFileSync(file, text.replace(/(      brd-roster-pull: \{.*verify: )'[^']*'/u, "$1'ready_to_claim_per_hour'"));
      assert.notEqual(readFileSync(file, 'utf8'), text);
      const read = readActDoors('tc', file);
      assert.deepEqual(read.doors.map(d => d.id), whole);
      assert.deepEqual(read.leftOut.map(x => x.id), ['brd-roster-pull']);
      assert.match(read.leftOut[0]!.why, /a machine verify/);
      // Multiple bad rows sharing the exact same reason must all keep ID + reason together in the saved observation while valid doors still run.
      const multiBadFile = join(universeRoot, 'authority-multi-bad.yaml');
      writeFileSync(multiBadFile, text.replace('  tc:\n    decisions:\n', '  tc:\n    decisions:\n      bad-door-a: null\n      bad-door-b: null\n'));
      const multiRead = readActDoors('tc', multiBadFile);
      assert.deepEqual(multiRead.doors.map(d => d.id), whole);
      assert.deepEqual(multiRead.leftOut.map(x => x.id), ['bad-door-a', 'bad-door-b']);
      assert.equal(multiRead.leftOut[0]!.why, multiRead.leftOut[1]!.why);
      assert.ok(multiRead.leftOut[0]!.why.length > 0);
      const stateRoot = join(universeRoot, 'state');
      mkdirSync(join(stateRoot, 'release'), { recursive: true });
      const db = new Database(join(stateRoot, 'release', 'features.sqlite'));
      db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
        CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));`);
      db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', ['TC-MAIL-1', '[LAND-GRAPH mail#1] [land-graph incident] one-bad-door', 'TC', '2026-12-24T00:00:00.000Z']);
      db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', ['TC-MAIL-1', '0.4.16', 'yellow', '2026-12-24T00:00:00.000Z', 'sim']);
      db.close();
      const acted: string[] = [];
      const organs = loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
      const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => ({ id, from: 'LAND-GRAPH', body: 'incident' }) };
      await observeCoordinatorOrgan({ stateRoot, agentId: 'tc-super-agent', now: new Date('2026-12-25T00:00:00.000Z'), organs, mail, actPort: { run: (_d, item) => { acted.push(item.id); return true; } }, liveness: false, authorityPath: multiBadFile });
      const saved = JSON.parse(readFileSync(observationPath(stateRoot, 'tc-super-agent'), 'utf8')) as { why: string; acts?: { door: string; acted: number } };
      assert.deepEqual(acted, ['TC-MAIL-1']);
      assert.equal(saved.acts?.door, 'mail-drain');
      assert.equal(saved.acts?.acted, 1);
      assert.ok(saved.why.includes(`bad-door-a (${multiRead.leftOut[0]!.why})`), `expected bad-door-a with reason in saved why: ${saved.why}`);
      assert.ok(saved.why.includes(`bad-door-b (${multiRead.leftOut[1]!.why})`), `expected bad-door-b with reason in saved why: ${saved.why}`);
      // A file that cannot be read at all is not «no doors».
      writeFileSync(file, 'organs: [');
      assert.throws(() => readActDoors('tc', file));
      // Leaving a door out is for the running organ. In a check of the shipped file it is red.
      // An organ with no door of this kind keeps its rows for another reader (fleet-lead).
      const organsList = Object.keys((await import('yaml')).parse(text).organs as Record<string, unknown>).map(o => readActDoors(o)).filter(r => r.doors.length);
      assert.deepEqual(organsList.flatMap(r => r.leftOut), []);
      recorder.event('act-doors.left-out', { doors: whole, leftOut: read.leftOut, multiLeftOut: multiRead.leftOut, acted });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'one unreadable act door reaches the others', diff: String(e).replace(/\s+/g, ' ') }; }
  },
}];
