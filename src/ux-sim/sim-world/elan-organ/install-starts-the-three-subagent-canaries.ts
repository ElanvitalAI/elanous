// Partial evidence: a verified rail install reaches the fleet lead's existing canary ledger.
// This does not yet prove automatic subagent canaries or their dispatch gate.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeReport, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-STARTS-THE-THREE-SUBAGENT-CANARIES',
  title: 'Verified installation reaches the fleet lead',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const io = { stateRoot: root, host: 'sim', policy: loadRailPolicy().policy! };
    const request = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const opened = openRequest(io, { ...request, actor: { actor: request.actor, basis: 'sim' } });
    if (!opened.ok) throw Error(`rail request: expected opened, observed ${JSON.stringify(opened)}`);
    const closed = closeRequest(io, { ...request, id: opened.id }, { rc: 0, target: 'a'.repeat(40) });
    if (!closed) throw Error(`rail result: expected verified install, observed ${JSON.stringify(closed)}`);
    const ports: ConductorPorts = {
      boards: () => [], boardList: () => [], throughput: () => ({ lands: null, target: null }),
      boardSet: () => false, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => { throw Error('unexpected dispatch'); }, readBatch: () => null,
      pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
      prView: () => null, prReady: () => false, mail: () => true,
      fleetLead: { lastInstallAt: () => undefined, sinceInstall: () => [], railNow: () => false, canary: async () => {} },
    };
    const d = { dir, now: new Date(), policy: loadFleetConductorPolicy(), ports, runId: 'sim-turn' };
    await nodeRead(d); nodeReport(d);
    const db = canaryLedger(root);
    try {
      const event = db.query('SELECT installSha FROM events WHERE request=?').get(opened.id) as { installSha: string } | null;
      if (event?.installSha !== 'a'.repeat(40)) throw Error(`verified install: expected ${'a'.repeat(40)}, observed ${JSON.stringify(event?.installSha ?? null)}`);
      const turn = db.query('SELECT 1 FROM chain WHERE run=?').get('sim-turn');
      if (!turn) throw Error(`lead turn: expected recorded turn, observed ${JSON.stringify(turn ?? null)}`);
      ctx.recorder.event('verified-install-lead-turn', { sha: event.installSha });
    } finally { db.close(); }
    return { ok: true };
  },
}];
