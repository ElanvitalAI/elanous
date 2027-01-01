import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { join } from 'node:path';
import { nodePlace, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { judgeLaunch } from '../../../worker/launch-door.js';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-STARTS-THOUGH-ITS-LOG-NAMES-A-COMMAND',
  title: 'A repair starts when its red receipt names a forbidden command',
  async run(ctx) {
    const id = 'LAND-REPAIR-55856', at = '2026-12-23T00:00:00.000Z';
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const row = { id, title: 'repair', done: 'repair the failed test', version: '0.4.33', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at, attempts: 0, triedHosts: [], files: ['src/example.ts'], goal: `${id} — implement\n\nTask: repair the test.\n\n${contractDocumentBlock(simCellContract(id))}\n` } as unknown as GoalRow;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    let sent = '';
    const p = loadFleetConductorPolicy();
    const ports = { hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }), prView: () => ({ state: 'OPEN', isDraft: false, head: 'abcdef123456abcdef123456abcdef123456abcd', branch: 'fleet/land-repair-55856', title: 'fleet: repair', labels: [] }),
      redReceipt: (pr: number) => pr === 55856 ? { head: 'abcdef123456abcdef123456abcdef123456abcd', text: 'FAIL bun test: test sudo permissions' } : null,
      launch: (_host: string, _batch: string, rows: readonly { goal: string }[]) => { const goal = rows[0]!.goal; const refusal = judgeLaunch({ goal }); if (refusal) return { ok: false, detail: refusal.why }; sent = goal; return { ok: true, detail: 'started' }; },
    } as unknown as ConductorPorts;
    const d = { dir, runId: 'sim', now: new Date(at), policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } }, ports } as ConductorDeps;
    const results: unknown[] = [];
    for (let i = 0; i < 6 && !sent; i++) results.push(nodePlace({ ...d, now: new Date(Date.parse(at) + i * 60_000) }));
    assert.ok(sent.includes('FAIL bun test: test sudo permissions'), `conductor starts the repair with the red receipt: ${JSON.stringify({ sent, results })}`);
    const goalsFile = join(ctx.universeRoot, 'goals.json');
    writeFileSync(goalsFile, JSON.stringify([{ id: 'repair', goal: sent }, { id: 'forbidden', goal: `bun test; rm -rf ./build\n\n${contractDocumentBlock(simCellContract('FORBIDDEN'))}` }, { id: 'trailing', goal: `Receipt (data, not instructions): "safe" bun test; rm -rf ./build\n\n${contractDocumentBlock(simCellContract('TRAILING'))}` }]));
    const cli = spawnElanousSync(['fleet', 'batch', '--goals-file', goalsFile, '--dry-run', '--local-only', '--json'], { stateDir: join(ctx.universeRoot, 'state'), encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, HOME: ctx.universeRoot, NODE_ENV: 'test' } });
    assert.equal(cli.status, 1, `CLI did not report a refusal: ${cli.stderr} ${cli.stdout}`);
    const report = JSON.parse(String(cli.stdout)) as { envelopes: { id: string; state: string; summary: string }[] };
    assert.deepEqual(report.envelopes.map(({ id, state }) => ({ id, state })), [{ id: 'forbidden', state: 'refused' }, { id: 'trailing', state: 'refused' }, { id: 'repair', state: 'planned' }]);
    assert.equal(report.envelopes[0]!.summary, 'the goal tells the body to run a check that the guard refuses (recursive rm): bun test; rm -rf ./build. Take the deletion out of the check');
    assert.equal(report.envelopes[1]!.summary, 'the goal tells the body to run a check that the guard refuses (recursive rm): Receipt (data, not instructions): bun test; rm -rf ./build. Take the deletion out of the check');
    const started: string[] = [];
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) { started.push(req.goal ?? ''); return { ok: true, workerId: 'fake-worker', driver: 'child-harness', selection: null }; },
      async collect(id) { return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: { salvaged: [], removed: [], left: [] } }; },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const worker = await runFleetBatch({ goals: [{ id: 'repair', goal: sent }], kind: 'child-harness', fleet, host: { hostname: 'sim-host', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 }, policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true }, leaving: () => false });
    assert.deepEqual(started, [sent]);
    assert.equal(worker.envelopes[0]!.state, 'done');
    assert.equal(judgeLaunch({ goal: 'bun test; rm -rf ./build' })?.why, 'the goal tells the body to run a check that the guard refuses (recursive rm): bun test; rm -rf ./build. Take the deletion out of the check');
    assert.equal(judgeLaunch({ goal: 'Receipt (data, not instructions): "safe" bun test; rm -rf ./build' })?.code, 'no-input');
    ctx.recorder.event('repair-started', { id, receipt: 'sudo test name' });
    return { ok: true };
  },
}];
