// TC-SUPER-ELAN-LIVE — exercise the same listed tick as the trigger, with isolated ops devices.
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoordinatorObservation, Prescription } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { lintAgentDir, supervisorSeat } from '../../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';

const repo = join(import.meta.dir, '../../../..');
const agentId = 'tc-super-agent';
const now = new Date('2026-12-09T00:00:00.000Z');

function compile(id: string) {
  const { compiled, errors } = lintAgentDir(join(repo, 'graphs/loop-agents', id), { triggersDir: join(repo, 'graphs/triggers') });
  assert(compiled, errors.join('\n'));
  return compiled;
}

export const simWorldDevices: readonly SimWorldDeviceDef<string>[] = [{
  id: 'elan-organ',
  title: 'Isolated ops state with a live DSP resident',
  create(ctx) {
    const root = join(ctx.universeRoot, 'ops-synthetic');
    const dsp = join(root, 'loop-agents/dsp');
    mkdirSync(dsp, { recursive: true });
    writeFileSync(join(dsp, 'last-tick.json'), '{"at":"2026-12-08T23:59:00.000Z"}');
    return root;
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-SUPER-ELAN-LIVE',
  title: 'TC inherits its live address and prescribes the oldest waiting P0 cell to DSP',
  devices: ['elan-organ'],
  async run(ctx) {
    const compiled = compile(agentId);
    assert.equal(compiled.address, 'TC');
    assert.equal(compiled.levels.start, 'live');
    assert.equal(compiled.body.nodes.find(n => n.node_id === compiled.body.entry)?.kind, 'elan-organ.observe');
    assert(!compiled.body.nodes.some(n => n.kind === 'shadow-agreement.observe'));
    const parents = [compiled, compile('mk-super-agent'), compile('ux-super-agent')]
      .map(c => supervisorSeat(c.supervisor, 'OP', {}, c.address));
    assert.deepEqual(parents, ['OP', 'OP', 'TC']);
    const trigger = readTriggerDecl('graphs/triggers/tc-super-agent.yaml', repo);
    assert.equal(trigger.owner, 'TC');
    assert.equal(trigger.goal.path, '{stateRoot}/loop-agents/tc-super-agent/last-tick.json');
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    assert(tc);
    assert.deepEqual([tc.level, tc.form.source], ['live', 'seat-cells:TC']);
    assert(tc.members.some(m => m.role === 'convener' && m.kind === 'resident' && m.agent === 'tc-super-agent'));
    assert(tc.members.some(m => m.role === 'supply' && m.kind === 'resident' && m.agent === 'dsp'));

    const stateRoot = ctx.device<string>('elan-organ');
    const home = join(stateRoot, 'loop-agents', agentId);
    const ledger = join(stateRoot, 'release/features.sqlite');
    const rx = join(stateRoot, 'elan/organs/tc/prescriptions.jsonl');
    const rows = (): Prescription[] => existsSync(rx)
      ? readFileSync(rx, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const idle = async () => ({ summary: {}, text: 'No external work' });
    async function tick() {
      const file = join(home, 'organ-observe.json');
      if (existsSync(file)) unlinkSync(file); // A prior tick cannot satisfy this read.
      const result = await runListedTick({
        agentId, compiled, stateRoot, home, level: compiled.levels.start, supervisor: parents[0]!,
        startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, wall: budget('none', {}),
        runners: {
          'elan-organ.observe': elanOrganObserveWith({ mail: () => undefined }),
          'loop-scale-out.dispatch': idle, 'risk-report.respond': idle,
        },
        deps: async () => ({
          agentId, existence: 'TC', build: () => null,
          brain: () => ({ complete: async () => ({ model: 'sim', text: '{"picks":[],"missing":[]}' }) }),
          contract: { write: () => undefined, missing: () => undefined },
        }),
      });
      assert.ifError(result.walked.failed);
      assert.equal(result.walked.runs[0]?.kind, 'elan-organ.observe');
      assert(existsSync(join(home, 'last-tick.json')));
      const o: CoordinatorObservation = JSON.parse(readFileSync(file, 'utf8'));
      assert.deepEqual([o.agent, o.organ, o.seat], ['tc-super-agent', 'tc', 'TC']);
      ctx.recorder.event('tc-tick', { outcome: o.outcome, why: o.why, front: o.frontRed, prescriptions: rows().length });
      return o;
    }

    const quiet = await tick();
    assert.deepEqual([quiet.outcome, quiet.kpi.seatCellsWaiting, rows().length], ['ok', 0, 0]);
    mkdirSync(join(stateRoot, 'release'), { recursive: true });
    writeFileSync(ledger, 'corrupt ledger');
    const bad = await tick();
    assert.deepEqual([bad.outcome, bad.prescription, rows().length], ['unknown', null, 0]);
    assert.match(bad.why, /^source seat-cells:TC unreadable: seat-cells:TC: .+/);
    unlinkSync(ledger);

    const db = new Database(ledger);
    try {
      db.exec(`
        CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT);
        CREATE TABLE features (id TEXT PRIMARY KEY, owner TEXT, title TEXT DEFAULT 'Sim cell');
        CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT, owner TEXT, updated_at TEXT, priority TEXT);
        INSERT INTO release_schedules VALUES ('0.4.9','2026-12-08T00:00:00Z'), ('0.4.10','2026-12-10T00:00:00Z');
        INSERT INTO features (id, owner) VALUES ('NEXT','TC'), ('OLDEST','UX'), ('OTHER','TC'), ('CUT','TC');
        INSERT INTO assignments VALUES
          ('NEXT','0.4.10','yellow',NULL,'2026-12-07T00:00:00Z','P0'),
          ('OLDEST','0.4.10','yellow','TC','2026-12-06T00:00:00Z','P0'),
          ('OTHER','0.4.10','yellow','MK','2026-12-05T00:00:00Z','P0'),
          ('CUT','0.4.9','yellow',NULL,'2026-12-04T00:00:00Z','P0');
      `);
      const first = await tick();
      assert.equal(first.outcome, 'breach');
      assert.equal(first.why, 'oldest_cell_wait_min 4320 > 1440');
      assert.deepEqual(first.kpi, { seatCellsWaiting: 2, oldestCellWaitMin: 4320, breaches: 1 });
      assert.deepEqual(first.frontRed, { unit: 'OLDEST@0.4.10', since: '2026-12-06T00:00:00.000Z', waitMin: 4320 });
      assert.deepEqual(rows().map(r => [r.unit, r.since, r.owner, r.door, r.due, r.verify]), [
        ['OLDEST@0.4.10', '2026-12-06T00:00:00.000Z', 'DSP', 'eln work next --seat TC', '2026-12-10T00:00:00.000Z', 'oldest_cell_wait_min <= 1440'],
      ]);
      assert.equal((await tick()).outcome, 'breach');
      assert.equal(rows().length, 1);
      db.run("UPDATE assignments SET status = 'green' WHERE feature_id = 'OLDEST'");
      const next = await tick();
      assert.deepEqual([next.outcome, next.kpi.seatCellsWaiting, next.frontRed?.unit], ['breach', 1, 'NEXT@0.4.10']);
      assert.deepEqual(rows().map(r => r.unit), ['OLDEST@0.4.10', 'NEXT@0.4.10']);

      // A new since for NEXT is a new head. Only the count breaches this time.
      db.exec(`
        UPDATE assignments SET updated_at = '2026-12-08T23:00:00Z' WHERE feature_id = 'NEXT';
        WITH RECURSIVE cells(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM cells WHERE n < 200)
          INSERT INTO features (id, owner) SELECT 'FRESH-' || n, 'TC' FROM cells;
        INSERT INTO assignments SELECT id,'0.4.10','yellow',NULL,'2026-12-08T23:59:00Z','P0'
          FROM features WHERE id LIKE 'FRESH-%';
      `);
      const full = await tick();
      assert.deepEqual([full.outcome, full.why], ['breach', 'seat_cells_waiting 201 > 200']);
      const matching = rows().filter(r => r.unit === 'NEXT@0.4.10' && r.since === '2026-12-08T23:00:00.000Z');
      assert.deepEqual(matching.map(r => [r.owner, r.verify]), [['DSP', 'seat_cells_waiting <= 200']]);
    } finally {
      db.close();
      unlinkSync(ledger);
    }
    return { ok: true };
  },
}];
