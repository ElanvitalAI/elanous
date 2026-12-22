import { checkFleetManual, readManual } from '../../../../scripts/subagent-fleet-manual-check.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  { id: 'GOAL-SUBAGENT-FLEET-MANUAL-PROOF', edit: (text: string) => text, error: undefined },
  // L2 edge: inject CLI drift at the real documentation checker entry.
  { id: 'SUBAGENT-FLEET-MANUAL-CLI-DRIFT', edit: (text: string) => text.replace('--tasks', '--removed-fixture-option'), error: 'unknown-flag:' },
  // L2 edge: reserved synthetic endpoint, never a real operator identity.
  { id: 'SUBAGENT-FLEET-MANUAL-LITERAL-HOST', edit: (text: string) => text.replace('$WORKER_HOSTS', 'worker.invalid'), error: 'literal-host' },
  { id: 'SUBAGENT-FLEET-MANUAL-MISSING-HOSTS', edit: (text: string) => text.replace('--hosts "$WORKER_HOSTS"', ''), error: 'missing-pool-hosts' },
  { id: 'SUBAGENT-FLEET-MANUAL-MIXED-HOSTS', edit: (text: string) => text.replace('"$WORKER_HOSTS"', '"$WORKER_HOSTS",worker.invalid'), error: 'literal-host' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(row => ({
  id: row.id,
  title: `Subagent fleet manual: ${row.id}`,
  async run(ctx) {
    const errors = checkFleetManual(row.edit(readManual()));
    ctx.recorder.event('fleet.manual.checked', { scene: row.id, errors });
    const ok = row.error ? errors.some(error => error.startsWith(row.error!)) : errors.length === 0;
    if (!ok) return { ok: false, reason: 'Documentation verdict differs from pinned expectation', diff: JSON.stringify(errors) };
    return { ok: true };
  },
}));
