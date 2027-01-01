import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { raise, readIncidents } from '../../../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W4-REST-REMAINING',
  title: 'Ownerless intake repair promises handling, not incident closure',
  async run(ctx) {
    for (const handled of [false, true]) {
      const root = join(ctx.universeRoot, handled ? 'handled' : 'overdue');
      const store = new MsgStore(join(root, 'msg', 'messages.db'));
      try {
        const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }));
        assert.ok(io);
        raise(io, { key: 'readback:wake:HAND-SIM', owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Readback failed', actionRequired: true }, new Date());
        const row = readIntake(root)[0];
        assert.equal(row?.reason, 'ownerless');
        assert.equal(row?.owner, 'ORG-SENSOR');
        assert.ok(row?.due);
        if (handled) {
          const request = store.list('ORG-SENSOR')[0];
          assert.ok(request);
          store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'Ownerless intake handled', replyTo: request.id, result: { state: 'done', summary: 'Handled' } });
        }
        assert.equal(runCapacitySupervisor(root, 'card', row.due).cards, handled ? 0 : 1);
        assert.equal(runCapacitySupervisor(root, 'card', row.due).cards, 0);
        assert.equal(readIncidents(io)[0]?.state, 'detected');
        const records = failures(root).filter(f => f.by === 'COS');
        if (handled) assert.equal(records.length, 0);
        else {
          assert.equal(records.length, 1);
          assert.equal(records[0]?.done, 'The next ownerless «readback» intake is handled by ORG-SENSOR before its deadline.');
          const cells: { doneCriterion?: string }[] = [];
          await sweepFailures(root, row.due + 1, { brain: async () => 'P0 surgery STRUCTURAL', register: (_version, cell) => { cells.push(cell); } });
          const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
          const goals = Object.values(readLedger({ dir }).goals);
          assert.equal(goals.length, 1);
          assert.equal(goals[0]?.done, 'The next ownerless «readback» intake is handled by ORG-SENSOR before its deadline.');
          assert.equal(cells.length, 1);
          assert.equal(cells[0]?.doneCriterion, 'The next ownerless «readback» intake is handled by ORG-SENSOR before its deadline.');
          assert.equal(JSON.stringify(goals).includes('is closed by ORG-SENSOR'), false);
        }
      } finally { store.close(); }
    }
    return { ok: true };
  },
}];
