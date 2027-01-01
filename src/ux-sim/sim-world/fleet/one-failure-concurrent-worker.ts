// A separate conductor process used only by the shared-red simulation.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeWrite, nodeVerify, runConductorNode, releaseLock, takeLock, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { admittedWorkers } from './admitted-workers.js';

const [root, runId, mode] = process.argv.slice(2) as [string, string, string];
const dir = join(root, 'loop-agents', 'fleet-conductor'), now = new Date('2026-12-23T09:00:00.000Z');
const policy = loadFleetConductorPolicy(), batch = loadFleetBatchPolicy();
const ram = (batch.capsuleRssMb + batch.testPeakMb) * 4 + batch.osReserveMb;
const ports = { ...liveGoalFactPorts(root, join(root, 'seat')), boards: () => ['0.4.12'], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => true,
  brain: async () => null, hosts: admittedWorkers(['local-1']), accountPin: () => ({ account: null, why: 'sim' }),
  batchHost: () => ({ hostname: 'local-1', cpus: policy.placement.hostCoresPerBatch * 4, load1: 0, totalRamMb: ram, freeRamMb: ram }),
  launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => {
    appendFileSync(join(root, 'launches'), rows.map(r => r.id).join('\n') + '\n');
    if (mode === 'cut') { writeFileSync(join(root, 'launch-entered'), 'yes'); for (let i = 0; i < 400 && !existsSync(join(root, 'cut-now')); i++) Bun.sleepSync(50); process.kill(process.pid, 'SIGKILL'); }
    return { ok: true, detail: 'launched' };
  },
  runEnded: (run: string) => run === 'cut' && existsSync(join(root, 'cut-ended')),
  readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
  prView: (pr: number) => ({ state: 'OPEN', isDraft: true, head: String(pr - 100).repeat(40), branch: `fleet/land-repair-${pr}`, title: `fleet: repair ${pr}`, labels: [] }), prReady: () => false, mail: () => false,
} as unknown as ConductorPorts;
const deps: ConductorDeps = { dir, now, runId, policy, ports };
const lock = takeLock(deps);
writeFileSync(join(root, `lock-${runId}.json`), JSON.stringify(lock));
if (lock.ok) { try { await runConductorNode('place', deps); await nodeWrite(deps); nodeVerify(deps); await runConductorNode('place', deps); } finally { releaseLock(deps); } }
