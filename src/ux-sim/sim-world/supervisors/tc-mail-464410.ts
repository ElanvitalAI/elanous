import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readPiece } from '../../../land-graph/train/piece-report.js';
import type { SimWorldScenario } from '../types.js';

// A synthetic reconstruction of the supplied cell body, not the incident's original mail or run receipt.
const body = '[기차 매니저 → L0 TC] GRAPH-TRIGGER mail#464331: mail #464331: four-hour-clear-sweep 03:00Z 그래프가 judge Incomplete verification으로 실패. 원인과 재실행 안전성 확인 필요.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-464410', title: 'Mail about an incomplete check of main, and a piece without a report',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 464410, from: 'TRAIN-MANAGER', kind: 'request', body };
    const goals: Array<{ id: string; owner: string; source: number; body: string; claim: string }> = [];
    let acked = false; let replies = 0;
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [mail], reply: () => { replies++; }, ack: () => { acked = true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => {
        goals.push({ id, owner, source, body: goalBody, claim }); return id;
      } });
    const now = new Date('2026-12-24T03:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const mailRows = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).filter(r => r.id === 'tc:mail#464410');
    if (acked || replies || goals.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known'))
      return { ok: false, diff: 'Expected unread mail and one open row without a cell or reply' };

    // Synthetic absent remote output must not become a successful verification.
    const result = readPiece({ kind: 'ran', rc: 1, stdout: Buffer.from(''), stderr: Buffer.from('timeout'), commit: 'a'.repeat(40), host: 'fake-host', ms: 1 });
    if (result.state !== 'unknown') return { ok: false, diff: 'Missing piece report must be unknown' };
    ctx.recorder.event('tc-mail-464410.synthetic', { intake: 'filed-once', missingPiece: result.state });
    return { ok: true };
  },
}];
