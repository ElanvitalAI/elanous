import type { IntakeInput } from '../../../kit/cos-capacity/index.js';
import { recordIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';

// Replay each arrival at its own timestamp so later events cannot affect earlier inspections.
export function inspectArrivals(root: string, events: readonly IntakeInput[]) {
  return events.map(event => {
    const row = recordIntake(root, event);
    if (!row) throw new Error(`Failed to record intake ${event.id}`);
    const { cards } = runCapacitySupervisor(root, 'card', event.at);
    return { decision: row.decision, reason: row.reason, intervention: row.intervention, cards };
  });
}
