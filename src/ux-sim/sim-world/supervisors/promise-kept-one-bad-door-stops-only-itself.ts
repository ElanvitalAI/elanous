// PROMISE-KEPT-ONE-BAD-DOOR-STOPS-ONLY-ITSELF — Each unreadable act door is omitted with its ID and reason together while valid doors still run
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readActDoors } from '../../../kit/elan-organ/act-doors.js';
import { observationPath, observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as originalScenarios } from './one-bad-door.js';

const SHIPPED_AUTHORITY = join(import.meta.dir, '../../../../graphs/policies/coordinator-authority.yaml');

function setupFeaturesDb(stateRoot: string): void {
  mkdirSync(join(stateRoot, 'release'), { recursive: true });
  const db = new Database(join(stateRoot, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));`);
  db.run('INSERT INTO release_schedules VALUES (?, ?, ?, ?)', ['0.4.16', '2026-12-30T00:00:00.000Z', '2026-12-24T00:00:00.000Z', 'sim']);
  db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', ['TC-MAIL-1', '[LAND-GRAPH mail#1] [land-graph incident] promise-kept', 'TC', '2026-12-24T00:00:00.000Z']);
  db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', ['TC-MAIL-1', '0.4.16', 'yellow', '2026-12-24T00:00:00.000Z', 'sim']);
  db.close();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-ONE-BAD-DOOR-STOPS-ONLY-ITSELF',
    title: 'Each unreadable act door is omitted with its ID and reason together while valid doors still run',
    async run(ctx) {
      try {
        // E1 runs the complete original scene in its own universe; none of its checks are copied or dropped.
        const original = await originalScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'original') });
        assert.ok(original.ok, `expected original scene to pass; observed ${JSON.stringify(original)}`);
        const shipped = readFileSync(SHIPPED_AUTHORITY, 'utf8');
        const multiBadFile = join(ctx.universeRoot, 'authority-multi-bad.yaml');
        mkdirSync(ctx.universeRoot, { recursive: true });
        writeFileSync(
          multiBadFile,
          shipped.replace('  tc:\n    decisions:\n', '  tc:\n    decisions:\n      bad-door-a: null\n      bad-door-b: null\n'),
        );

        const stateRoot = join(ctx.universeRoot, 'state');
        setupFeaturesDb(stateRoot);

        const acted: string[] = [];
        const organs = loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
        const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => ({ id, from: 'LAND-GRAPH', body: 'incident' }) };
        const now = new Date('2026-12-25T00:00:00.000Z');

        await observeCoordinatorOrgan({
          stateRoot,
          agentId: 'tc-super-agent',
          now,
          organs,
          mail,
          actPort: { run: (_d, item) => { acted.push(item.id); return true; } },
          liveness: false,
          authorityPath: multiBadFile,
        });

        const saved = JSON.parse(readFileSync(observationPath(stateRoot, 'tc-super-agent'), 'utf8')) as {
          why: string;
          acts?: { door: string; acted: number };
        };

        // C1a: valid doors still run
        assert.deepEqual(acted, ['TC-MAIL-1']);
        assert.equal(saved.acts?.door, 'mail-drain');
        assert.equal(saved.acts?.acted, 1);

        // C1b: each unreadable door retains its own ID and reason together in the saved observation even when sharing the same reason
        const matchA = saved.why.match(/bad-door-a \(([^)]+)\)/);
        const matchB = saved.why.match(/bad-door-b \(([^)]+)\)/);
        assert.ok(matchA?.[1], `missing bad-door-a (reason) in saved observation why: ${saved.why}`);
        assert.ok(matchB?.[1], `missing bad-door-b (reason) in saved observation why: ${saved.why}`);
        assert.equal(matchA[1], matchB[1]);

        // Different failures must remain paired with their own names on every saved observation.
        const distinctFile = join(ctx.universeRoot, 'authority-distinct.yaml');
        const distinctText = shipped.replace('  tc:\n    decisions:\n',
          '  tc:\n    decisions:\n      bad-door-a: null\n      bad-door-b: { mode: act, per_hour_max: 1, undo: reopen, verify: "kpi:x > 0" }\n');
        assert.notEqual(distinctText, shipped, 'expected two injected bad doors; observed unchanged authority');
        writeFileSync(distinctFile, distinctText);
        const distinctRead = readActDoors('tc', distinctFile);
        assert.deepEqual(distinctRead.doors.map(d => d.id), ['rail-now', 'mail-drain', 'close'],
          `expected only rail-now, mail-drain and close to remain; observed ${JSON.stringify(distinctRead.doors.map(d => d.id))}`);
        assert.deepEqual(distinctRead.leftOut, [
          { id: 'bad-door-a', why: "null is not an object (evaluating 'd.mode')" },
          { id: 'bad-door-b', why: 'coordinator-authority.yaml organs.tc.decisions.bad-door-b: an act door needs door · per_hour_max · undo · a machine verify' },
        ], `expected each bad door with its own reason; observed ${JSON.stringify(distinctRead.leftOut)}`);
        const distinctState = join(ctx.universeRoot, 'state-distinct');
        setupFeaturesDb(distinctState);
        const distinctActed: string[] = [];
        for (let look = 1; look <= 2; look++) {
          await observeCoordinatorOrgan({ stateRoot: distinctState, agentId: 'tc-super-agent', now, organs, mail,
            actPort: { run: (_d, item) => { distinctActed.push(item.id); return true; } }, liveness: false, authorityPath: distinctFile });
          const observation = JSON.parse(readFileSync(observationPath(distinctState, 'tc-super-agent'), 'utf8')) as { why: string };
          const expectedA = "bad-door-a (null is not an object (evaluating 'd.mode'))";
          const expectedB = 'bad-door-b (coordinator-authority.yaml organs.tc.decisions.bad-door-b: an act door needs door · per_hour_max · undo · a machine verify)';
          for (const expected of [expectedA, expectedB]) {
            assert.ok(observation.why.includes(expected), `look ${look}: expected ${expected}; observed ${observation.why}`);
          }
        }
        assert.deepEqual(distinctActed, ['TC-MAIL-1', 'TC-MAIL-1'], `expected valid mail door to act on both looks; observed ${JSON.stringify(distinctActed)}`);

        // The shipped TC body consumes two tick events; only its external authority file and processes are faked.
        const entryState = join(ctx.universeRoot, 'entry-state');
        setupFeaturesDb(entryState);
        const entry = spawnSync(process.execPath, [join(import.meta.dir, 'two-bad-doors-entry-child.ts'), entryState, distinctFile,
          join(import.meta.dir, '../../../..')], { encoding: 'utf8', timeout: 30000 });
        const entryLine = entry.stdout?.split('\n').find(line => line.startsWith('ENTRY_RESULT '));
        assert.ok(entry.status === 0 && entryLine, `expected two shipped body walks and saved observations; observed status ${entry.status}, stdout ${entry.stdout}, stderr ${entry.stderr}`);
        const result = JSON.parse(entryLine.slice('ENTRY_RESULT '.length)) as { runs: { failed: string | null; nodes: { kind: string; error?: string }[] }[]; observations: { why: string; acts?: { door: string; acted: number } }[]; calls: string[][] };
        for (let i = 0; i < 2; i++) {
          assert.equal(result.runs[i]?.failed, null, `look ${i + 1}: expected shipped walk to succeed; observed ${JSON.stringify(result.runs[i])}`);
          assert.deepEqual(result.runs[i]?.nodes.map(n => n.kind), ['board.read', 'elan-organ.observe'], `look ${i + 1}: expected shipped board and organ nodes; observed ${JSON.stringify(result.runs[i])}`);
          for (const expected of ["bad-door-a (null is not an object (evaluating 'd.mode'))", 'bad-door-b (coordinator-authority.yaml organs.tc.decisions.bad-door-b: an act door needs door · per_hour_max · undo · a machine verify)']) {
            assert.ok(result.observations[i]?.why.includes(expected), `look ${i + 1}: expected ${expected}; observed ${result.observations[i]?.why}`);
          }
          assert.deepEqual(result.observations[i]?.acts && { door: result.observations[i]!.acts!.door, acted: result.observations[i]!.acts!.acted }, { door: 'mail-drain', acted: 1 }, `look ${i + 1}: expected the valid mail door to act once; observed ${JSON.stringify(result.observations[i]?.acts)}`);
        }
        const callKinds = result.calls.map(call => call.includes('rail.now') ? 'rail-now' : call.includes('TC-MAIL-1') && call.includes('done') ? 'mail-drain' : 'unknown');
        assert.deepEqual(callKinds, ['rail-now', 'mail-drain', 'mail-drain'], `expected one capped rail request and two mail-drain calls, never either bad door; observed ${JSON.stringify(result.calls)}`);

        // E1: an unreadable whole file stops rather than counting as an empty file
        const brokenFile = join(ctx.universeRoot, 'authority-broken.yaml');
        writeFileSync(brokenFile, 'organs: [');
        assert.throws(() => readActDoors('tc', brokenFile));
        const brokenStateRoot = join(ctx.universeRoot, 'state-broken');
        setupFeaturesDb(brokenStateRoot);
        const actedBroken: string[] = [];
        const brokenObs = await observeCoordinatorOrgan({
          stateRoot: brokenStateRoot,
          agentId: 'tc-super-agent',
          now,
          organs,
          mail,
          actPort: { run: (_d, item) => { actedBroken.push(item.id); return true; } },
          liveness: false,
          authorityPath: brokenFile,
        });
        assert.deepEqual(actedBroken, []);
        assert.match(brokenObs.why, /act door failed:/);

        ctx.recorder.event('promise-kept-one-bad-door', {
          acted,
          reasonA: matchA[1],
          reasonB: matchB[1],
          brokenWhy: brokenObs.why,
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 1 });
        return { ok: true };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return simWorldFailure(msg, msg);
      }
    },
  },
];
