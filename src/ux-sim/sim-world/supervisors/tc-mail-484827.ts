// Partial evidence only: synthetic intake preserves the incident and decision boundary; it does not verify live GitHub.
import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[기차 매니저 → L0 TC] HAND-08 mail#483461: mail #483461(HAND-08): GitHub origin/main(636ff8ec · 뿌리 250d33e7)이 기존 계보(2c5f98ad)와 unrelated histories 로 재작성되어 재작성 전 PR(#50669·#51126 등)이 pregate merge-main git exit=128(MAIN_MERGE_CONFLICT)로 실패 중이며 lands 0 in 60 min · Main verification main_status_stale 상태다. 기차 순서 핀 범위 밖의 본가 main 계보/착지 차단 판단이 필요해';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-484827', title: 'Main lineage incident mail reaches TC with its decision boundary',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing');
    const box: OrganMail[] = [{ id: 484827, from: 'TRAIN-MANAGER', kind: 'request', body }];
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port: OrganMailPort = {
      unread: address => address === 'TC' ? box.slice() : [],
      reply: () => {},
      ack: (_address, id) => { const i = box.findIndex(m => m.id === id); if (i >= 0) box.splice(i, 1); },
      fileGoal: (cell, _title, owner, mail, goalBody, claim) => { filed.push({ cell, owner, mail, body: goalBody, claim }); return cell; },
    };
    const now = new Date('2026-12-24T00:00:00.000Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const replay = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const goal = filed[0];
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || replay.read !== 0 || filed.length !== 1 ||
        goal?.cell !== 'TC-MAIL-484827' || goal.owner !== 'TC' || goal.mail !== 484827)
      return simWorldFailure('synthetic request was not routed exactly once');
    if (goal.body !== body || !goal.claim.includes('636ff8ec · 뿌리 250d33e7') ||
        !goal.claim.includes('2c5f98ad') || !goal.claim.includes('#50669·#51126') ||
        !goal.claim.includes('git exit=128(MAIN_MERGE_CONFLICT)') ||
        !goal.claim.includes('lands 0 in 60 min') || !goal.claim.includes('main_status_stale') ||
        !goal.claim.includes('기차 순서 핀 범위 밖의 본가 main 계보/착지 차단 판단이 필요해'))
      return simWorldFailure('incident facts or decision boundary were lost');
    ctx.recorder.event('mail-boundary', { filed: 1, liveLineage: 'unmeasured', landingDisposition: 'unmeasured' });
    return { ok: true };
  },
}];
