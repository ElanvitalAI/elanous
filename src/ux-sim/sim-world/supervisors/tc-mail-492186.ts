import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as handScenarios } from './GOAL-CLEAR-FU-49169-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts';
const head = '622ee13ecf76b26c6452398cf7deb8dabe7be7b1';
const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-492186', title: 'CLEAR-FU hand proof and E4 resume',
  async run(ctx) {
    if (!existsSync(join(repo, hand))) return { ok: false, reason: 'hand test missing', diff: hand };
    const pack = parse(readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/goal-clear-fu-49169-proof.yaml'), 'utf8'));
    if (!pack.scenarios.some((row: { id: string; module: string }) => row.id === 'GOAL-CLEAR-FU-49169-PROOF' && row.module === 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.ts')) return { ok: false, reason: 'hand proof not registered', diff: JSON.stringify(pack) };
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'CLEAR-FU-49169', title: `CLEAR proof ${hand}`, owner: 'TC-1', doneCriterion: `Proof: bun test ${hand}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'CLEAR-FU-49169');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('CLEAR-FU-49169') !== 'TC-1' || evidenceCommandOf(row) !== `bun test ${hand}`)
        return { ok: false, reason: 'isolated hand cell not discoverable', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
    const handResult = await handScenarios[0]!.run(ctx);
    if (!handResult.ok) return handResult;
    const result = await exercise(join(ctx.universeRoot, `mail-492186-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49169', head, path: hand });
    const tc = loadOrgans().find(row => row.spec?.id === 'tc')?.spec;
    if (!tc) return { ok: false, reason: 'TC organ missing', diff: 'tc' };
    const filed: Array<{ cell: string; body: string }> = [];
    const acked: number[] = [];
    const body = '[scene-missing] CLEAR-FU-49169@622ee13ecf76b26c6452398cf7deb8dabe7be7b1 — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
    const mailRoot = join(ctx.universeRoot, `mail-492186-intake-${ctx.seed}-${ctx.engine}`);
    let replies = 0;
    const port = {
      unread: () => acked.length ? [] : [{ id: 492186, from: 'REVIEW-LOOP', kind: 'request', body }],
      reply() { replies++; }, ack(_address: string, id: number) { acked.push(id); },
      fileGoal(cell: string, _title: string, _owner: string, mail: number | string, goalBody: string) { filed.push({ cell, body: goalBody }); return cell; },
    };
    const intake = intakeOrganMail(tc, 'tc-super-agent', mailRoot, new Date('2026-12-23T00:00:00Z'), port);
    intakeOrganMail(tc, 'tc-super-agent', mailRoot, new Date('2026-12-23T00:00:00Z'), port);
    const mailRows = readRx(prescriptionsPath(mailRoot, tc.id)).filter(r => r.id === 'tc:mail#492186');
    if (filed.length || acked.length || replies || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return { ok: false, reason: 'synthetic mail intake', diff: JSON.stringify({ filed, acked, replies, mailRows, intake }) };
    ctx.recorder.event('mail-492186.e4', { result, intake });
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) return { ok: false, reason: 'E4 did not resume', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
