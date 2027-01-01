import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStewardPolicy, runStewardCycle, stewardHome } from '../../../kit/trigger-steward/live.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { TRIGGER_DECLARATION_DRIFT_LOG } from '../../../loops/trigger-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-TRIGGER-STEWARD-INEFFECTIVE-KPI-2612300338',
  title: 'A refused trigger does not hold another trigger and expires',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state'), packageRoot = join(ctx.universeRoot, 'package');
    mkdirSync(join(packageRoot, 'graphs/triggers'), { recursive: true });
    const ids = ['a-failing', 'b-independent'];
    const file = (id: string) => `graphs/triggers/${id}.yaml`;
    const declaration = (id: string, cron: string, owner: string) => `graph_id: ${id}\nloop:\n  owner: ${owner}\n  trigger: { cron: '${cron}' }\n  goal: { kind: file-mtime, path: proof.txt, max_age_min: 60 }\n`;
    const initial = new Date('2026-12-30T03:08:05.900Z');
    const db = openTriggerRegistry(stateRoot);
    const drift: { graphId: string; file: string; registrySha: string; why: string }[] = [];
    try {
      for (const id of ids) {
        writeFileSync(join(packageRoot, file(id)), declaration(id, '0 * * * *', 'SIM-OWNER'));
        const row = registerTrigger(db, readTriggerDecl(file(id), packageRoot), { packageRoot, now: initial }).row;
        drift.push({ graphId: id, file: join(packageRoot, file(id)), registrySha: row.declSha, why: 'Registered declaration differs' });
        writeFileSync(join(packageRoot, file(id)), declaration(id, '*/30 * * * *', id === 'a-failing' ? 'SIM-OTHER' : 'SIM-OWNER'));
      }
    } finally { db.close(); }
    const log = loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, stateRoot);
    mkdirSync(join(log, '..'), { recursive: true });
    const writeDrift = (at: string) => writeFileSync(log, drift.map(row => JSON.stringify({ at, ...row })).join('\n') + '\n');
    writeDrift(initial.toISOString());
    const policy = loadStewardPolicy();
    const times = ['2026-12-30T03:08:05.900Z', '2026-12-30T03:23:09.285Z', '2026-12-30T03:38:18.286Z'];
    for (const [i, at] of times.entries()) {
      await runStewardCycle({ stateRoot, packageRoot, now: new Date(at), policy, read: { actors: new Set(['SIM-OWNER', 'SIM-OTHER']), capacity: null } });
      if (i === 0) {
        const first = openTriggerRegistry(stateRoot);
        try { assert.equal(listTriggers(first).find(r => r.graphId === ids[1])?.cron, '*/30 * * * *', 'independent trigger advances in the same cycle'); }
        finally { first.close(); }
      }
    }
    const registry = openTriggerRegistry(stateRoot);
    try {
      const rows = listTriggers(registry);
      assert.equal(rows.find(r => r.graphId === ids[0])?.cron, '0 * * * *', 'failing trigger stays unchanged');
      assert.equal(rows.find(r => r.graphId === ids[1])?.cron, '*/30 * * * *', 'independent trigger advances');
    } finally { registry.close(); }
    const treatmentPath = join(stewardHome(stateRoot), 'treatments.jsonl');
    const treatments = () => readFileSync(treatmentPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { graphId: string; outcome: string; why: string });
    assert.deepEqual(treatments().map(r => [r.graphId, r.outcome]), [['a-failing', 'handoff'], ['b-independent', 'updated']], 'failure remains visible without repeated treatment');
    assert.ok(treatments()[0]!.why.includes('ownership'), 'failure reason is retained');
    const expiry = '2026-12-30T09:08:05.900Z';
    writeDrift(expiry);
    await runStewardCycle({ stateRoot, packageRoot, now: new Date(expiry), policy, read: { actors: new Set(['SIM-OWNER', 'SIM-OTHER']), capacity: null } });
    assert.deepEqual(treatments().map(r => [r.graphId, r.outcome]), [['a-failing', 'handoff'], ['b-independent', 'updated'], ['a-failing', 'handoff']], 'hold expires without manual release');
    ctx.recorder.event('trigger-steward:isolated-refusal', { observationTimes: times, expiry, treatments: treatments() });
    return { ok: true };
  },
}];