import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Supplied incident payload; all addresses and storage below are synthetic.
const request = 'fail:0F759371CA807C295B79-1127,fail:6CD63FD74B692DD35D48-1129,fail:171427F813171328FCE3-1130,fail:CF1EA53FA7FC3771F696-684,fail:8D454D0E0622E4B5BA06-1415,fail:17D91E1684FCAECE7AB3-1417,fail:14B8F66F53D34EB0B336-1491,fail:B8E28EAC030D51C1E94E-1492,fail:09CF9DB3557CDF6C7613-1493,fail:CD0C76C86EA23DFA7CC5-1494,fail:1C692B6C269F29099D7E-1495,fail:598637AE691E6D5F9D08-1496';
const body = `[TRAIN-MANAGER mail#475582] ${JSON.stringify({ reason: 'in-queue', before: 121, count: 162, owner: 'RUN-DOCTOR', request })}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-475582', title: 'Train manager failure receipt survives TC intake',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 475582, from: 'TRAIN-MANAGER', kind: 'request', body };
    const goals: Array<{ id: string; source: number; owner: string; body: string; claim: string }> = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail], reply: () => {}, ack: () => {},
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => {
        goals.push({ id, owner, source, body: goalBody, claim }); return id;
      },
    });
    const now = new Date('2026-12-24T03:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    if (goals.length !== 1 || goals[0]?.id !== 'TC-MAIL-475582' || goals[0].source !== 475582 || goals[0].owner !== 'TC')
      return { ok: false, diff: 'Synthetic request must file exactly one TC goal on replay' };
    if (goals[0].body !== body || !goals[0].claim.includes(body))
      return { ok: false, diff: 'Goal must preserve the original receipt and all failure IDs' };
    const row = readRx(prescriptionsPath(ctx.universeRoot, 'tc')).find(r => r.id === 'tc:mail#475582');
    if (!row?.symptom.includes(body)) return { ok: false, diff: 'TC prescription truncated the failure receipt' };
    ctx.recorder.event('tc-mail-475582.synthetic', { intake: 'filed-once', failureIds: request.split(',').length });
    return { ok: true };
  },
}];
