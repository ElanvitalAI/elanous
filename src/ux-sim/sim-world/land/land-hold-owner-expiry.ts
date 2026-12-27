import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { managerLedgerTick } from '../../../land-graph/train/manager-act.js';
import { replay } from '../supervisors/heal-fix-unmeasured-train-checks-2612222357.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-HOLD-OWNER-EXPIRY',
  title: 'Historical waits and expired owned holds',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const at = '2026-12-22T03:03:00.000Z';
    const rows = [
      { at, event: 'train.parked', pr: 1, head: 'a'.repeat(40), why: 'hold: cheap-check-4b51c724cad0952b' },
      { at, event: 'train.parked', pr: 2, head: 'b'.repeat(40), why: 'hold: shadow: the hand line lands this PR (system share 50%)' },
    ];
    const train = join(root, 'land-graph', 'train.jsonl');
    writeFileSync(train, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
    const audit = runAudit({ stateRoot: root, nowMs: Date.parse('2026-12-22T03:06:00Z'), branchOf: () => null, run: () => ({ rc: 0, out: '' }) });
    if ('reason' in audit) return { ok: false, reason: 'audit failed', diff: audit.reason };
    const waits = audit.waits?.map(w => [w.id, w.owner, w.count]);
    if (audit.total !== 0 || JSON.stringify(waits) !== JSON.stringify([['gate-check-queue', 'GATE-DESK', 1], ['hand-line', 'TRAIN-MANAGER', 1]]))
      return { ok: false, reason: 'historical holds were not classified as waits', diff: JSON.stringify({ total: audit.total, waits }) };
    const replayed = await replay(root);
    const hold = replayed.events.find(e => e.event === 'train.parked' && e.pr === 46955)!;
    if (hold?.owner !== 'GATE-DESK' || hold.reasonCode !== 'gate-check-queue' || hold.until !== '2026-12-23T00:03:54.389Z')
      return { ok: false, reason: 'queue hold fields missing', diff: JSON.stringify(hold) };
    writeFileSync(train, JSON.stringify({ ...hold, at: '2026-12-22T23:53:54.389Z' }) + '\n');
    const requests: unknown[] = [];
    const doors = { execute: async (task: { owner: string; reason: string; door: string; deadline: string; act: { prIds?: readonly number[] } }) => {
      requests.push([task.owner, task.reason, task.door, task.act.prIds, task.deadline]);
      return 'fixture-receipt';
    }, escalate: () => 'fixture-escalation' };
    const prescription = join(root, 'land-graph', 'manager-prescriptions.jsonl');
    const read = () => existsSync(prescription) ? readFileSync(prescription, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
    await managerLedgerTick(root, new Date('2026-12-23T00:03:54.388Z'), doors);
    if (requests.length || read().length) return { ok: false, reason: 'hold acted before expiry', diff: JSON.stringify(read()) };
    await managerLedgerTick(root, new Date('2026-12-23T00:03:54.389Z'), doors);
    await managerLedgerTick(root, new Date('2026-12-23T00:03:54.389Z'), doors);
    const written = read();
    ctx.recorder.event('land.hold.reassessment', { waits, requests, written });
    const row = written[0];
    if (JSON.stringify(requests) !== JSON.stringify([['GATE-DESK', 'gate-check-queue', 'hold-owner', [46955], '2026-12-23T00:03:54.389Z']]) || written.length !== 1 || row.event !== 'prescription' || row.pr !== 46955 || row.head !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa46955' || row.owner !== 'GATE-DESK' || row.reason !== 'gate-check-queue' || row.expiry !== '2026-12-23T00:03:54.389Z' || row.requestId !== 'fixture-receipt')
      return { ok: false, reason: 'expired hold prescription missing', diff: JSON.stringify({ requests, written }) };
    return { ok: true };
  },
}];
