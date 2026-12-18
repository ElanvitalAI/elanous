import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGraphEventBus } from '../../../graph-runner/graph-events.js';
import { registerGraphRunMsgSubscribers, saveGraphExternalSubscription, saveGraphRunMsgSubscriber } from '../../../graph-runner/graph-run-msg-subscriptions.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-CONVERT-BY-MAIL-VOLUME-1',
  title: 'LAND-GRAPH events reach TRAIN-MANAGER with no direct OP mail',
  async run(ctx) {
    const root = ctx.universeRoot;
    for (const graphId of ['land-graph', 'control']) {
      const scope = { graphId, runId: 'batch' };
      const dir = join(root, 'graph-runs', graphId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'batch.json'), JSON.stringify(scope));
      saveGraphRunMsgSubscriber(root, graphId, 'batch', { to: 'OP', type: 'node-start' });
      saveGraphExternalSubscription(root, { graphId, channel: 'msg', target: 'OP', type: 'node-end' });
      const bus = createGraphEventBus();
      const dispose = registerGraphRunMsgSubscribers(bus, scope, root);
      try {
        const source = { kind: 'node' as const, nodeId: `fixture-${ctx.seed}` };
        await bus.publish({ ...scope, type: 'node-start', source });
        await bus.publish({ ...scope, type: 'node-end', source, data: { outcome: 'fail' } });
        await bus.flush();
      } finally { dispose(); }
    }

    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const inbox = (seat: string) => store.listByRecipient(seat).map(m => m.body.split(' · node=')[0]);
      const supervised = inbox('TRAIN-MANAGER');
      const op = inbox('OP');
      ctx.recorder.event('inboxes', { supervised, op });
      if (supervised.length !== 2 || supervised[0] !== 'Graph land-graph / run batch · node-start'
        || supervised[1] !== 'Graph land-graph / run batch · node-end')
        return simWorldFailure(`Expected both landing events at TRAIN-MANAGER, got ${JSON.stringify(supervised)}`);
      if (op.length !== 2 || op[0] !== 'Graph control / run batch · node-start'
        || op[1] !== 'Graph control / run batch · node-end')
        return simWorldFailure(`Expected only control events at OP, got ${JSON.stringify(op)}`);
      return { ok: true };
    } finally { store.close(); }
  },
}];
