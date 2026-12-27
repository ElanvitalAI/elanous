import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { join } from 'node:path';
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as existing } from './tc-mail-488448.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490863', title: 'CLEAR proof registration and review mail resumption',
  async run(ctx) {
    const proof = await existing[0]!.run(ctx);
    if (!proof.ok) return proof;
    const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';
    const e4 = await exercise(join(ctx.universeRoot, `e4-490863-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49193', head: 'fc3b10841297c057981939b7d8643f3cde32d258', path,
    });
    if (e4.first.runs !== 1 || e4.first.supply !== 1 || e4.first.verdict !== 'scene-missing' || e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2)
      return { ok: false, reason: 'E4 did not resume after head change or scene appearance', diff: JSON.stringify(e4) };
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return { ok: false, reason: 'TC organ unavailable', diff: 'Missing TC organ spec' };
    const body = '[scene-missing] CLEAR-FU-49193@fc3b10841297c057981939b7d8643f3cde32d258 — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
    let unread = true; let replies = 0;
    const filed: Array<{ cell: string; mail: number | string; body: string }> = [];
    const port: OrganMailPort = {
      unread: address => unread && address === 'TC' ? [{ id: 490863, from: 'REVIEW-LOOP', kind: 'request', body }] : [],
      reply: () => { replies++; }, ack: () => { unread = false; },
      fileGoal: (cell, _title, _owner, mail, text) => { filed.push({ cell, mail, body: text }); return cell; },
    };
    const root = join(ctx.universeRoot, 'mail-490863');
    const now = new Date('2026-12-23T12:00:00Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
    const second = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
    const mailRows = readRx(prescriptionsPath(root, spec.id)).filter(r => r.id === 'tc:mail#490863');
    if (first.read !== 1 || second.read !== 0 || !unread || replies || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known'))
      return { ok: false, reason: 'Synthetic mail did not remain open', diff: JSON.stringify({ first, second, unread, replies, filed, mailRows }) };
    return { ok: true };
  },
}];
