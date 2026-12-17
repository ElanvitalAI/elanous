import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, runAgentBody } from '../../../loop-agent/v3/kind-runners.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MK-SUPER-ELAN-LIVE',
  title: 'MK observes its oldest waiting cell and writes one DSP prescription per wait',
  async run(ctx) {
    const graphs = resolve(import.meta.dir, '../../../../graphs');
    const root = ctx.universeRoot;
    const ledger = join(root, 'release/features.sqlite');
    const observation = join(root, 'loop-agents/mk-super-agent/organ-observe.json');
    const rx = join(root, 'elan/organs/mk/prescriptions.jsonl');
    const rows = () => readFileSync(rx, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    try {
      const { compiled: agent, errors } = lintAgentDir(join(graphs, 'loop-agents/mk-super-agent'), { triggersDir: join(graphs, 'triggers') });
      assert.ok(agent, errors.join('\n'));
      assert.deepEqual([agent.id, agent.address, agent.levels.start, agent.supervisor?.duty],
        ['mk-super-agent', 'MK', 'live', 'escalation-parent']);
      assert.equal(agent.body.nodes.find(n => n.node_id === agent.body.entry)?.kind, 'elan-organ.observe');
      const map = loadLiaisonMap();
      assert.deepEqual(['UX', 'TC', 'MK'].map(s => map?.actors.get(s)?.up), ['TC', 'OP', 'OP']);
      const mk = loadOrgans().find(o => o.name === 'mk')?.spec;
      assert.ok(mk);
      assert.deepEqual([mk.level, mk.form.source, mk.dissolve.whenAllDone], ['live', 'seat-cells:MK', false]);
      assert.deepEqual(mk.members.filter(m => ['convener', 'supply'].includes(m.role)).map(m => [m.role, m.kind, m.agent]),
        [['convener', 'resident', 'mk-super-agent'], ['supply', 'resident', 'dsp']]);

      // Walk the shipped body with only the observation runner enabled. No real mail or dispatch.
      const tick = async (at: string) => {
        if (existsSync(observation)) unlinkSync(observation);
        const result = await runAgentBody({ agentId: agent.id, body: agent.body, stateRoot: root, nowMs: Date.parse(at),
          runners: { 'elan-organ.observe': elanOrganObserveWith({ mail: () => undefined }) } });
        if (result.failed) throw result.failed;
        const o = JSON.parse(readFileSync(observation, 'utf8'));
        ctx.recorder.event('mk.tick', { at, outcome: o.outcome, waiting: o.kpi.seatCellsWaiting, front: o.frontRed?.unit });
        return o;
      };
      const now = '2026-12-09T08:00:00.000Z';
      const quiet = await tick(now);
      assert.deepEqual([quiet.outcome, quiet.kpi.seatCellsWaiting], ['ok', 0]);
      mkdirSync(join(root, 'release'), { recursive: true });
      writeFileSync(ledger, 'invalid sqlite');
      const bad = await tick(now);
      assert.equal(bad.outcome, 'unknown');
      assert.match(bad.why, /^source seat-cells:MK unreadable: .+/);
      assert.equal(existsSync(rx), false);
      unlinkSync(ledger);

      mkdirSync(join(root, 'loop-agents/dsp'), { recursive: true });
      writeFileSync(join(root, 'loop-agents/dsp/last-tick.json'), JSON.stringify({ at: now }));
      const db = new Database(ledger);
      try {
        db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT, owner TEXT, kind TEXT, created_at TEXT);
          CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT, owner TEXT, updated_at TEXT, updated_by TEXT, priority TEXT);
          CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT);
          INSERT INTO release_schedules VALUES ('0.4.9','2026-12-08T00:00:00.000Z'), ('0.4.10','2026-12-10T00:00:00.000Z');`);
        for (const [id, owner, assigned, version, since] of [
          ['OLD', 'UX', 'MK', '0.4.10', '2026-12-08T06:00:00.000Z'],
          ['NEXT', 'MK', null, '0.4.10', '2026-12-08T07:00:00.000Z'],
          ['MOVED', 'MK', 'UX', '0.4.10', '2026-12-06T00:00:00.000Z'],
          ['CUT', 'MK', null, '0.4.9', '2026-12-06T00:00:00.000Z'],
        ] as const) {
          db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, id, owner, since]);
          db.run("INSERT INTO assignments VALUES (?, ?, 'yellow', ?, ?, 'sim', 'P0')", [id, version, assigned, since]);
        }
        const first = await tick(now);
        assert.deepEqual([first.outcome, first.kpi.seatCellsWaiting, first.breaches, first.frontRed.unit],
          ['breach', 2, ['oldest_cell_wait_min 1560 > 1440'], 'OLD@0.4.10']);
        assert.deepEqual(rows().map(r => [r.unit, r.since, r.owner, r.door, r.due, r.verify]),
          [['OLD@0.4.10', '2026-12-08T06:00:00.000Z', 'DSP', 'eln work next --seat MK', '2026-12-10T08:00:00.000Z', 'oldest_cell_wait_min <= 1440']]);
        await tick('2026-12-09T08:01:00.000Z');
        assert.equal(rows().length, 1);
        db.run("UPDATE assignments SET status = 'green' WHERE feature_id = 'OLD'");
        const next = await tick('2026-12-09T08:02:00.000Z');
        assert.deepEqual([next.outcome, next.kpi.seatCellsWaiting, next.frontRed.unit], ['breach', 1, 'NEXT@0.4.10']);
        assert.deepEqual(rows().map(r => r.unit), ['OLD@0.4.10', 'NEXT@0.4.10']);
      } finally {
        db.close();
        unlinkSync(ledger);
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'MK live observation contract failed');
    }
  },
}];
