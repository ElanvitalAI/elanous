import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteGraphMemoryPort, readNodeMemory } from '../../../graph-runner/memory-scopes.js';
import { createFleetPool, loadFleetPoolPolicy, type PoolEvent, type PoolNotification } from '../../../worker/fleet-pool.js';
import { createRememberL0Runner, rememberL0Envelope, type RememberBrainInput, type RememberL0Ports } from '../../../worker/subagent-remember-l0.js';
import { shippedVerbCatalog, standaloneVerbUnit } from '../../../graph-runner/verb-catalog.js';
import type { SimWorldScenario } from '../types.js';

type Scene = 'happy' | 'write-request' | 'quota';
export async function exerciseRememberL0(scene: Scene) {
  const root = mkdtempSync(join(tmpdir(), 'remember-l0-'));
  try {
    const tenant = 'synthetic-member';
    const memory = { tenant, port: createSqliteGraphMemoryPort({ root,
      identity: { memberId: tenant, universe: 'test', provenance: 'sim' } }) };
    const calls: { brain: string; input: RememberBrainInput }[] = [];
    const events: Parameters<RememberL0Ports['event']>[0][] = [];
    const notifications: PoolNotification[] = [];
    const placementEvents: PoolEvent[] = [];
    const stored = new Map<string, string>();
    let finish!: () => void;
    const delivered = new Promise<void>(resolve => { finish = resolve; });
    const policy = loadFleetPoolPolicy();
    const reservation = Math.max(policy.bodies['in-process'].rssMb, policy.subagentMemory.missingRssMb.L0);
    const availableRamMb = Math.floor(reservation / (1 - policy.subagentMemory.headroomRatio)) + 1;
    const runId = `synthetic-remember-${scene}`;
    const runner = createRememberL0Runner({ stateRoot: root, memory, event: row => { events.push(row); },
      brains: () => ['first', 'second', 'exhausted'].map((id, i) => ({ id,
        pace: () => id === 'exhausted' ? 0 : 2 - i,
        async run(input: RememberBrainInput) {
          calls.push({ brain: id, input });
          if (scene === 'quota' && id === 'first') return { kind: 'quota' as const };
          if (scene === 'write-request') await input.dispatchTool('Write');
          return { kind: 'done' as const, text: 'Keep the validated release evidence.',
            brain: { provider: 'synthetic-provider', model: 'synthetic-model' } };
        },
      })),
    });
    const pool = createFleetPool({ captain: 'synthetic-organ', policy, ports: {
      now: () => 0, account: () => ({ concurrency: null, factor: 1 }),
      event: event => { placementEvents.push(event); },
      bodies: () => [{ id: 'synthetic-subagent', host: 'synthetic-host', kind: 'in-process', universe: 'test', online: true,
        ramTotalMb: policy.osReserveMb + availableRamMb, ramFreeMb: availableRamMb }],
      store: (key, value) => { stored.set(key, value); return `memory://${key}`; }, run: runner,
    }, deliver: note => { notifications.push(note); finish(); } });
    const launch = pool.launch(rememberL0Envelope({ taskId: runId, description: 'Remember supplied evidence',
      prompt: 'Retain the validated release evidence.', payer: null, universe: 'test' }, 'release-evidence'));
    if (!launch.accepted) throw new Error(launch.reason);
    if (launch.placement.kind !== 'run') throw new Error(`Remember was not placed: ${launch.placement.reason}; ${JSON.stringify(placementEvents)}`);
    await delivered;
    const note = notifications[0]!;
    const receipt = JSON.parse([...stored.values()].find(value => value.includes('"verb":"remember"')) ?? '{}');
    const rows = await readNodeMemory(memory, 'verb-remember', runId);
    return { runId, note, receipt, rows, events, placementEvents, notifications, snapshot: pool.snapshot(),
      calls: calls.map(c => ({ brain: c.brain, runId: c.input.runId, tools: c.input.tools,
        workspaceAbsent: !('cwd' in c.input) && !('workspace' in c.input) && !('stateRoot' in c.input) })) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['happy', 'write-request', 'quota'] as const).map(scene => ({
  id: `GOAL-SUBAGENT-VERB-REMEMBER-L0-${scene.toUpperCase()}`,
  title: `Remember at L0 through fleet-pool: ${scene}`,
  async run(ctx) {
    const r = await exerciseRememberL0(scene);
    ctx.recorder.event('remember-l0', r);
    const { catalog } = shippedVerbCatalog();
    const graphId = catalog && standaloneVerbUnit(catalog, 'remember')?.call.split('@')[0];
    const refused = r.events.filter(e => e.kind === 'over-reach');
    const ok = r.rows.length === 1 && r.rows[0]?.key === 'release-evidence'
      && r.rows[0]?.text === 'Keep the validated release evidence.' && r.rows[0]?.scope === 'instance'
      && r.receipt.verb === 'remember' && r.receipt.graphId === graphId && r.receipt.runId === r.runId
      && r.receipt.node === 'remember' && r.receipt.body?.kind === 'subagent'
      && r.receipt.actualBrain?.provider === 'synthetic-provider' && r.receipt.actualBrain?.model === 'synthetic-model'
      && r.receipt.evidence?.handler === 'ta-remember' && r.receipt.evidence?.isolation === 'L0'
      && r.receipt.evidence?.workspace === null && r.receipt.evidence?.writeTools === 0
      && r.receipt.evidence?.portMemory?.writes?.length === 1
      && r.receipt.evidence?.overReach === (scene === 'write-request' ? 1 : 0)
      && refused.length === (scene === 'write-request' ? 1 : 0)
      && refused.every(e => e.runId === r.runId && e.line.startsWith('Refused:') && !e.line.includes('\n'))
      && r.events.filter(e => e.kind === 'rotation').length === (scene === 'quota' ? 1 : 0)
      && r.calls.map(c => c.brain).join(',') === (scene === 'quota' ? 'first,second' : 'first')
      && r.calls.every(c => c.runId === r.runId && c.tools.length === 0 && c.workspaceAbsent)
      && r.placementEvents.some(e => e.kind === 'placed' && e.memory?.level === 'L0' && e.memory.admitted)
      && r.notifications.length === 1 && r.note.ok && r.note.taskId === r.runId && r.note.body === 'in-process'
      && r.note.ref !== null && r.note.attempts === 1 && r.snapshot.failed === 0 && r.snapshot.live === 0;
    return ok ? { ok: true } : { ok: false, reason: 'L0 remember contract', diff: JSON.stringify(r) };
  },
}));
