import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchDeclaredGraphExternalEvent } from '../../../graph-runner/graph-events.js';
import { createHandMissionCapabilityRegistry, type HandMissionHandoffCard, type HandMissionTurnRequest } from '../../../graph-runner/capability-providers/hand-mission.js';
import type { HandDeclaration } from '../../../kit/hand/declaration.js';
import type { SimWorldScenario } from '../types.js';

const declaration: HandDeclaration = {
  kind: 'synthetic', transport: 'acp', binary: { name: 'synthetic', unmodified: true },
  auth: { mode: 'own-login', relay: 'never' },
  capabilities: {
    sessions: { resume: true, fork: false },
    turns: { steer: true, interrupt: true, rollback: false },
    approvals: { runtimeRequests: false, decisions: ['allow', 'deny'] },
    streaming: { textDelta: true, toolEvents: true, commandOutput: true },
    subagents: false, context: { window: 'model', compaction: 'provider' },
    usage: { tokens: true, limitSignal: 'structured', resetAt: true },
  },
  limits: { windows: ['five_hour'] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-MISSION-GRAPH-NODE',
  title: 'Hand mission trigger, receipt verdict, one retry, and evidenced human handoff',
  async run(ctx) {
    const root = join(ctx.universeRoot, `hand-mission-${ctx.engine}-${ctx.seed}`);
    const graphs = join(root, 'graphs');
    const handoffs = join(root, 'handoffs');
    mkdirSync(graphs, { recursive: true });
    writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
    const graphPath = join(graphs, 'hand.yaml');
    writeFileSync(graphPath, `apiVersion: elanous.dev/graph/v2
graph:
  id: hand-mission-e2e
  version: 1.0.0
  layer: flow
  purpose: Trigger a hand mission and hand off failed receipts
loop:
  trigger:
    events: [cell.assigned]
entry: run_hand
terminal: [done, needs-human, failed]
nodes:
  - id: run_hand
    type: hand-mission
    max_visits: 2
    with:
      task: "Implement assigned cell"
  - id: wait_limit
    type: gate
  - id: emit_handoff
    type: hand-handoff
    with:
      sourceNode: run_hand
edges:
  - from: run_hand
    on: outcome
    map:
      done: done
      retry: run_hand
      usage_limit: wait_limit
      needs-human: emit_handoff
      failed: emit_handoff
  - from: wait_limit
    to: done
  - from: emit_handoff
    on: outcome
    map:
      done: needs-human
      failed: failed
`);
    const requests: HandMissionTurnRequest[] = [];
    const cards: HandMissionHandoffCard[] = [];
    const registry = createHandMissionCapabilityRegistry({
      instances: [{ instanceId: 'hand-1', declaration, state: 'idle' }],
      handoffDir: handoffs,
      onHandoffCard: card => { cards.push(card); },
      now: () => new Date('2026-12-01T08:01:00Z'),
      driver: { executeTurn(req) {
        requests.push(req);
        const turnId = `turn-${req.attempt}`;
        return {
          missionId: `mission-${req.attempt}`, turnId,
          artifactRefs: [`artifacts/attempt-${req.attempt}.log`],
          events: [
            { type: 'turn.started', ts: '2026-12-01T08:00:01Z', sessionId: 'session-1', turnId },
            { type: 'turn.terminal', ts: '2026-12-01T08:00:02Z', sessionId: 'session-1', turnId,
              status: 'failed', disposition: 'broken', failure: { class: 'crash', message: 'Synthetic worker crashed' } },
          ],
        };
      } },
    });
    const result = await dispatchDeclaredGraphExternalEvent(graphPath, {
      eventId: 'evt-hand-1', type: 'cell.assigned', dedupeKey: 'cell-1',
      at: '2026-12-01T08:00:00Z', sequence: 1, payload: { cellId: 'SYNTH-CELL-1' },
    }, { registryRoot: root, stateRoot: root, runRoot: root,
      graphRunOptions: { quiet: true, deps: { root, capabilityProviders: registry } } });
    const state = result.disposition === 'ignored' ? undefined : result.state;
    const card = cards[0];
    const receiptPath = card ? join(handoffs, `${card.cardId}.json`) : '';
    const persisted = receiptPath && existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : undefined;
    const checks: Array<[string, boolean]> = [
      ['synthetic event received', result.disposition === 'started'],
      ['event launches hand mission', requests[0]?.attempt === 1 && requests[0]?.triggerEvent?.eventId === 'evt-hand-1' && requests[0]?.triggerEvent?.type === 'cell.assigned'],
      ['failed receipt judged', card?.attemptReceipts[0]?.verified === true && card?.attemptReceipts[0]?.status === 'failed' && card?.attemptReceipts[0]?.failureClass === 'crash'],
      ['exactly one retry', requests.length === 2 && requests[1]?.attempt === 2 && requests[1]?.priorFailure?.missionId === 'mission-1' && requests[1]?.priorFailure?.failureClass === 'crash' && JSON.stringify(state?.path) === JSON.stringify(['run_hand', 'run_hand', 'emit_handoff', 'needs-human'])],
      ['evidenced human handoff receipt', cards.length === 1 && card?.missionId === 'mission-2' && card?.attempts === 2 && card?.failureClass === 'crash' && card?.triggerEvent?.eventId === 'evt-hand-1' && card?.evidenceRefs.includes('artifacts/attempt-1.log') === true && card?.evidenceRefs.includes('artifacts/attempt-2.log') === true && /^[a-f0-9]{64}$/.test(card?.receiptSha256 ?? '') && persisted?.receiptSha256 === card?.receiptSha256 && persisted?.missionId === 'mission-2'],
    ];
    for (const [name, ok] of checks) {
      ctx.recorder.event('hand-mission.check', { name, ok });
      if (!ok) return { ok: false, reason: name, diff: name };
    }
    return { ok: true };
  },
}];
