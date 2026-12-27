import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { join } from 'node:path';
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldScenarios as existing } from './tc-mail-490495.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-489745',
  title: 'CLEAR proof registration and E4 resumption',
  async run(ctx) {
    const result = await existing[0]!.run(ctx);
    if (!result.ok) return result;
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return { ok: false, reason: 'TC organ unavailable', diff: 'Expected TC organ spec; none was loaded' };
    const body = '[scene-missing] CLEAR-FU-49193@cfda54ace9a94ff392e16e14347c27270b27d77b — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
    let unread = true; let replies = 0;
    const filed: Array<{ cell: string; mail: number | string; body: string }> = [];
    const port: OrganMailPort = {
      unread: address => unread && address === 'TC' ? [{ id: 489745, from: 'REVIEW-LOOP', kind: 'request', body }] : [],
      reply: () => { replies++; },
      ack: () => { unread = false; },
      fileGoal: (cell, _title, _owner, mail, text) => { filed.push({ cell, mail, body: text }); return cell; },
    };
    const root = join(ctx.universeRoot, 'mail-489745');
    const now = new Date('2026-12-23T12:00:00Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
    const second = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
    const mailRows = readRx(prescriptionsPath(root, spec.id)).filter(r => r.id === 'tc:mail#489745');
    if (first.read !== 1 || second.read !== 0 || !unread || replies || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known'))
      return { ok: false, reason: 'Synthetic mail did not remain open', diff: JSON.stringify({ first, second, unread, replies, filed, mailRows }) };
    return { ok: true };
  },
}];
