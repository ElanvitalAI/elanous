// Child fixture: enter the actual graph actor step then die before the report step.
import { runUpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';

const root = process.argv[2]!;
const policy = loadRailPolicy().policy!;
const io = { stateRoot: root, policy, host: 'host-a' };
const now = new Date('2026-12-23T12:00:00Z');
const result = await runUpdateAllStep('actor', {
  wave: fileWaveIo(root), now: () => now, runId: 'crashed-run', input: { launch: 'cli', actor: 'sim' },
  liveActor: () => null,
  rail: { open: actor => openRequest(io, { kind: 'update-all', door: 'sim', actor }, now), close: () => {} },
  deps: () => { throw new Error('unexpected work'); }, incidents: null,
});
if (result.outcome !== 'ok') throw new Error(result.detail);
process.kill(process.pid, 'SIGKILL');
