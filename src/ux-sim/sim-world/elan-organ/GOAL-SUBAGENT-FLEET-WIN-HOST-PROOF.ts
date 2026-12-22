import assert from 'node:assert/strict';
import { createFleetPool, loadFleetPoolPolicy, type PoolEvent, type PoolNotification } from '../../../worker/fleet-pool.js';
import { windowsSubagentPorts, type WindowsSubagentMember } from '../../../kit/elan-organ/windows-subagent.js';
import type { CapsuleRequirement } from '../../../worker/capsule-placement.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function exercise(ctx: SimWorldScenarioContext, edge?: 'cow' | 'path' | 'snapshot' | 'undeclared') {
  const member: WindowsSubagentMember = {
    // Synthetic RAM facts: main admits subagents only against measured host memory (SUBAGENT memory headroom).
    body: { id: 'fixture-member/subagent', host: 'fixture-member', universe: 'sim', online: true, freeSlots: 1, ramTotalMb: 65536, ramFreeMb: 65536 },
    platform: 'win32', subagent: true, readOnlySnapshot: edge !== 'snapshot', maxPathChars: 120,
  };
  const events: PoolEvent[] = [];
  const notes: PoolNotification[] = [];
  const received: string[] = [];
  const ports = windowsSubagentPorts({
    now: () => 1000,
    account: () => ({ concurrency: null, factor: 1 }),
    store: key => key,
    event: event => { events.push(event); ctx.recorder.event('placement', { ...event }); },
  }, {
    members: () => [member],
    async execute(env, body, attempt) {
      assert.equal(body.host, 'fixture-member');
      assert.equal(attempt.signal.aborted, false);
      attempt.heartbeat();
      received.push(env.capsule!.level);
      return { ok: true, output: `completed ${env.capsule!.level}` };
    },
  });
  const pool = createFleetPool({ captain: 'fixture-organ', policy: loadFleetPoolPolicy(), ports, deliver: note => notes.push(note) });
  const launch = (taskId: string, capsule?: CapsuleRequirement) => pool.launch({
    taskId, description: 'Synthetic Windows member goal', prompt: 'Inspect fixture', payer: null,
    universe: 'sim', shape: 'light', bodies: ['in-process'], capsule,
  });
  try {
    assert.deepEqual(ports.bodies()[0]?.capsule?.levels, edge === 'snapshot' ? ['L0'] : ['L0', 'L1']);
    if (!edge) {
      const zero = launch('fixture-l0', { level: 'L0', paths: [] });
      assert.equal(zero.accepted && zero.placement.kind, 'run');
      await pool.idle();
      const one = launch('fixture-l1', { level: 'L1', paths: ['C:\\fixture\\snapshot'] });
      assert.equal(one.accepted && one.placement.kind, 'run');
      await pool.idle();
      assert.deepEqual(received, ['L0', 'L1']);
      assert.deepEqual(notes.map(note => [note.ok, note.ranOn]), [[true, 'fixture-member'], [true, 'fixture-member']]);
    } else {
      const requirement: CapsuleRequirement | undefined = edge === 'undeclared' ? undefined : {
        level: edge === 'cow' ? 'L2b' : 'L1',
        // Deliberately one UTF-16 code unit above the advertised execution-host limit.
        paths: [edge === 'path' ? 'C:\\' + 'x'.repeat(member.maxPathChars - 2) : 'C:\\fixture\\snapshot'],
      };
      const answer = launch('fixture-refused', requirement);
      assert.equal(answer.accepted && answer.placement.kind, 'wait');
      assert.deepEqual(pool.snapshot().leases, []);
      assert.deepEqual(received, []);
      const reason = edge === 'cow' ? 'capsule isolation L2b unavailable'
        : edge === 'path' ? 'capsule path refused: empty or over limit'
        : edge === 'snapshot' ? 'capsule isolation L1 unavailable' : 'capsule isolation requirement missing';
      assert.ok(events.some(event => event.kind === 'refused' && event.reason === reason));
    }
    assert.deepEqual(pool.snapshot().leases, []);
    return { ok: true } as const;
  } finally { pool.cancel('fixture cleanup'); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-SUBAGENT-FLEET-WIN-HOST-PROOF', title: 'Windows subagent receives L0 and L1 while CoW and path requirements remain enforced', run: async ctx => {
    await exercise(ctx);
    await exercise(ctx, 'cow');
    return exercise(ctx, 'path');
  } },
  { id: 'SUBAGENT-FLEET-WIN-HOST-NO-COW', title: 'L2b without CoW is refused before a lease', run: ctx => exercise(ctx, 'cow') },
  { id: 'SUBAGENT-FLEET-WIN-HOST-LONG-PATH', title: 'Over-limit Windows path emits a refused row without a lease', run: ctx => exercise(ctx, 'path') },
  { id: 'SUBAGENT-FLEET-WIN-HOST-NO-SNAPSHOT', title: 'L1 requires read-only snapshot evidence', run: ctx => exercise(ctx, 'snapshot') },
  { id: 'SUBAGENT-FLEET-WIN-HOST-UNDECLARED', title: 'Missing isolation declaration cannot reach the Windows execution port', run: ctx => exercise(ctx, 'undeclared') },
];
