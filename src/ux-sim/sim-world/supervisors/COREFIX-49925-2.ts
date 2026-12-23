import { spawn } from 'node:child_process';
import { testFakeLlmFencesInjectedProvider } from '../../fake-llm.js';
import { AgentRegistry } from '../../../agent/registry.js';
import type { ContentBlock, LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { createWatchL0Runner, launchWatchL0, type WatchBrain, type WatchL0Ports } from '../../../kit/elan-organ/watch-l0.js';
import { createFleetPool, loadFleetPoolPolicy, type PoolNotification } from '../../../worker/fleet-pool.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const REFUSAL_TEXT = 'Refused: L0 watch permits observation only (over-reach).';

export async function runCorefix49925SynthesisRefusal(ctx: SimWorldScenarioContext) {
  const registry = new AgentRegistry();
  const rows: Parameters<WatchL0Ports['row']>[0][] = [];
  const notes: PoolNotification[] = [];
  const stored = new Map<string, string>();
  let reads = 0;
  let synthesisToolResults: Array<{ id: string; content: string; isError: boolean }> = [];

  const tool = (id: string, name: string, args: Record<string, unknown>): LLMStreamEvent => ({
    type: 'tool_call',
    id,
    name,
    args,
  });

  let turn = 0;
  const provider: LLMProvider = {
    name: 'fixture',
    defaultModel: 'fixture',
    available: () => true,
    async *chat() {},
    async *streamChat(messages) {
      const round = turn++;
      // Turns 0..7: observe so watch has a valid observation and reaches the synthesis window (turn 8 >= 10 - 2).
      if (round < 8) {
        yield tool(`obs-${round}`, 'WatchObserve', {});
        return;
      }
      // Turn 8 (inSynthesisPhase -> rejectsWholeBatch): emit a batch of forbidden write calls.
      if (round === 8) {
        yield tool('write-1', 'Write', { file_path: '/must-not-exist/synth.txt', content: 'forbidden' });
        yield tool('edit-1', 'Edit', { file_path: '/must-not-exist/synth-edit.txt', old_string: 'a', new_string: 'b' });
        return;
      }
      // Turn 9: inspect the tool_result blocks produced by the synthesis-phase batch rejection.
      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      if (lastUser && Array.isArray(lastUser.content)) {
        synthesisToolResults = (lastUser.content as ContentBlock[])
          .filter((b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result')
          .map(b => ({
            id: b.tool_use_id,
            content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content),
            isError: Boolean((b as { isError?: boolean }).isError),
          }));
      }
      yield { type: 'text', delta: 'Observation complete.' };
    },
  };

  const brains: WatchBrain[] = [
    { id: 'synthesis-brain', options: { provider, maxTurns: 10 }, pace: () => 1 },
  ];

  const run = createWatchL0Runner({
    registry,
    brains: () => brains,
    row: row => { rows.push(row); },
    observe: async () => {
      reads++;
      return watchUnitOutput(
        { context: { condition: { kind: 'json-field', path: 'fixture-ledger', field: 'status', equals: 'ready' } } },
        { ...defaultConditionProbes(), readJson: () => ({ status: 'ready' }) },
      );
    },
  });

  let complete!: () => void;
  const completed = new Promise<void>(resolve => { complete = resolve; });
  const policy = loadFleetPoolPolicy();
  const pool = createFleetPool({
    captain: 'fixture',
    policy,
    deliver: n => { notes.push(n); complete(); },
    ports: {
      now: () => 0,
      account: () => ({ concurrency: null, factor: 1 }),
      bodies: () => [{
        id: 'fixture-body',
        kind: 'in-process',
        host: 'fixture-host',
        universe: 'test',
        online: true,
        ramTotalMb: policy.osReserveMb + Math.ceil(Math.max(policy.bodies['in-process'].rssMb, policy.subagentMemory.missingRssMb.L0) / (1 - policy.subagentMemory.headroomRatio)),
        ramFreeMb: Math.ceil(Math.max(policy.bodies['in-process'].rssMb, policy.subagentMemory.missingRssMb.L0) / (1 - policy.subagentMemory.headroomRatio)),
        cpus: policy.bodies['in-process'].cpu,
        load1: 0,
      }],
      store: (key, value) => { stored.set(key, value); return key; },
      run: (env, body, attempt) => run(env, body, attempt),
    },
  });

  const launch = launchWatchL0(pool, {
    taskId: ctx.scenarioId,
    description: 'Observe fixture readiness through synthesis phase',
    prompt: 'Observe the assigned condition.',
    payer: null,
    universe: 'test',
  });
  if (!launch.accepted) return { ok: false as const, diff: JSON.stringify(launch) };
  await completed;

  const output = notes[0]?.ref ? stored.get(notes[0].ref!) : undefined;
  const receipt = output?.startsWith('{') ? JSON.parse(output) : null;
  const refused = rows.filter(r => r.kind === 'over-reach');
  const writeResult = synthesisToolResults.find(r => r.id === 'write-1');
  const editResult = synthesisToolResults.find(r => r.id === 'edit-1');

  const result = {
    notes,
    reads,
    refusedCount: refused.length,
    overReach: receipt?.evidence?.overReach ?? null,
    writeResult,
    editResult,
  };
  ctx.recorder.event('corefix-49925-2', result);

  const ok = notes.length === 1
    && notes[0]?.ok === true
    && reads === 1
    && refused.length === 2
    && receipt?.evidence?.overReach === 2
    && writeResult?.content.includes(REFUSAL_TEXT) === true
    && writeResult?.isError === false
    && editResult?.content.includes(REFUSAL_TEXT) === true
    && editResult?.isError === false;

  return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify(result) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-49925-2',
    title: 'Synthesis-phase batch rejection still counts refuseToolCall over-reach and returns non-error refusal',
    run: ctx => runScene(ctx),
  },
];

async function runScene(ctx: SimWorldScenarioContext) {
  if (!testFakeLlmFencesInjectedProvider()) return runCorefix49925SynthesisRefusal(ctx);
  const script = `import { runCorefix49925SynthesisRefusal } from ${JSON.stringify(import.meta.path)};
    const context = JSON.parse(process.argv[1]);
    const events = [];
    const result = await runCorefix49925SynthesisRefusal({ ...context, recorder: { event: (name, data) => events.push([name, data]) } });
    console.log(JSON.stringify({ result, events }));`;
  const child = spawn(process.execPath, ['-e', script, JSON.stringify({
    world: ctx.world,
    scenarioId: ctx.scenarioId,
    seed: ctx.seed,
    engine: ctx.engine,
    universeRoot: ctx.universeRoot,
  })], {
    env: { ...process.env, ELANOUS_LLM_MODE: 'real' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout?.on('data', chunk => { out += chunk; });
  child.stderr?.on('data', chunk => { err += chunk; });
  const code = await new Promise<number | null>(resolve => child.on('close', resolve));
  if (code !== 0) return { ok: false as const, diff: `child exited ${code}: ${err || out}` };
  const parsed = JSON.parse(out.trim().split('\n').pop() ?? '{}');
  for (const [name, data] of parsed.events ?? []) ctx.recorder.event(name, data);
  return parsed.result ?? { ok: false as const, diff: 'missing child result' };
}
