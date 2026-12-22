import { spawn } from 'node:child_process';
import { testFakeLlmFencesInjectedProvider } from '../../fake-llm.js';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { createWatchL0Runner, launchWatchL0, type WatchBrain, type WatchL0Ports } from '../../../kit/elan-organ/watch-l0.js';
import { createFleetPool, loadFleetPoolPolicy, type PoolNotification } from '../../../worker/fleet-pool.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export async function watchScene(ctx: SimWorldScenarioContext, edge: 'happy' | 'write' | 'quota' | 'missing' | 'ledger') {
  const registry = new AgentRegistry();
  const rows: Parameters<WatchL0Ports['row']>[0][] = [];
  const notes: PoolNotification[] = [];
  const stored = new Map<string, string>();
  const offered: string[][] = [];
  const bodyIds: string[] = [];
  let pace = 1;
  let reads = 0;
  const tool = (name: string): LLMStreamEvent => ({ type: 'tool_call', id: name, name, args: {} });
  function provider(exhaust: boolean): LLMProvider {
    let turn = 0;
    return {
      name: 'fixture', defaultModel: 'fixture', available: () => true,
      async *chat() {},
      async *streamChat(_messages, options) {
        offered.push((options?.tools ?? []).map(t => t.name));
        if (exhaust) { pace = 0; throw new Error('Synthetic brain quota exhausted'); }
        const round = turn++;
        if (edge === 'write' && round === 0) { yield tool('Write'); return; }
        if (edge !== 'missing' && round === (edge === 'write' ? 1 : 0)) { yield tool('WatchObserve'); return; }
        yield { type: 'text', delta: 'Observation complete.' };
      },
    };
  }
  const brains: WatchBrain[] = [
    { id: 'first', options: { provider: provider(edge === 'quota') }, pace: () => pace },
    { id: 'next', options: { provider: provider(false) }, pace: () => 1 },
  ];
  const run = createWatchL0Runner({ registry, brains: () => brains, row: row => { rows.push(row); },
    observe: async () => {
      reads++;
      return watchUnitOutput({ context: { condition: { kind: 'json-field', path: 'fixture-ledger', field: 'status', equals: 'ready' } } },
        { ...defaultConditionProbes(), readJson: () => {
          if (edge === 'ledger') throw new Error('Synthetic unreadable ledger');
          return { status: 'ready' };
        } });
    },
  });
  let complete!: () => void;
  const completed = new Promise<void>(resolve => { complete = resolve; });
  const policy = loadFleetPoolPolicy();
  const pool = createFleetPool({ captain: 'fixture', policy, deliver: n => { notes.push(n); complete(); }, ports: {
    now: () => 0, account: () => ({ concurrency: null, factor: 1 }),
    bodies: () => [{ id: 'fixture-body', kind: 'in-process', host: 'fixture-host', universe: 'test', online: true,
      // Room for one subagent under main's memory admission (reservation = max(in-process RSS, unmeasured L0) + headroom).
      ramTotalMb: policy.osReserveMb + Math.ceil(Math.max(policy.bodies['in-process'].rssMb, policy.subagentMemory.missingRssMb.L0) / (1 - policy.subagentMemory.headroomRatio)),
      ramFreeMb: Math.ceil(Math.max(policy.bodies['in-process'].rssMb, policy.subagentMemory.missingRssMb.L0) / (1 - policy.subagentMemory.headroomRatio)),
      cpus: policy.bodies['in-process'].cpu, load1: 0 }],
    store: (key, value) => { stored.set(key, value); return key; },
    run: (env, body, attempt) => { bodyIds.push(body.id); return run(env, body, attempt); },
  } });
  const launch = launchWatchL0(pool, { taskId: ctx.scenarioId, description: 'Observe fixture readiness', prompt: 'Observe the assigned condition.',
    payer: null, universe: 'test' });
  if (!launch.accepted) return { ok: false as const, diff: JSON.stringify(launch) };
  await completed;
  const output = notes[0]?.ref ? stored.get(notes[0].ref!) : undefined;
  const receipt = output?.startsWith('{') ? JSON.parse(output) : null;
  const tasks = registry.list();
  const snapshot = pool.snapshot();
  const result = { notes, receipt, rows, reads, offered, bodyIds,
    agents: tasks.map(t => ({ cwd: t.cwd, correlationId: t.correlationId, state: t.state })), failed: snapshot.failed };
  ctx.recorder.event('watch-l0', result);
  const expectedFailure = edge === 'missing' || edge === 'ledger';
  const refused = rows.filter(r => r.kind === 'over-reach');
  const rotated = rows.filter(r => r.kind === 'rotation');
  const ok = notes.length === 1 && notes[0]?.ok === !expectedFailure && notes[0]?.taskId === ctx.scenarioId
    && notes[0]?.body === 'in-process' && !notes[0]?.workspace && snapshot.live === 0
    && tasks.every(t => !t.cwd && t.correlationId === ctx.scenarioId)
    && offered.length > 0 && offered.every(names => names.includes('WatchObserve') && names.every(name => ['WatchObserve', 'restore_tool_output_chunk'].includes(name)))
    && reads === (edge === 'missing' ? 0 : 1)
    && refused.length === (edge === 'write' ? 1 : 0) && rotated.length === (edge === 'quota' ? 1 : 0)
    && (edge !== 'write' || JSON.stringify(tasks.map(t => t.messages)).includes('Refused: L0 watch permits observation only (over-reach).'))
    && (expectedFailure || (receipt?.runId === ctx.scenarioId && receipt.body?.kind === 'subagent'
      && receipt.result?.met === true && receipt.evidence?.writeTools === 0 && receipt.evidence?.workspace === null
      && receipt.evidence?.isolationLevel === 'L0' && receipt.evidence?.overReach === refused.length));
  return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify(result) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-SUBAGENT-VERB-WATCH-L0-PROOF', 'happy', 'Watch uses the pool subagent port without a workspace'],
  ['WATCH-L0-WRITE-REFUSED', 'write', 'L2: a requested file write is over-reach and observation completes'],
  ['WATCH-L0-QUOTA-ROTATION', 'quota', 'L2: exhausted brain rotates by live pace with the same pool run id'],
  ['WATCH-L0-MISSING-OBSERVATION', 'missing', 'L2: a fluent answer without observation fails'],
  ['WATCH-L0-LEDGER-UNREADABLE', 'ledger', 'L2: an unreadable ledger cannot produce a successful watch'],
].map(([id, edge, title]) => ({ id: id!, title: title!, run: ctx => runScene(ctx, edge as Parameters<typeof watchScene>[1]) }));

// SimKit fences all provider injection. Keep that fence intact in the host; this isolated fixture process
// uses fake defaults and an explicitly injected network-free provider, as bun test does.
async function runScene(ctx: SimWorldScenarioContext, edge: Parameters<typeof watchScene>[1]) {
  if (!testFakeLlmFencesInjectedProvider()) return watchScene(ctx, edge);
  const script = `import { watchScene } from ${JSON.stringify(import.meta.path)};
    const context = JSON.parse(process.argv[1]);
    const events = [];
    const result = await watchScene({ ...context, recorder: { event: (name, data) => events.push([name, data]) } }, process.argv[2]);
    console.log(JSON.stringify({ result, events }));`;
  const child = spawn(process.execPath, ['-e', script, JSON.stringify({ scenarioId: ctx.scenarioId }), edge], {
    cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test', ELANOUS_TEST_FAKE_LLM: '1',
      ELANOUS_LLM_MODE: '', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '', ELANOUS_UX_SIM_RUN_ID: '', ELANOUS_SIM_UNIVERSE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', stderr = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  if (code !== 0) return { ok: false as const, diff: `Fixture process failed: ${stderr}` };
  const report = JSON.parse(output.trim().split('\n').at(-1)!);
  for (const [name, data] of report.events) ctx.recorder.event(name, data);
  return report.result;
}
