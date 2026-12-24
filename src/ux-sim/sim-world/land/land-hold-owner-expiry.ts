// Partial evidence: historical hand-line holds and bare cheap-check holds are waits, not refusals.
// Expiration and prescription are not implemented by this scene.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-HOLD-OWNER-EXPIRY',
  title: 'Historical hand-line and cheap-check waits are not refusals',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const at = '2026-12-22T03:03:00.000Z';
    const rows = [
      { at, event: 'train.parked', pr: 1, head: 'a'.repeat(40), why: 'hold: cheap-check-4b51c724cad0952b' },
      { at, event: 'train.parked', pr: 2, head: 'b'.repeat(40), why: 'hold: shadow: the hand line lands this PR (system share 50%)' },
    ];
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
    const audit = runAudit({ stateRoot: root, nowMs: Date.parse('2026-12-22T03:06:00Z'), branchOf: () => null, run: () => ({ rc: 0, out: '' }) });
    if ('reason' in audit) return { ok: false, reason: 'audit failed', diff: audit.reason };
    const waits = audit.waits?.map(w => [w.id, w.owner, w.count]);
    ctx.recorder.event('land.hold.partial-audit', { top: audit.top, waits });
    const ok = audit.total === 0 && JSON.stringify(waits) === JSON.stringify([['gate-check-queue', 'GATE-DESK', 1], ['hand-line', 'TRAIN-MANAGER', 1]]);
    return ok ? { ok: false, reason: 'expired hold prescription not implemented', diff: 'expired hold prescription not implemented' }
      : { ok: false, reason: 'historical holds were not classified as waits', diff: JSON.stringify({ total: audit.total, top: audit.top, waits }) };
  },
}];
