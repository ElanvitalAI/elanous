import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
// Synthetic intake and pregate hold only: this does not claim the real review finding was fixed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-489690', title: 'Synthetic review-failure mail is filed and the failed head is held',
  async run(ctx) {
    const organ = loadOrgans().find(row => row.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const root = ctx.universeRoot;
    const body = 'review-must-open: PR #49970 head 6db27e2ea2e84d46145b4c7fc81b7bd842ce7a98 review FAIL must 1 → review-rounds: resolve the open findings and push a new head before pregate.';
    const filed: Array<{ cell: string; body: string }> = [];
    const acked: number[] = [];
    let replies = 0;
    const ports = {
      unread: () => [{ id: 489690, from: 'REVIEW-LOOP', kind: 'request', body }],
      reply() { replies++; }, ack(_address: string, id: number) { acked.push(id); },
      fileGoal(cell: string, _title: string, _owner: string, _mail: number | string, goalBody: string) { filed.push({ cell, body: goalBody }); return cell; },
    };
    const now = new Date('2026-12-23T00:00:00Z');
    intakeOrganMail(organ, 'tc-super-agent', root, now, ports);
    intakeOrganMail(organ, 'tc-super-agent', root, now, ports);
    const mailRows = readRx(prescriptionsPath(root, organ.id)).filter(r => r.id === 'tc:mail#489690');
    if (filed.length || acked.length || replies || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return { ok: false, diff: `mail intake: ${JSON.stringify({ filed, acked, replies, mailRows })}` };
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'synthetic-49970-6db27e2ea2e8.json'), JSON.stringify({ pr: 49970, headCommit: '6db27e2ea2e84d46145b4c7fc81b7bd842ce7a98', reviewer: 'synthetic', reviewed: true, at: '2026-12-23T00:00:00Z', verdict: 'fail', mustFix: ['synthetic open finding'], reviewRounds: { owner: 'OP' } }));
    let reason = 'admitted';
    try { submit(liveDeskStore(root), loadJobKinds(), { kind: 'pregate-light', by: 'BRD', params: { pr: '49970', head: '6db27e2ea2e84d46145b4c7fc81b7bd842ce7a98' } }, now.getTime()); }
    catch (error) { reason = (error as Error).message; }
    if (reason !== 'review-must-open: PR #49970 head 6db27e2ea2e84d46145b4c7fc81b7bd842ce7a98 review FAIL must 1') return { ok: false, diff: `pregate hold: ${reason}` };
    ctx.recorder.event('mail-489690.synthetic', { filed, acked, reason });
    return { ok: true };
  },
}];
