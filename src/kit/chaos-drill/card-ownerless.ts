import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cardAssignments, cardKey } from '../immune/card-ownerless.js';
import type { DoorFactory } from './doors.js';

export const cardOwnerless: DoorFactory = async (root, _inject, t0) => {
  // Lazy like the other doors: landing-audit/live.ts has a top-level await, and chaos-cli is require()d by src/index.ts.
  const { runAudit } = await import('../landing-audit/live.js');
  const card = { at: t0.toISOString(), event: 'card', pr: 907, head: 'a'.repeat(40), cls: 'held', to: [], body: 'Assign this orphan card' };
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  appendFileSync(join(root, 'land-graph', 'ledger.jsonl'), JSON.stringify(card) + '\n');
  const deliveries: string[] = [];
  return {
    memoryFiles: [join(root, 'cos', 'card-assignments.jsonl')],
    async tick(_tick, now) {
      runAudit({ stateRoot: root, nowMs: now.getTime(), branchOf: () => null,
        run: argv => { if (argv.includes('--config-dir')) deliveries.push(argv[argv.indexOf('--to') + 1]!); return { rc: 0, out: 'delivered' }; } });
      const assignments = cardAssignments(root).filter(r => r.key === cardKey(card));
      const healed = assignments.length === 1 && deliveries.includes(String(assignments[0]!.owner));
      return { detected: 'COS', healed: healed ? 'COS' : null, note: `ownerless cards: 1; assignments: ${assignments.length}; delivered: ${deliveries.length}` };
    },
    rollback() {}, // All injected state and delivery transport belong to the disposable universe.
  };
};
