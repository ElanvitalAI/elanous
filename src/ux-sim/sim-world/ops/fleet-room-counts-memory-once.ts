import { createFleetPool, loadFleetPoolPolicy, type BodyFact, type BodyKind, type PoolEvent, type TaskResult } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

// Independent, explicit MiB fixture: each task consumes 600; the OS keeps 1000.
const base = loadFleetPoolPolicy();
const policy = { ...base, osReserveMb: 1000,
  bodies: { ...base.bodies, 'in-process': { rssMb: 600, cpu: 0.25 }, 'hetero-cli': { rssMb: 600, cpu: 1 } },
  subagentMemory: { ...base.subagentMemory, headroomRatio: 0, missingRssMb: { L0: 600, L1: 600, L2a: 600, L2b: 600, L3: 600 } } };

function check(label: string, actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, observed ${actual}`);
}
function exercise(kind: Extract<BodyKind, 'in-process' | 'hetero-cli'>, total: number, initial: number, stranger: number, expected: number) {
  let free = initial;
  const runs: string[] = [];
  const events: PoolEvent[] = [];
  const pool = createFleetPool({ captain: 'memory-once-test', policy, deliver() {}, ports: {
    now: () => 1000, account: () => ({ concurrency: null, factor: 1 }), store: key => key,
    bodies: (): BodyFact[] => [{ id: 'body', host: 'server', kind, universe: 'test', online: true,
      ramTotalMb: total, ramFreeMb: free, ...(kind === 'hetero-cli' ? { cli: 'codex' as const, payer: 'codex' } : {}) }],
    event: event => events.push(event),
    run: (env) => { runs.push(env.taskId); free -= 600; return new Promise<TaskResult>(() => {}); },
  } });
  try {
    const outcomes: string[] = [];
    for (let i = 0; i < 4; i++) {
      if (i === 1) free -= stranger;
      const answer = pool.launch({ taskId: `task-${i}`, description: 'memory fixture', prompt: '', universe: 'test', payer: null, bodies: [kind], shape: 'light' });
      outcomes.push(answer.accepted ? answer.placement.kind : 'rejected');
    }
    check(`${kind} total ${total} initial free ${initial} stranger ${stranger}: tasks placed`, runs.length, expected);
    check(`${kind} actual launch placements`, outcomes.join(','), [...Array(expected).fill('run'), ...Array(4 - expected).fill('wait')].join(','));
    check(`${kind} real run callback count`, events.filter(e => e.kind === 'placed').length, expected);
    check(`${kind} test universe live leases`, pool.snapshot().leases.filter(l => l.host === 'server' && l.body === 'body').length, expected);
  } finally { pool.cancel('scene complete'); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-ROOM-COUNTS-MEMORY-ONCE',
  title: 'Running tasks use their host memory only once',
  async run(ctx) {
    for (const kind of ['in-process', 'hetero-cli'] as const) {
      exercise(kind, 2800, 1800, 0, 3); // C1 and U1: launch → placement → run, test universe.
      exercise(kind, 2800, 1800, 600, 2); // E1: stranger consumes one task's memory.
      exercise(kind, 1500, 1500, 0, 0); // reserve leaves only 500 MiB.
    }
    ctx.recorder.event('fleet.memory-once', { entry: 'FleetPool.launch', universe: 'test' });
    return { ok: true };
  },
}];
