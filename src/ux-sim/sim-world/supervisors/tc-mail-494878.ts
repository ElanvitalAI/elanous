import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as handScenarios } from './GOAL-CLEAR-FU-49169-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts';
const head = 'af6222b38e9a22d2553bc7483f3817a13731f000';
const body = '[scene-missing] CLEAR-FU-49169@af6222b38e9a22d2553bc7483f3817a13731f000 — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494878', title: 'CLEAR-FU hand proof and E4 resume for mail 494878',
  async run(ctx) {
    if (!existsSync(join(repo, hand))) return { ok: false, reason: 'hand test missing', diff: hand };
    const pack = parse(readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/goal-clear-fu-49169-proof.yaml'), 'utf8'));
    if (!pack.scenarios.some((row: { id: string; module: string }) => row.id === 'GOAL-CLEAR-FU-49169-PROOF' && row.module === 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.ts')) return { ok: false, reason: 'hand proof not registered', diff: JSON.stringify(pack) };
    const handResult = await handScenarios[0]!.run(ctx);
    if (!handResult.ok) return handResult;
    const result = await exercise(join(ctx.universeRoot, `mail-494878-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49169', head, path: hand });
    const tc = loadOrgans().find(row => row.spec?.id === 'tc')?.spec;
    if (!tc) return { ok: false, reason: 'TC organ missing', diff: 'tc' };
    const filed: Array<{ cell: string; body: string }> = [];
    const acked: number[] = [];
    const intake = intakeOrganMail(tc, 'tc-super-agent', join(ctx.universeRoot, `intake-494878-${ctx.seed}-${ctx.engine}`), new Date('2026-12-23T00:00:00Z'), {
      unread: () => [{ id: 494878, from: 'REVIEW-LOOP', kind: 'request', body }],
      reply() {}, ack(_address, id) { acked.push(id); },
      fileGoal(cell, _title, _owner, _mail, goalBody) { filed.push({ cell, body: goalBody }); return cell; },
    });
    if (filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-494878' || !filed[0]?.body.includes(body) || !acked.includes(494878)) return { ok: false, reason: 'synthetic mail intake', diff: JSON.stringify({ filed, acked, intake }) };
    ctx.recorder.event('mail-494878.e4', { result, intake });
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) return { ok: false, reason: 'E4 did not resume', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
