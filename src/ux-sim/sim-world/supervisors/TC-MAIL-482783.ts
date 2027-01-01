import { readRx } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath, type OrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PINNED_BODY =
  '[DSP (배정자) → TC] COS mail#482715: mail#482715(b-00mxywkukk-b60ed5·b-00mxywkm5c-e91e58): HAND-28 TAILNET-ERR-TRANSIENT-PRESERVE(PR #50645) live 런 실행 경로·대상·런 ID 기록 방법 및 담당 지정 요청(기술·검증 경계)';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TC-MAIL-482783',
    title: 'TC intake handles synthetic msg:482783 live run request',
    async run(ctx) {
      const organ = loadOrgans().find((entry) => entry.spec?.id === 'tc')?.spec;
      if (!organ) return simWorldFailure('TC organ missing');
      const agent = convenerOf(organ).agent;
      if (!agent) return simWorldFailure('TC convener agent missing');

      const mail: OrganMail = {
        id: 482783,
        from: 'DSP',
        kind: 'request',
        at: '2026-12-24T00:00:00.000Z',
        body: PINNED_BODY,
      };
      const filed: string[] = [];
      const seen: number[] = [];
      const replies: Array<{ to: string; from: string; body: string; replyTo: number }> = [];

      const port = ctx.recorder.wrapSeams({
        unread: (address: string) => (address === 'TC' ? [mail] : []),
        reply: (to: string, from: string, body: string, replyTo: number) => {
          replies.push({ to, from, body, replyTo });
        },
        ack: (_address: string, id: number, options?: { readonly seenRequired?: boolean }) => {
          if (options?.seenRequired) seen.push(id);
        },
        fileGoal: (cell: string) => {
          filed.push(cell);
          return cell;
        },
      });

      const first = intakeOrganMail(organ, agent, ctx.universeRoot, new Date('2026-12-24T00:05:00.000Z'), port);
      const replay = intakeOrganMail(organ, agent, ctx.universeRoot, new Date('2026-12-24T00:15:00.000Z'), port);

      if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || first.rows.length !== 1 || first.rows[0] !== 'tc:mail#482783') {
        return simWorldFailure(`unexpected first intake: ${JSON.stringify(first)}`);
      }
      if (replay.read !== 0 || replay.rows.length !== 0) {
        return simWorldFailure(`expected idempotent replay, got: ${JSON.stringify(replay)}`);
      }

      const rx = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
      const row = rx.find((r) => r.id === 'tc:mail#482783');
      const expectedSymptom = `[DSP mail#482783] ${PINNED_BODY}`;
      if (
        rx.length !== 1 ||
        !row ||
        row.elan !== 'TC' ||
        row.status !== 'open' ||
        row.door !== 'fleet-goal' ||
        row.actor !== 'DSP' ||
        row.due !== '2026-12-24T01:05:00.000Z' ||
        row.symptom !== expectedSymptom ||
        row.why !== 'cause not known'
      ) {
        return simWorldFailure(`rx row mismatch: ${JSON.stringify(rx)}`);
      }

      if (
        replies.length !== 1 ||
        replies[0]?.to !== 'DSP' ||
        replies[0]?.from !== 'TC' ||
        replies[0]?.replyTo !== 482783 ||
        !replies[0]?.body.includes('tc:mail#482783')
      ) {
        return simWorldFailure(`reply mismatch: ${JSON.stringify(replies)}`);
      }

      if (filed.length !== 0 || seen.length !== 0) {
        return simWorldFailure(`unexpected side effects: filed=${JSON.stringify(filed)} seen=${JSON.stringify(seen)}`);
      }

      ctx.recorder.event('mail-intake', {
        rowId: row.id,
        status: row.status,
        door: row.door,
        actor: row.actor,
        replies: replies.length,
        filed: filed.length,
        replayRead: replay.read,
      });

      return { ok: true };
    },
  },
];
