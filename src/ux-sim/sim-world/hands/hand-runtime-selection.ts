import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createHandMissionCapabilityRegistry,
  type HandMissionTurnRequest,
} from '../../../graph-runner/capability-providers/hand-mission.js';
import { dispatchDeclaredGraphExternalEvent } from '../../../graph-runner/graph-events.js';
import type { HandDeclaration } from '../../../kit/hand/declaration.js';
import type { SimWorldScenario } from '../types.js';

const runtimes = ['eln', 'codex', 'claude', 'agy'];
const syntheticHand = (kind: string): HandDeclaration => ({
  kind, transport: 'pty', binary: { name: 'synthetic', unmodified: true },
  auth: { mode: 'own-login', relay: 'never' },
  capabilities: {
    sessions: { resume: false, fork: false },
    turns: { steer: false, interrupt: true, rollback: false },
    approvals: { runtimeRequests: false, decisions: ['allow', 'deny'] },
    streaming: { textDelta: false, toolEvents: false, commandOutput: false },
    subagents: false, context: { window: 'model', compaction: 'provider' },
    usage: { tokens: false, limitSignal: 'none', resetAt: false },
  },
  limits: { windows: [] },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M1-VERB-ON-HAND-TAB-2',
  title: 'Four hand runtimes dispatch a declared verb through the same capability',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hand-runtime', ctx.engine);
    const graphs = join(root, 'graphs');
    mkdirSync(graphs, { recursive: true });
    writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');

    const requests: HandMissionTurnRequest[] = [];
    const at = '2026-12-07T00:00:00Z';
    const registry = createHandMissionCapabilityRegistry({
      instances: runtimes.map(kind => ({ instanceId: `hand-${kind}`, declaration: syntheticHand(kind), state: 'idle' })),
      driver: { executeTurn(request) {
        requests.push(request);
        const turnId = 'synthetic-turn';
        const sessionId = 'synthetic-session';
        return {
          missionId: 'synthetic-mission', turnId,
          events: [
            { type: 'turn.started', ts: at, sessionId, turnId },
            { type: 'turn.terminal', ts: at, sessionId, turnId, status: 'completed', disposition: 'reusable' },
          ],
        };
      } },
    });

    for (const runtime of runtimes) {
      const id = `hand-runtime-${runtime}`;
      const graphPath = join(graphs, `${id}.yaml`);
      writeFileSync(graphPath, `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: Run a declared verb on a hand }
loop: { trigger: { events: [cell.assigned] } }
entry: hand
terminal: [done, failed]
nodes:
  - id: hand
    type: hand-mission
    with: { task: Make a report, runtime: ${runtime}, verb: make }
edges:
  - { from: hand, on: outcome, map: { done: done, failed: failed } }
`);
      const result = await dispatchDeclaredGraphExternalEvent(graphPath, {
        eventId: id, type: 'cell.assigned', dedupeKey: id, at, payload: { cellId: 'synthetic-cell' },
      }, { registryRoot: root, stateRoot: root, runRoot: root,
        graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } } });
      const request = requests.at(-1);
      const ok = result.disposition === 'started' && result.state?.path.at(-1) === 'done'
        && request?.instanceId === `hand-${runtime}` && request.runtime === runtime
        && request.verb === 'make' && request.triggerEvent?.eventId === id;
      ctx.recorder.event('hand-runtime.check', { runtime, request, ok });
      if (!ok) {
        const reason = `Shared hand handler did not complete for ${runtime}`;
        return { ok: false, reason, diff: reason };
      }
    }
    return requests.length === runtimes.length ? { ok: true } :
      { ok: false, reason: 'Unexpected turn count', diff: `Expected ${runtimes.length} turns, got ${requests.length}` };
  },
}];
