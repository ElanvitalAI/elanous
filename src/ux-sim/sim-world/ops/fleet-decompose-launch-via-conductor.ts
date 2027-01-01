import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, nodeWrite, nodeVerify, nodePlace, nodeHarvest, nodeAutopsy, readLedger,
  type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { liveFleetDecomposePorts } from '../../../worker/fleet-decompose-live.js';
import { loadFleetDecomposePolicy, type SubCell } from '../../../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

// Fake the board CLI and host only. The conductor owns every ledger transition, including the duplicate check.
export async function splitFixture(root: string, host: (goals: readonly BatchGoalRow[]) => Promise<string>, stopOnAutopsy = false) {
  const dir = mkdtempSync(join(root, 'conductor-'));
  const board = new Map<string, BoardItem>();
  const trace: string[] = [];
  let sent: readonly BatchGoalRow[] = [];
  let reply: string | null = null;
  const ports: ConductorPorts = {
    boards: () => ['0.4.13'], boardList: () => [...board.values()], boardSet: () => false,
    throughput: () => ({ lands: null, target: null }), brain: async () => null,
    hosts: () => ['sim-host'], accountPin: () => ({ account: null, why: 'fixture' }),
    launch(name, _, goals) {
      for (const g of goals) trace.push(`${name}:${g.id}:${readLedger({ dir }).goals[g.id]?.status}:${g.parent}`);
      sent = goals;
      return { ok: true, detail: 'accepted' };
    },
    readBatch: () => reply, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
    prView: () => null, prReady: () => false, mail: () => false,
  };
  const d: ConductorDeps = { dir, now: new Date('2026-12-17T10:00:00Z'), runId: 'split', policy: loadFleetConductorPolicy(), ports };
  const policy = loadFleetDecomposePolicy();
  const stop = new AbortController();
  const worker = await liveFleetDecomposePorts({
    signal: stop.signal, repo: root, eln: [], policy: { ...policy, fanOut: { ...policy.fanOut, noSlotWaitSec: 0 } },
    ledger: async (args, contract) => {
      const id = args[3]!;
      const field = (key: string) => args[args.indexOf(key) + 1]!;
      if (args[2] === 'add') {
        board.set(id, { id, title: args[4], status: 'yellow', doneCriterion: field('--done'), source: field('--source'),
          body: field('--body'), contract: JSON.parse(contract!) });
      } else if (args[2] === 'set') {
        trace.push(`ready:${id}`);
        board.set(id, { ...board.get(id)!, priority: field('--priority') });
        await nodeRead(d);
        nodeRoute(d);
        trace.push(`${id}:${readLedger(d).goals[id]?.status}`);
        await nodeWrite(d);
        nodeVerify(d);
        trace.push(`${id}:${readLedger(d).goals[id]?.status}`);
        nodePlace(d);
        if (sent.length) {
          reply = await host(sent);
          sent = [];
        }
      } else throw new Error(`Unexpected command ${args[0]} ${args[1]}`);
      return { ok: true, out: 'ok' };
    },
    conductorRow: async id => {
      const row = readLedger(d).goals[id];
      if (row?.status === 'placed' && reply) {
        nodeHarvest(d);
        nodeAutopsy(d);
        reply = null;
        const harvested = readLedger(d).goals[id];
        if (stopOnAutopsy && harvested?.status === 'autopsy') stop.abort();
        return harvested;
      }
      if (row?.status === 'autopsy' && stopOnAutopsy) { stop.abort(); return row; }
      if (row && !['placed', 'done', 'card', 'carded', 'failed'].includes(row.status)) throw new Error(`Unexpected ${id} state: ${row.status}`);
      if (board.get(id)?.priority && !row) throw new Error(`No route for ${id}`);
      return row;
    },
  });
  return { worker, trace, d };
}

export async function checkSplit(root: string) {
  const parent = { id: 'SPLIT', goal: 'legacy parent' };
  const good: SubCell = { id: 'SPLIT-ONE', title: 'Child', doneWhen: 'Child works', files: ['src/child.ts'], dependsOn: [], sim: 'eln sim new ops/SPLIT-ONE' };
  const bad = { ...good, id: 'SPLIT-TWO', title: '{{unfinished}}', sim: 'eln sim new ops/SPLIT-TWO' };
  const plan = { subcells: [good, bad] };
  let pinned = false;
  let duplicate: Promise<{ pr: number | null }> | undefined;
  const { worker, trace, d } = await splitFixture(root, async goals => {
    const before = readLedger(d).goals['SPLIT-ONE'];
    duplicate = worker.runSubCell(good, 2, parent, plan);
    nodeRoute(d);
    nodePlace(d);
    const after = readLedger(d).goals['SPLIT-ONE'];
    pinned = before?.status === 'placed' && before.host === 'sim-host' && !!before.batch && before.batch === after?.batch
      && after.host === 'sim-host' && goals[0]?.files.includes('src/ux-sim/sim-world/ops/split-one.ts') === true;
    return JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'SPLIT-ONE', state: 'done', summary: 'CHILD_RESULT SPLIT-ONE pr=50101 head=aaaaaaaaaaaa' }] });
  });
  for (const sub of plan.subcells) {
    const r = await worker.register(sub, parent, plan);
    if (!r.ok) throw new Error(r.detail);
  }
  const first = await worker.runSubCell(good, 1, parent, plan);
  const again = await duplicate;
  const refused = await worker.runSubCell(bad, 1, parent, plan);
  return { trace, pinned, prs: [first.pr, again?.pr], refused: !refused.ok, batches: Object.keys(readLedger(d).batches).length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-DECOMPOSE-LAUNCH-VIA-CONDUCTOR',
  title: 'Only verified conductor routes launch decomposed cells',
  async run(ctx) {
    const observed = await checkSplit(ctx.universeRoot);
    ctx.recorder.event('split-placement', observed);
    const expected = { trace: ['ready:SPLIT-ONE', 'SPLIT-ONE:routed', 'SPLIT-ONE:verified', 'sim-host:SPLIT-ONE:verified:SPLIT',
      'ready:SPLIT-TWO', 'SPLIT-TWO:routed', 'SPLIT-TWO:card'], pinned: true, prs: [50101, 50101], refused: true, batches: 1 };
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
