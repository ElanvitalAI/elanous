import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as handProof } from './GOAL-CLEAR-FU-49169-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts';
const head = '146278f05b940608900a62b6bd071df32d4433be';
const body = '[scene-missing] CLEAR-FU-49169@146278f05b940608900a62b6bd071df32d4433be — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490496', title: 'CLEAR hand proof and E4 resume for mail 490496',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    if (!existsSync(join(repo, hand)) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49169-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49169-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.ts') {
      return { ok: false, reason: 'hand proof missing or undiscoverable', diff: hand };
    }
    const proof = await handProof[0]!.run(ctx);
    if (!proof.ok) return proof;
    const e4 = await exercise(join(ctx.universeRoot, `mail-490496-e4-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49169', head, path: hand });
    const f = e4.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2) {
      return { ok: false, reason: 'E4 did not resume on scene appearance or head change', diff: JSON.stringify(e4) };
    }
    const tc = loadOrgans().find(row => row.spec?.id === 'tc')?.spec;
    if (!tc) return { ok: false, reason: 'TC organ unavailable', diff: 'tc' };
    const filed: Array<{ cell: string; body: string; mail: number | string }> = [];
    const acked: number[] = [];
    const mailRoot = join(ctx.universeRoot, `mail-490496-intake-${ctx.seed}-${ctx.engine}`);
    let replies = 0;
    const port = {
      unread: () => acked.length ? [] : [{ id: 490496, from: 'REVIEW-LOOP', kind: 'request', body }],
      reply() { replies++; }, ack(_address: string, id: number) { acked.push(id); },
      fileGoal(cell: string, _title: string, _owner: string, mail: number | string, goalBody: string) { filed.push({ cell, body: goalBody, mail }); return cell; },
    };
    const intake = intakeOrganMail(tc, 'tc-super-agent', mailRoot, new Date('2026-12-23T00:00:00Z'), port);
    intakeOrganMail(tc, 'tc-super-agent', mailRoot, new Date('2026-12-23T00:00:00Z'), port);
    const mailRows = readRx(prescriptionsPath(mailRoot, tc.id)).filter(r => r.id === 'tc:mail#490496');
    if (filed.length || acked.length || replies || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return { ok: false, reason: 'synthetic mail intake', diff: JSON.stringify({ filed, acked, replies, mailRows, intake }) };
    ctx.recorder.event('mail-490496.e4', { e4, intake });
    return { ok: true };
  },
}];
