import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { observationPath, prescriptionsPath, type CoordinatorObservation, type Prescription } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { lintAgentDir, supervisorSeat } from '../../../loop-agent/v3/agent-yaml.js';
import { createLedger } from './build-sim-device.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const agentId = 'ux-super-agent';
function tick(root: string): CoordinatorObservation {
  const result = spawnElanousSync(['--config-dir', root, 'loop', 'agent', agentId, 'tick', '--json'], {
    cwd: repo, stateDir: root, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.error?.message ?? String(result.stderr));
  return JSON.parse(readFileSync(observationPath(root, agentId), 'utf8')) as CoordinatorObservation;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-SUPER-ELAN-LIVE-PROOF',
  title: 'UX first tick, DSP prescription and fail-closed release ledger',
  engines: ['graph'],
  async run(ctx) {
    const root = ctx.universeRoot;
    const rx = prescriptionsPath(root, 'ux');
    const agent = (id: string) => lintAgentDir(join(repo, 'graphs/loop-agents', id), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
    const ux = agent(agentId);
    assert.ok(ux);
    assert.equal(ux.address, 'UX');
    assert.equal(ux.levels.start, 'live');
    assert.equal(ux.body.nodes.find(node => node.node_id === ux.body.entry)?.kind, 'elan-organ.observe');
    for (const [id, parent] of [[agentId, 'TC'], ['tc-super-agent', 'OP'], ['mk-super-agent', 'OP']] as const) {
      const compiled = agent(id);
      assert.ok(compiled);
      assert.equal(supervisorSeat(compiled.supervisor, 'OP', {}, compiled.address), parent);
    }

    const org = loadOrgans().find(entry => entry.name === 'ux')?.spec;
    assert.ok(org);
    assert.equal(org.level, 'live');
    assert.equal(org.form.source, 'seat-cells:UX');
    assert.equal(org.members.find(member => member.role === 'convener')?.agent, agentId);
    const supply = org.members.find(member => member.role === 'supply');
    assert.equal(supply?.kind, 'resident');
    assert.equal(supply?.agent, 'dsp');
    const wait = org.contract.kpis.find(kpi => kpi.name === 'oldest_cell_wait_min');
    assert.ok(wait);

    const quiet = tick(root);
    assert.equal(quiet.outcome, 'ok');
    assert.equal(quiet.kpi.seatCellsWaiting, 0);
    assert.equal(existsSync(rx), false);

    const version = '0.4.13';
    const now = Date.now();
    const minuteMs = 60_000;
    const old = new Date(now - (wait.target + 2) * minuteMs).toISOString();
    const next = new Date(now - (wait.target + 1) * minuteMs).toISOString();
    // OWNER-LIVENESS-GATE (B4): the supply owner DSP must be a live loop body, or the row is handed up its chain (mk-super-elan-live 꼴)
    mkdirSync(join(root, 'loop-agents/dsp'), { recursive: true });
    writeFileSync(join(root, 'loop-agents/dsp/last-tick.json'), JSON.stringify({ at: new Date(now).toISOString() }));
    const db = createLedger(root);
    const rows = () => readFileSync(rx, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Prescription)
      .filter(row => row.kpi === 'oldest_cell_wait_min' && row.status === 'open');
    try {
      db.run('INSERT INTO release_schedules VALUES (?, ?, ?, ?)', [version, new Date(now + minuteMs).toISOString(), old, 'sim']);
      // Terra must (C2) — a board already cut is outside the window: its older UX yellow cell is never the front red
      const oldest = new Date(now - (wait.target + 30) * minuteMs).toISOString();
      db.run('INSERT INTO release_schedules VALUES (?, ?, ?, ?)', ['0.4.12', new Date(now - minuteMs).toISOString(), oldest, 'sim']);
      db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', ['UX-CUT', 'UX-CUT', 'MK', oldest]);
      db.run('INSERT INTO assignments VALUES (?, ?, ?, ?, ?, ?, ?)', ['UX-CUT', '0.4.12', 'yellow', 'UX', oldest, 'sim', 'P0']);
      for (const [id, since] of [['UX-FRONT', old], ['UX-NEXT', next]] as const) {
        db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, id, 'MK', since]);
        db.run('INSERT INTO assignments VALUES (?, ?, ?, ?, ?, ?, ?)', [id, version, 'yellow', 'UX', since, 'sim', 'P0']);
      }
      const breach = tick(root);
      assert.equal(breach.outcome, 'breach');
      assert.equal(breach.kpi.seatCellsWaiting, 2);
      const firstRows = rows();
      assert.equal(firstRows.length, 1);
      const [row] = firstRows;
      assert.ok(row);
      assert.equal(breach.frontRed?.unit, row.unit);
      assert.equal(row.unit, `UX-FRONT@${version}`);
      assert.equal(row.owner, 'DSP');
      assert.equal(row.door, 'eln work next --seat UX');
      assert.ok(Date.parse(row.due) > now);
      assert.ok(row.verify);
      assert.ok(!firstRows.some(r => r.unit.startsWith('UX-CUT@')));
      tick(root);
      assert.equal(rows().length, 1);
      // Terra must (C3) — the same unit with a new since opens exactly one new prescription (unit · since keyed)
      const moved = new Date(now - (wait.target + 3) * minuteMs).toISOString();
      db.run("UPDATE assignments SET updated_at = ? WHERE feature_id = 'UX-FRONT'", [moved]);
      const resinced = tick(root);
      assert.equal(resinced.prescription?.unit, `UX-FRONT@${version}`);
      assert.equal(resinced.prescription?.since, moved);
      assert.equal(rows().length, 2);
      tick(root);
      assert.equal(rows().length, 2);
      db.run("UPDATE assignments SET status = 'green' WHERE feature_id = 'UX-FRONT'");
      const advanced = tick(root);
      assert.equal(advanced.prescription?.unit, `UX-NEXT@${version}`);
      assert.equal(rows().length, 3);
      ctx.recorder.event('ux-organ-tick', { quiet: quiet.outcome, breach: breach.outcome, front: row.unit, next: advanced.prescription?.unit });
    } finally {
      db.run('DELETE FROM assignments');
      db.run('DELETE FROM features');
      db.close();
    }

    const before = readFileSync(rx, 'utf8');
    writeFileSync(join(root, 'release', 'features.sqlite'), 'corrupt release ledger');
    const corrupt = tick(root);
    assert.equal(corrupt.outcome, 'unknown');
    assert.match(corrupt.why, /unreadable/);
    assert.equal(corrupt.prescription, null);
    assert.equal(readFileSync(rx, 'utf8'), before);
    return { ok: true };
  },
}];
