// Done-when 1: YAML policy sizes local slots by RAM and CPU, and rejects nested launches.
// Done-when 2: With local slots full, the same task envelope is placed on a child-harness or Pod; without a host it queues.
// Done-when 3: A real graph fan-out node runs 12 tasks on 11 local slots plus one remote slot, retaining task IDs and outputs.
// Done-when 4: Local and remote completions render in one task-notification; the session KPI reports concurrent work and hourly output.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSubagentFanOutRegistry, type SubagentFanOutPorts } from '../../../graph-runner/capability-providers/subagent-fan-out.js';
import { loadSubagentScaleOutPolicy, localSubagentCeiling, placeSubagent, type SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import { TaskNotificationQueue, renderTaskNotificationsXml } from '../../../agent/task-notification.js';
import { appendSubagentKpi, foldSubagentKpi, readSubagentKpi } from '../../../worker/subagent-kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-SCALE-OUT',
  title: 'Subagent fan-out scales across bodies with a common task result',
  async run(ctx) {
    const policy = loadSubagentScaleOutPolicy();
    const pool = loadFleetPoolPolicy();
    const policyFixture = { ...pool, osReserveMb: 100, bodies: { ...pool.bodies, 'in-process': { rssMb: 100, cpu: 1 } } };
    const ram = localSubagentCeiling({ totalRamMb: 1000, freeRamMb: 900, cpus: 20 }, policyFixture);
    const cpu = localSubagentCeiling({ totalRamMb: 3000, freeRamMb: 2000, cpus: 4, load1: 1 }, policyFixture);
    const env: SubagentEnvelope = { taskId: 'job-12', description: 'topic', prompt: 'summarize topic', subagentType: 'general-purpose', depth: 0 };
    const base = { envelope: env, localLive: 11, localCeiling: 11, tried: [], remoteLive: 0, remoteDispatched: 0, policy };
    const nested = placeSubagent({ ...base, envelope: { ...env, depth: 1 }, hosts: [] });
    ctx.recorder.event('policy', { ram, cpu, nested });
    if (ram.ceiling !== 9 || ram.limitedBy !== 'ram' || cpu.ceiling !== 3 || cpu.limitedBy !== 'cpu' || nested.kind !== 'refused')
      return { ok: false, reason: 'host sizing or recursion refusal mismatch', diff: JSON.stringify({ ram, cpu, nested }) };

    const child = placeSubagent({ ...base, hosts: [{ name: 'worker-a', target: 'child-harness', online: true, freeSlots: 1 }] });
    const pod = placeSubagent({ ...base, hosts: [{ name: 'pod-a', target: 'pod', online: true, freeSlots: 1 }] });
    const queued = placeSubagent({ ...base, hosts: [] });
    ctx.recorder.event('placement', { taskId: env.taskId, child, pod, queued });
    if (child.kind !== 'remote' || child.host !== 'worker-a' || child.target !== 'child-harness' || pod.kind !== 'remote' || pod.target !== 'pod' || queued.kind !== 'queue')
      return { ok: false, reason: 'overflow placement mismatch', diff: JSON.stringify({ child, pod, queued }) };

    const calls: { taskId: string; prompt: string; where: string }[] = [];
    const later = async (envelope: SubagentEnvelope, where: string) => {
      calls.push({ taskId: envelope.taskId, prompt: envelope.prompt, where });
      await new Promise(resolve => setTimeout(resolve, 10));
      return { ok: true, output: `answer ${envelope.prompt}` };
    };
    const ports: SubagentFanOutPorts = { localCeiling: 11, hosts: () => [{ name: 'worker-a', target: 'child-harness', online: true, freeSlots: 1 }], runLocal: e => later(e, 'local'), runRemote: (e, h) => later(e, h) };
    const path = join(ctx.universeRoot, 'graph.yaml');
    writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
    writeFileSync(path, [
      'graph_id: subagent-scene', 'version: 1', 'entry_node: research', 'terminal_nodes: [done, failed]', 'nodes:',
      '  - node_id: research', '    kind: capability', '    recipe: none', '    requires: subagent.fan-out@1', '    max_visits: 1',
      `    input: ${JSON.stringify({ items: Array.from({ length: 12 }, (_, i) => `topic-${i + 1}`), prompt: 'summarize {item}' })}`,
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:', '  - { from: research, on: outcome, map: { done: done, partial: failed, failed: failed } }', '',
    ].join('\n'));
    ctx.recorder.step('graph-fan-out');
    const graph = await runGraph(path, { input: {}, quiet: true, deps: { root: join(ctx.universeRoot, 'state'), capabilityProviders: createSubagentFanOutRegistry(() => ports) } });
    const node = graph.nodes[0];
    const result = typeof node?.output === 'string' ? JSON.parse(node.output).result : undefined;
    ctx.recorder.event('graph-result', { status: graph.status, result, calls });
    if (graph.status !== 'done' || result?.delivered !== 12 || result?.failed !== 0 || result?.peakConcurrent !== 12 || result?.byHost?.local !== 11 || result?.byHost?.['worker-a'] !== 1 || result?.items?.length !== 12 || new Set(calls.map(c => c.taskId)).size !== 12 || !result.items.every((r: { taskId: string; item: string; ok: boolean; output: string }) => r.ok && r.output === `answer summarize ${r.item}` && calls.some(c => c.taskId === r.taskId && c.prompt === `summarize ${r.item}`)))
      return { ok: false, reason: 'graph fan-out lost tasks or did not scale across bodies', diff: JSON.stringify({ status: graph.status, result, calls }) };

    // Exercise the production notification and KPI consumers with two observed graph completions.
    // This is a component seam, not proof that graph fan-out automatically sends notifications.
    const queue = new TaskNotificationQueue(join(ctx.universeRoot, 'results'));
    const ledger = join(ctx.universeRoot, 'kpi.jsonl');
    for (const [i, row] of [result.items[0], result.items[11]].entries()) {
      queue.enqueue({ taskId: row.taskId, agentName: 'worker', state: 'done', output: row.output, truncated: false, durationMs: 1000, finishedAt: 2000 });
      appendSubagentKpi(ledger, { at: 1000 + i, ev: 'start', session: 'session-a', taskId: row.taskId, where: row.ranOn }, 100);
      appendSubagentKpi(ledger, { at: 2000 + i, ev: 'end', session: 'session-a', taskId: row.taskId, where: row.ranOn, ok: true }, 100);
    }
    const notices = queue.drain();
    const xml = renderTaskNotificationsXml(notices);
    const kpi = foldSubagentKpi(readSubagentKpi(ledger), 3000, 60, 120)[0];
    ctx.recorder.event('delivery-kpi', { xml, kpi });
    if (notices.length !== 2 || (xml.match(/<task-notification>/g) ?? []).length !== 1 || !notices.every(n => xml.includes(`id="${n.taskId}"`) && xml.includes(n.output)) || kpi?.peakConcurrent !== 2 || kpi.outputsPerHour !== 2 || kpi.concurrent !== 0)
      return { ok: false, reason: 'notification fan-in or session KPI mismatch', diff: JSON.stringify({ xml, kpi }) };
    return { ok: true };
  },
}];
