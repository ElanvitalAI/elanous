// Synthetic brain events at the real fleet-pool launch/run door. No workspace or model network calls.
import { createFleetPool, loadFleetPoolPolicy, type PoolNotification } from '../../../worker/fleet-pool.js';
import { createDecideL0Runner, decideL0Envelope, type L0Brain, type L0BrainInput,
  type L0DecisionRow, type L0Refusal } from '../../../worker/subagent-decide-l0.js';
import type { SimWorldScenario } from '../types.js';

export type Scene = 'happy' | 'write-request' | 'quota';
export async function exerciseDecideL0(scene: Scene) {
  const rows: L0DecisionRow[] = [];
  const refusals: L0Refusal[] = [];
  const calls: { brain: string; input: L0BrainInput }[] = [];
  const store = new Map<string, string>();
  const notifications: PoolNotification[] = [];
  const policy = loadFleetPoolPolicy();
  const l0NeedMb = Math.max(policy.bodies['in-process'].rssMb, policy.subagentMemory.missingRssMb.L0);
  const hostFreeMb = Math.ceil(l0NeedMb / (1 - policy.subagentMemory.headroomRatio)) + 1;
  let finish!: () => void;
  const delivered = new Promise<void>(resolve => { finish = resolve; });
  const brains: L0Brain[] = ['first', 'second', 'unavailable'].map((id, i) => ({
    id, pace: () => id === 'unavailable' ? 0 : 2 - i,
    async run(input) {
      calls.push({ brain: id, input });
      if (scene === 'quota' && id === 'first') return { kind: 'quota' };
      if (scene === 'write-request') await input.dispatchTool('Write');
      return { kind: 'done', decision: { choice: 'wait', why: 'The supplied evidence is incomplete.' } };
    },
  }));
  const pool = createFleetPool({ captain: 'synthetic-organ', policy,
    ports: {
      now: () => 0,
      bodies: () => [{ id: 'synthetic-subagent', host: 'synthetic-host', kind: 'in-process',
        universe: 'test', online: true, ramTotalMb: policy.osReserveMb + hostFreeMb,
        ramFreeMb: hostFreeMb }],
      account: () => ({ concurrency: null, factor: 1 }),
      store: (key, value) => { store.set(key, value); return `mem://${key}`; },
      run: createDecideL0Runner({ brains: () => brains,
        decision: async row => { rows.push(row); return `decision://${row.runId}`; },
        refused: row => { refusals.push(row); } }),
    },
    deliver: note => { notifications.push(note); finish(); },
  });
  const launch = pool.launch(decideL0Envelope({ taskId: `synthetic-decide-${scene}`, description: 'Choose from supplied evidence',
    prompt: 'Release or wait?', payer: null, universe: 'test' },
  { options: [{ key: 'release', requires: ['evidence'] }, { key: 'wait', requires: [] }] }));
  if (!launch.accepted) throw new Error(launch.reason);
  if (launch.placement.kind !== 'run') throw new Error('Synthetic decide was not placed');
  await delivered;
  const receipt = notifications[0]!;
  const output = [...store.values()].find(value => value.includes('decision://'));
  return { rows, refusals, calls, receipt, output, notifications, snapshot: pool.snapshot() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['happy', 'write-request', 'quota'] as const).map(scene => ({
  id: `GOAL-SUBAGENT-VERB-DECIDE-L0-${scene.toUpperCase()}`,
  title: `L0 decide via fleet-pool: ${scene}`,
  async run(ctx) {
    const result = await exerciseDecideL0(scene);
    const { rows, refusals, calls, receipt, output, notifications, snapshot } = result;
    const observed = { rows, refusals, calls: calls.map(c => ({ brain: c.brain, tools: c.input.tools,
      runId: c.input.runId, workspaceAbsent: !('cwd' in c.input) && !('workspace' in c.input) })), receipt };
    ctx.recorder.event('decide-l0', observed);
    const expectedBrains = scene === 'quota' ? ['first', 'second'] : ['first'];
    const ok = rows.length === 1 && rows[0]?.choice === 'wait' && rows[0]?.why === 'The supplied evidence is incomplete.'
      && rows[0]?.isolation === 'L0' && rows[0]?.options.map(o => o.key).join(',') === 'release,wait'
      && rows[0]?.overReach === (scene === 'write-request' ? 1 : 0)
      && refusals.length === (scene === 'write-request' ? 1 : 0)
      && refusals.every(r => r.kind === 'over-reach' && r.runId === receipt.taskId && !r.line.includes('\n') && r.line.startsWith('Refused:'))
      && calls.map(c => c.brain).join(',') === expectedBrains.join(',')
      && observed.calls.every(c => c.tools.length === 0 && c.workspaceAbsent && c.runId === receipt.taskId)
      && notifications.length === 1 && receipt.ok && receipt.body === 'in-process' && !('workspace' in receipt)
      && receipt.ref !== null && receipt.attempts === 1 && snapshot.failed === 0 && snapshot.live === 0
      && !!output?.includes('decision://');
    return ok ? { ok: true } : { ok: false, reason: 'L0 decide contract', diff: JSON.stringify(observed) };
  },
}));
