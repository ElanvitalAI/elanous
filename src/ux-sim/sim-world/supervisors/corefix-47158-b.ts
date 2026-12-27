import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-17T08:00:00Z');
async function runCase(root: string, current: 'MERGED' | 'CLOSED' | 'UNKNOWN', changeAtRoute = false) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const id = 'STALE-CLOSED';
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, status: 'done', pr: 9001, version: '0.4.18', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'works', route: 'goal', why: 'sim', attempts: 1, at: now.toISOString(), triedHosts: [] } }, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'pr-terminal.json'), JSON.stringify({ '9001': { state: 'CLOSED', at: now.getTime() - 86400000 } }));
  let state = current; let views = 0;
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  const ports = { boards: () => ['0.4.18'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => [{ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'works', contract: simCellContract(id) }], boardSet: () => true,
    hosts: () => ['sim-host'], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    prView: () => { views++; return state === 'UNKNOWN' ? null : { state, isDraft: false, head: 'h' }; },
    openPrsStrict: () => ({ prs: [], fetchedAt: now.getTime() + 30000 }), mergedPrs: () => new Set<number>(),
  } as unknown as ConductorPorts;
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim-corefix-47158-b' };
  await nodeRead(d);
  const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { released: string[] };
  if (changeAtRoute) state = 'MERGED';
  nodeRoute(d);
  return { released: c.released.includes(id), status: readLedger(d).goals[id]?.status, views };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47158-B', title: 'Recheck an old CLOSED PR before reusing its cell',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'corefix-47158-b-'));
    const merged = await runCase(join(root, 'merged'), 'MERGED');
    const closed = await runCase(join(root, 'closed'), 'CLOSED');
    const unknown = await runCase(join(root, 'unknown'), 'UNKNOWN');
    const changed = await runCase(join(root, 'changed'), 'CLOSED', true);
    const failures: string[] = [];
    if (merged.released || merged.status !== 'done' || merged.views < 1) failures.push(`C1: merged PR expected held done and rechecked, observed ${JSON.stringify(merged)}`);
    if (!closed.released || closed.status !== 'routed' || closed.views < 1 || unknown.released || unknown.status !== 'done' || unknown.views < 1) failures.push(`E1: CLOSED expected routed and UNKNOWN expected held after recheck, observed ${JSON.stringify({ closed, unknown })}`);
    if (changed.status !== 'done') failures.push(`U1: PR merged between real read and route expected done, observed ${JSON.stringify(changed)}`);
    ctx.recorder.event('corefix-47158-b', { merged, closed, unknown, changed });
    return failures.length ? { ok: false, reason: 'PR state recheck', diff: failures.join('\u2028') } : { ok: true };
  },
}];
