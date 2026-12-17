import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createComputerUseCapabilityRegistry, createComputerUseProvider, type ComputerUseHost } from '../../../graph-runner/capability-providers/computer-use.js';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export function startsAfterCleanup(closedAt: number, nextAt: number) {
  return nextAt >= closedAt;
}

export function fakeBrain() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  /** Command lines the fake executor received, one delivery per admitted command. */
  const executed: string[] = [];
  const session = {
    revision: '3353e6265c6103ae8f437257df86f4077e17bda8', protocolVersion: 1,
    created: { type: 'session.created', id: 'hello', session: 's', ts: 0,
      data: { session: 's', brain: 'freefall/0.2' } },
    targetApp: 'FixtureApp', confirmations: true, capture: 'app',
    async commands() {
      return [{ type: 'computer.commands', id: 'plan', session: 's', ts: 1,
        data: { cmds: [{ cmd_id: 'c', line: 'click 12 34', mode: 'dry-run' }] } }];
    },
    // The signal is the run's cancellation; this instant fake has nothing left to cancel.
    async execute(cmd: Record<string, unknown>, _signal: AbortSignal): Promise<unknown> {
      executed.push(String(cmd.line));
      return { cmd_id: cmd.cmd_id, ok: true, at: 0, observed: { via: 'dry-run', planned: [cmd.line] } };
    },
    async close() {},
  };
  const host: ComputerUseHost = {
    gateway: { key: 'fixture-only', baseUrl: 'http://localhost/v1', model: 'fixture' },
    policy: { timeoutMs: 5000, pollMs: 1 }, // synthetic MCP time budget
    async bind(request) { calls.push({ name: 'bind', args: request }); return session; },
    transport: () => ({
      async start() {},
      async listTools() {
        return ['freefall_set_mode', 'freefall_run_task', 'freefall_task_status', 'freefall_observe',
          'freefall_stop', 'freefall_act'].map(name => ({ name }));
      },
      async callTool(name, args) {
        calls.push({ name, args });
        switch (name) {
          case 'freefall_set_mode': return { structuredContent: { mode: 'dry-run' } };
          case 'freefall_observe': return { content: [
            { type: 'text', text: '{"mode":"dry-run","seq":1}' },
            { type: 'image', mimeType: 'image/jpeg', data: 'YWJj' },
          ] };
          case 'freefall_run_task': return { structuredContent: { task_id: 7, state: 'active' } };
          case 'freefall_task_status': return { structuredContent: { task_id: 7, state: 'done' } };
          case 'freefall_stop': return { structuredContent: { stopped: true } };
        }
      },
      async dispose() {},
    }),
  };
  return { host, session, calls, executed };
}

export function stalledClose() {
  const { host, session } = fakeBrain();
  let timer: AbortController;
  host.timeoutSignal = () => {
    timer = new AbortController();
    return timer.signal;
  };
  session.close = async () => {
    setImmediate(() => timer.abort());
    return new Promise<never>(() => {});
  };
  return host;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-CAPABILITY-ADAPTER',
  title: 'Dry-run computer-use plan in the graph run ledger',
  async run(ctx) {
    const root = join(ctx.universeRoot, `rtcu-${ctx.engine}-${ctx.seed}`);
    const graphs = join(root, 'graphs');
    mkdirSync(graphs, { recursive: true });
    writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
    const file = join(graphs, 'plan.yaml');
    writeFileSync(file, `apiVersion: elanous.dev/graph/v2
graph:
  id: rtcu-plan
  version: 1.0.0
  layer: flow
  purpose: Preview a click
entry: interrupted
terminal: [done, failed, needs-human]
nodes:
  - id: interrupted
    type: computer-use
    requires: computer-use.run@1
    with: { goal: Preview, target_app: FixtureApp }
  - id: plan
    type: computer-use
    requires: computer-use.run@1
    with:
      goal: Preview the button
      target_app: FixtureApp
      confirmations: false
      irreversible: [submit]
edges:
  - from: interrupted
    on: outcome
    map: { done: failed, failed: plan, needs-human: needs-human, rejected: failed }
  - from: plan
    on: outcome
    map: { done: done, failed: failed, needs-human: needs-human, rejected: failed }
`);
    const { host, calls, session } = fakeBrain();
    const client = host.transport!();
    const deadline = new AbortController();
    let first = true;
    let elapsed = 0;
    let closedAt = 0;
    // The ledger separates adjacent nodes by at least 1 ms. Observe the same tick at the host boundary.
    let closeTick = NaN;
    let nextTick = NaN;
    const trace: string[] = [];
    host.timeoutSignal = ms => {
      if (!first) return AbortSignal.timeout(ms);
      first = false;
      return deadline.signal;
    };
    host.transport = () => ({ ...client, async callTool(name, args) {
      if (name === 'freefall_task_status' && !deadline.signal.aborted) {
        deadline.abort();
        return new Promise<never>(() => {});
      }
      if (name === 'freefall_stop') {
        await new Promise<void>(resolve => setImmediate(resolve));
        elapsed += 2000;
        trace.push('stop');
      }
      return client.callTool(name, args);
    }, async dispose() { if (!closedAt) trace.push('dispose'); } });
    session.close = async () => {
      if (!closedAt) {
        trace.push('close');
        closedAt = Date.now();
        closeTick = elapsed;
      }
    };
    const bind = host.bind;
    host.bind = async (request, signal) => {
      if (deadline.signal.aborted) {
        nextTick = elapsed;
        trace.push(`next@${elapsed}`);
      }
      return bind(request, signal);
    };
    const run = await runGraph(file, { quiet: true, deps: { root, capabilityProviders: createComputerUseCapabilityRegistry(host) } });
    const saved = readGraphRun(run.graphId, run.runId, root);
    const [interrupted, next] = saved.nodes;
    const nextAt = Date.parse(next?.startedAt ?? '');
    const interruptedRow = JSON.parse(typeof interrupted?.output === 'string' ? interrupted.output : '{}');
    const cleanup = { trace, nodes: [interrupted?.nodeId, next?.nodeId], outcome: interruptedRow.outcome,
      closeTick, nextTick, closedAt, nextAt, endedAt: interrupted?.endedAt, reason: interruptedRow.evidence?.stopReason };
    ctx.recorder.event('rtcu.cleanup', cleanup);
    if (JSON.stringify(trace) !== '["stop","dispose","close","next@2000"]'
      || JSON.stringify(cleanup.nodes) !== '["interrupted","plan"]'
      || interruptedRow.outcome !== 'failed' || cleanup.reason !== 'cancelled or timed out'
      || closeTick !== nextTick || !startsAfterCleanup(closeTick, nextTick)
      || startsAfterCleanup(closeTick, nextTick - 1)
      || !(closedAt > 0 && closedAt <= Date.parse(interrupted?.endedAt ?? '') && startsAfterCleanup(closedAt, nextAt)))
      return { ok: false, reason: 'graph advanced before cleanup', diff: JSON.stringify(cleanup) };
    const output = next.output;
    const row = JSON.parse(typeof output === 'string' ? output : '{}');
    const ok = saved.status === 'done' && row.outcome === 'done' && row.evidence?.mode === 'dry-run'
      && row.evidence.confirmations === true && row.evidence.confirmationsOverridden === true
      && JSON.stringify(row.evidence.lines) === '["click 12 34"]'
      && calls.find(c => c.name === 'freefall_run_task')?.args.mode === 'dry-run';
    ctx.recorder.event('rtcu.plan', { outcome: row.outcome, lines: row.evidence?.lines, ok });
    if (!ok) return { ok: false, reason: 'dry-run ledger mismatch', diff: JSON.stringify(row) };

    const timed = await createComputerUseProvider(stalledClose())({
      graphId: run.graphId, runId: run.runId, nodeId: next.nodeId, outputs: {},
      input: { goal: 'Preview', target_app: 'FixtureApp' },
    });
    ctx.recorder.event('rtcu.timeout', { outcome: timed.outcome, lines: timed.evidence?.lines });
    if (timed.outcome !== 'failed' || timed.evidence?.stopReason !== '정리 미완'
      || JSON.stringify(timed.evidence.lines) !== '["click 12 34","cleanup: close timeout"]')
      return { ok: false, reason: 'cleanup timeout missing', diff: JSON.stringify(timed) };

    const probe = async (boundary: ComputerUseHost | undefined, extra = {}) => {
      const result = await createComputerUseProvider(boundary)({
        graphId: run.graphId, runId: run.runId, nodeId: saved.nodes[0].nodeId, outputs: {},
        input: { goal: 'Preview', target_app: 'FixtureApp', ...extra },
      });
      return result.outcome;
    };
    const incompatible = fakeBrain();
    incompatible.session.protocolVersion = 2;
    const malformed = fakeBrain();
    const [message] = await malformed.session.commands();
    Object.assign(message.data.cmds[0], { unexpected: true });
    malformed.session.commands = async () => [message];
    const offline = fakeBrain();
    offline.host.bind = async () => { throw new Error('offline'); };
    const edges = {
      drive: await probe(host, { mode: 'drive' }),
      subscription: await probe(host, { provider: 'chatgpt:fixture' }),
      missingKey: await probe(undefined),
      version: await probe(incompatible.host),
      unknownField: await probe(malformed.host),
      offline: await probe(offline.host),
    };
    ctx.recorder.event('rtcu.edges', edges);
    if (edges.drive !== 'rejected' || edges.subscription !== 'rejected' || edges.missingKey !== 'needs-human'
      || edges.version !== 'rejected' || edges.unknownField !== 'failed' || edges.offline !== 'failed')
      return { ok: false, reason: 'unsafe adapter outcome', diff: JSON.stringify(edges) };
    return { ok: true };
  },
}];
