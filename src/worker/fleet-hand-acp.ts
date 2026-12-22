import { randomUUID } from 'node:crypto';
import { runAcpHandTurn } from '../acp/acp-hand-runner.js';
import { getAcpBackend } from '../acp/backend-registry.js';
import { HAND_EVENT_TYPES, type HandEvent, type HandEventType } from '../kit/hand/contract.js';
import type { HandMissionCapabilityOptions } from '../graph-runner/capability-providers/hand-mission.js';

const eventTypes: ReadonlySet<string> = new Set(HAND_EVENT_TYPES);

/** Bind the shared hand node to a real ACP backend selected by the batch caller. */
export function createFleetAcpHand(backend: string, cwd: string, handoffDir: string): HandMissionCapabilityOptions {
  const spec = getAcpBackend(backend);
  if (spec.transport === 'codex-app-server') throw new Error(`Hand graph jobs require an ACP backend: ${backend}`);
  return {
    handoffDir,
    driver: {
      async executeTurn(request, signal) {
        if (request.requiredCapabilities.length > 0) {
          throw new Error('This ACP binding has no declared capabilities for hand selection');
        }
        const events: HandEvent[] = [];
        const missionId = randomUUID();
        const result = await runAcpHandTurn({
          spec, cwd, prompt: request.task, signal, requireTools: true, watchFiles: true, protocolVersions: spec.protocolVersions ?? [1],
          emit(type, payload) {
            if (eventTypes.has(type) && typeof payload === 'object' && payload !== null) {
              events.push({ ...payload, type: type as HandEventType, ts: new Date().toISOString() });
            }
          },
        });
        const started = events.find(event => event.type === 'turn.started');
        const terminal = events.at(-1);
        const turnId = started?.turnId ?? terminal?.turnId;
        return {
          missionId,
          turnId: typeof turnId === 'string' ? turnId : missionId,
          instanceId: spec.id,
          events,
          ...(result.text.trim() ? { summary: result.text } : {}),
        };
      },
    },
  };
}
