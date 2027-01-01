// SCENE-AUTHOR-FAB232FF14C2FF1E9E45630D — Prove TC-MAIL-486106 with synthetic events at the real entry point.
// Synthetic intake evidence only: historical mail#486057 author/priority and batch host paths remain unmeasured here.
import { readRx } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[DSP (배정자) → TC] HAND-03 mail#486057: mail#486057(SCENE-AUTHOR-DBB1CF6707F869B4B934D794 기존 작성자·우선순위) 및 b-00mxzaggza-291f8e(CLEAR-TYPECHECK-3F599EBDDDAF 접근 가능한 저장소/시험 호스트 경로) 확인 요청';
const expectedClaim = `[DSP mail#486106] ${body}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TC-MAIL-486106',
    title: 'Prove TC-MAIL-486106 with synthetic events at the real entry point',
    async run(ctx) {
      const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
      const agent = organ ? convenerOf(organ).agent : undefined;
      if (!organ || !agent) return simWorldFailure('TC organ missing');

      const box: OrganMail[] = [{ id: 486106, from: 'DSP', kind: 'request', body, at: '2026-12-24T00:00:00.000Z' }];
      const filed: string[] = [];
      const replies: Array<{ to: string; from: string; source: number; text: string }> = [];
      let acks = 0;
      let cards = 0;

      const port: OrganMailPort = ctx.recorder.wrapSeams({
        unread: (address: string) => address === 'TC' ? box.slice() : [],
        reply: (to: string, from: string, text: string, source: number) => {
          replies.push({ to, from, source, text });
        },
        ack: () => { acks++; },
        fileGoal: (cell: string) => { filed.push(cell); return cell; },
        cosCard: () => { cards++; return true; },
      });

      const now = new Date('2026-12-24T00:05:00.000Z');
      const first = intakeOrganMail(organ, agent, ctx.universeRoot, now, port);
      const second = intakeOrganMail(organ, agent, ctx.universeRoot, now, port);

      const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).filter(r => r.id === 'tc:mail#486106');
      const row = rows[0];

      if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || second.read !== 0 || second.rows.length !== 0) {
        return simWorldFailure('synthetic msg:486106 must route to fleet-goal once on intake');
      }
      if (acks !== 0 || cards !== 0 || filed.length !== 0) {
        return simWorldFailure('unknown-cause DSP request must stay unread without filing a cell or COS card');
      }
      if (rows.length !== 1 || !row || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' || !row.why?.includes('cause not known')) {
        return simWorldFailure('expected a single open fleet-goal prescription row for tc:mail#486106');
      }
      if (row.symptom !== expectedClaim) {
        return simWorldFailure('full DSP claim boundary was truncated or altered');
      }
      if (!row.symptom.includes('mail#486057(SCENE-AUTHOR-DBB1CF6707F869B4B934D794 기존 작성자·우선순위)')) {
        return simWorldFailure('author and priority confirmation request was lost');
      }
      if (!row.symptom.includes('b-00mxzaggza-291f8e(CLEAR-TYPECHECK-3F599EBDDDAF 접근 가능한 저장소/시험 호스트 경로) 확인 요청')) {
        return simWorldFailure('repository and test-host path confirmation request was lost');
      }
      if (replies.length !== 1 || replies[0]?.to !== 'DSP' || replies[0]?.source !== 486106) {
        return simWorldFailure('expected exactly one idempotent receipt reply to DSP for mail#486106');
      }

      ctx.recorder.event('mail-boundary', {
        rowId: row.id,
        routed: 'fleet-goal',
        replies: replies.length,
        authorPriority: 'unmeasured',
        batchPaths: 'unmeasured',
      });
      return { ok: true };
    },
  },
];
