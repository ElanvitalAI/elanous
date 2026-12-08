// Synthetic bodies and a restarted notification consumer, driven by the production graph scheduler.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSubagentFanOutRegistry, type SubagentFanOutPorts } from '../../../graph-runner/capability-providers/subagent-fan-out.js';
import { HostOfflineError, loadSubagentScaleOutPolicy, localSubagentCeiling, placeSubagent, type LaunchAnswer, type OverflowHost, type SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import { TaskNotificationQueue, renderTaskNotificationsXml } from '../../../agent/task-notification.js';
import { appendSubagentKpi, foldSubagentKpi, readSubagentKpi } from '../../../worker/subagent-kpi.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const hosts: readonly OverflowHost[] = [
  { name: 'sim-remote', target: 'child-harness', online: true, freeSlots: 1 },
  { name: 'sim-pod', target: 'pod', online: true, freeSlots: 1 },
  { name: 'sim-restarting-pod', target: 'pod', online: true, freeSlots: 1 },
];
const items = Array.from({ length: 16 }, (_, i) => `topic-${i + 1}`);

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadSubagentScaleOutPolicy();
  const pool = loadFleetPoolPolicy();
  const ram = localSubagentCeiling({ totalRamMb: 8192, freeRamMb: 1760, cpus: 8 }, pool);
  const cpu = localSubagentCeiling({ totalRamMb: 8192, freeRamMb: 3500, cpus: 4, load1: 1.25 }, pool);
  const nested = placeSubagent({
    envelope: { taskId: 'nested', description: 'nested', prompt: 'nested', subagentType: 'general-purpose', depth: 1 },
    localLive: 0, localCeiling: ram.ceiling, tried: [], remoteLive: 0, remoteDispatched: 0, policy, hosts,
  });
  ctx.recorder.event('policy', { ram, cpu, nested });
  if (ram.ceiling !== 11 || ram.limitedBy !== 'ram' || cpu.ceiling !== 11 || cpu.limitedBy !== 'cpu' || nested.kind !== 'refused')
    return { ok: false, reason: 'YAML host sizing or recursion refusal mismatch', diff: JSON.stringify({ ram, cpu, nested }) };

  const admitted = new Map<string, { envelope: SubagentEnvelope; answer: LaunchAnswer }>();
  const calls: { envelope: SubagentEnvelope; body: string }[] = [];
  const session = 'sim-session';
  const results = join(ctx.universeRoot, 'results');
  const receipt = join(ctx.universeRoot, 'notifications.json');
  const ledger = join(ctx.universeRoot, 'kpi.jsonl');
  const openQueue = () => new TaskNotificationQueue(results, 10_000_000, receipt);
  let queue = openQueue();
  let clock = 1000;
  let releaseFirst!: () => void;
  let releaseRest!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const rest = new Promise<void>(resolve => { releaseRest = resolve; });
  let restored: boolean | undefined;
  const observations: { saturated?: ReturnType<typeof kpi> } = {};
  const kpi = () => foldSubagentKpi(readSubagentKpi(ledger), clock, policy.kpiWindowMin, policy.kpiStaleMin)[0];
  const recordKpi = (record: Parameters<typeof appendSubagentKpi>[1]) => appendSubagentKpi(ledger, record, policy.kpiLedgerMaxLines);
  const started = new Set<string>();
  const start = (envelope: SubagentEnvelope, body: string) => {
    calls.push({ envelope, body });
    if (!started.has(envelope.taskId)) {
      started.add(envelope.taskId);
      recordKpi({ at: clock, ev: 'start', session, taskId: envelope.taskId, where: body });
    }
    ctx.recorder.event('dispatch', { envelope, body });
  };
  const ports: SubagentFanOutPorts = {
    policy, localCeiling: ram.ceiling, hosts: () => hosts, now: () => clock,
    runLocal: async envelope => {
      start(envelope, 'local');
      await (envelope.prompt === 'summarize topic-1' ? first : rest);
      return { ok: true, output: `answer ${envelope.prompt}` };
    },
    runRemote: async (envelope, host, target) => {
      start(envelope, host);
      await rest;
      if (host === hosts[2]?.name) {
        ctx.recorder.event('worker-restart', { taskId: envelope.taskId, host, state: 'interrupted' });
        throw new HostOfflineError(host);
      }
      if (envelope.prompt === 'summarize topic-12' || envelope.prompt === 'summarize topic-13')
        throw new Error(`${target} dispatch write failed`);
      return { ok: true, output: `answer ${envelope.prompt}` };
    },
    onAdmission: (envelope, answer) => {
      admitted.set(envelope.taskId, { envelope, answer });
      ctx.recorder.event('admission', { envelope, answer });
      if (admitted.size === items.length) {
        observations.saturated = kpi();
        ctx.recorder.event('saturated', { kpi: observations.saturated, running: calls.map(c => c.envelope.taskId) });
        clock += 1000;
        releaseFirst();
      }
    },
    onCompletion: note => {
      recordKpi({ at: ++clock, ev: 'end', session, taskId: note.taskId, where: note.ranOn, ok: note.ok });
      queue.enqueue({
        taskId: note.taskId, parentSessionId: session, agentName: 'subagent',
        state: note.ok ? 'done' : 'error', output: note.output, truncated: false,
        ...(!note.ok ? { errorMessage: note.output } : {}), durationMs: 1000, finishedAt: note.at,
      });
      ctx.recorder.event('completion', { ...note });
      if (restored === undefined) {
        queue = openQueue();
        restored = queue.has(note.taskId);
        ctx.recorder.event('consumer-restart', {
          restored, completed: note.taskId, kpi: kpi(),
          running: calls.filter(c => c.envelope.taskId !== note.taskId).map(c => c.envelope.taskId),
          waiting: [...admitted.keys()].filter(id => !calls.some(c => c.envelope.taskId === id)),
        });
        clock += 1000;
        releaseRest();
      }
    },
  };

  const path = join(ctx.universeRoot, 'graph.yaml');
  writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
  writeFileSync(path, [
    'graph_id: subagent-scene', 'version: 1', 'entry_node: research', 'terminal_nodes: [done, failed]', 'nodes:',
    '  - node_id: research', '    kind: capability', '    recipe: none', '    requires: subagent.fan-out@1', '    max_visits: 1',
    `    input: ${JSON.stringify({ items, prompt: 'summarize {item}' })}`,
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:', '  - { from: research, on: outcome, map: { done: done, partial: done, failed: failed } }', '',
  ].join('\n'));
  ctx.recorder.step('graph-fan-out');
  const graph = await runGraph(path, {
    input: {}, quiet: true, deps: { root: join(ctx.universeRoot, 'state'), capabilityProviders: createSubagentFanOutRegistry(() => ports) },
  });
  const output = graph.nodes[0]?.output;
  const result = typeof output === 'string' ? JSON.parse(output).result : undefined;
  const placement = [...admitted.values()].map(({ answer }) => answer.accepted ? answer.placement.kind : 'refused');
  const notices = queue.drainForParentSession(session);
  const xml = renderTaskNotificationsXml(notices);
  const finalKpi = kpi();
  const { saturated } = observations;
  ctx.recorder.event('graph-result', { status: graph.status, result });
  ctx.recorder.event('delivery-kpi', { xml, kpi: finalKpi });
  if (placement.join(',') !== [...Array(11).fill('local'), 'remote', 'remote', 'remote', 'queue', 'queue'].join(',')
    || saturated?.concurrent !== 14 || calls.length !== items.length + 1 || new Set(calls.map(c => c.envelope.taskId)).size !== items.length
    || calls.some(c => JSON.stringify(c.envelope) !== JSON.stringify(admitted.get(c.envelope.taskId)?.envelope))
    || calls[11]?.body !== hosts[0]?.name || calls[12]?.body !== hosts[1]?.name || calls[13]?.body !== hosts[2]?.name
    || !calls.slice(14).some(c => c.envelope.taskId === calls[13]?.envelope.taskId && c.body !== hosts[2]?.name))
    return { ok: false, reason: 'admission, overflow envelope or queue progression mismatch', diff: JSON.stringify({ placement, saturated, calls }) };

  if (graph.status !== 'done' || result?.delivered !== 14 || result?.failed !== 2 || result?.items?.length !== items.length
    || notices.length !== items.length || new Set(notices.map(n => n.taskId)).size !== items.length
    || (xml.match(/<task-notification>/g) ?? []).length !== 1 || restored !== true
    || !result.items.every((row: { taskId: string; output: string; item: string; ok: boolean }, i: number) => {
      const notice = notices.find(n => n.taskId === row.taskId);
      const expected = i === 11 ? 'child-harness dispatch write failed' : i === 12 ? 'pod dispatch write failed' : null;
      return row.item === items[i] && admitted.has(row.taskId) && xml.includes(`id="${row.taskId}"`)
        && notice?.output === row.output && row.ok === !expected && notice.state === (expected ? 'error' : 'done')
        && (expected ? row.output.endsWith(expected) : row.output === `answer summarize ${items[i]}`);
    }) || finalKpi?.peakConcurrent !== 14 || finalKpi.outputsPerHour !== 14 || finalKpi.concurrent !== 0)
    return { ok: false, reason: 'graph result, restored notification fan-in or KPI mismatch', diff: JSON.stringify({ status: graph.status, result, restored, finalKpi, xml }) };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-SCALE-OUT',
  title: 'Graph fan-out drains local and overflow work through one durable result queue',
  run,
}];
