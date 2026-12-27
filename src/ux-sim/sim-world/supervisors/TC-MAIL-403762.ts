import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstructed from the board claim, not the unavailable original mail.
const body = '[✋ NEED HUMAN · HAND-02] OP 소유 칸이라 work next 배정과 work block이 거부됨; OP의 HAND-02 배정 및 봉인 RED 영수 접근 경로 필요. 원하는 것: 이 막힘을 풀 결정·입력 (답장하면 그대로 재개). 선택지: 재개/중단/다른 방법. OPS-RULES 미커밋 WIP 인수 규칙: 주인에게 한 줄 → 30분 무응답이면 보존 사본(가지 wip-keep/<seat>-<날짜> 또는 git stash push -u -m + SHA 기록)을 남기고 인수; 24시간 넘게 손대지 않은 WIP는 묻지 않고 같은 방식으로 인수. 읽기·복사는 언제나 허용';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403762', title: 'HAND-02 ownership and sealed RED receipt decision',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403762, from: 'HAND-02', kind: 'request', body };
    const other = { ...mail, id: 403763, body: body.replaceAll('HAND-02', 'HAND-03'), from: 'HAND-03' };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; const seen: number[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (_address: string, id: number, options?: { seenRequired?: boolean }) => { seen.push(id); },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-16T12:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    const row = rows.find(r => r.id === 'tc:mail#403762');
    const otherRow = rows.find(r => r.id === 'tc:mail#403763');
    if (goals.length || replies.includes(mail.id) || seen.includes(mail.id) || seen.includes(other.id) ||
        row?.symptom !== `mail #403762 from HAND-02: ${body.slice(0, 160)}` || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' || !row.why?.includes('cause not known'))
      return { ok: false, diff: 'expected unread mail and an open fleet row without a cell' };
    if (!['OP', 'HAND-02', '재개', '중단', '다른 방법', '봉인', 'RED', '권한', '30분', '24시간', 'wip-keep/', 'SHA', '읽기', '복사', '미결'].every(s => row.why?.includes(s)))
      return { ok: false, diff: 'missing ownership, receipt access, decision or WIP safeguards in row guidance' };
    if (otherRow?.status !== 'open' || otherRow.door !== 'fleet-goal' || otherRow.symptom !== `mail #403763 from HAND-03: ${other.body.slice(0, 160)}` || otherRow.why !== 'cause not known')
      return { ok: false, diff: 'unrelated HAND-03 mail matched guidance' };
    return { ok: true };
  },
}];
