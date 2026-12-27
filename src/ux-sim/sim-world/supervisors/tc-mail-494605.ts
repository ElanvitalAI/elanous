import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as proof } from './GOAL-CLEAR-FU-49225-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494605',
  title: 'CLEAR proof discovery, E4 recovery and mail intake',
  async run(ctx) {
    const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts';
    const head = 'af6222b38e9a22d2553bc7483f3817a13731f000';
    const body = '[scene-missing] CLEAR-FU-49225@af6222b38e9a22d2553bc7483f3817a13731f000 — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
    if (!existsSync(resolve(import.meta.dir, 'GOAL-CLEAR-FU-49225-PROOF.test.ts')) ||
        !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49225-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49225-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.ts')
      return { ok: false, reason: 'CLEAR hand cell or registered scene missing', diff: path };
    const checked = await proof[0]!.run(ctx);
    if (!checked.ok) return checked;
    const e4 = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49225', head, path });
    ctx.recorder.event('e4.scene-missing', e4);
    const f = e4.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' ||
        f.counted !== 0 || f.signs !== 0 || e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2)
      return { ok: false, reason: 'E4 did not resume on head change or scene appearance', diff: JSON.stringify(e4) };
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return { ok: false, reason: 'TC organ unavailable', diff: 'TC spec missing' };
    let unread = true; let replies = 0;
    const filed: Array<{ cell: string; mail: number | string; body: string }> = [];
    const port: OrganMailPort = {
      unread: address => unread && address === 'TC' ? [{ id: 494605, from: 'REVIEW-LOOP', kind: 'request', body }] : [],
      reply: () => { replies++; },
      ack: () => { unread = false; },
      fileGoal: (cell, _title, _owner, mail, text) => { filed.push({ cell, mail, body: text }); return cell; },
    };
    const root = join(ctx.universeRoot, `mail-${ctx.seed}-${ctx.engine}`);
    const now = new Date('2026-12-23T12:00:00Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
    const second = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
    ctx.recorder.event('tc-mail-494605', { first, second, filed });
    const mailRows = readRx(prescriptionsPath(root, spec.id)).filter(r => r.id === 'tc:mail#494605');
    if (first.read !== 1 || second.read !== 0 || !unread || replies || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known'))
      return { ok: false, reason: 'Synthetic mail did not remain open', diff: JSON.stringify({ first, second, unread, replies, filed, mailRows }) };
    return { ok: true };
  },
}];
