import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'TC-MAIL-371966';
const redStep = 'pregate RED: changed-tsc=1 — run the red step on a test host (`bun run test:deterministic test/rules-contract.test.ts scripts/ratchets/*.test.ts` for rules-and-ratchets), fix, push, re-run pregate 45500 --light';
const body = `[사건 pr-45500-pregate-red · P1 · 상향 1/2 coordinator] #45500@c1147f99df61 pregate-red «[OP] ACTION-NODES-IDEMPOTENT Replay deterministic action rec» — ${redStep} · owner by branch · supervisor train-manager`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'TC keeps the pregate-red step of a land-graph incident when it delegates to DSP',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };
    const mail = { id: 371966, from: 'LAND-GRAPH', kind: 'request', body };
    const claim = `[LAND-GRAPH mail#371966] ${body}`;
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    let seen = false; let replies = 0;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: () => { replies++; },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, goalClaim: string) => {
        goals.push({ id, owner, source, body: goalBody, claim: goalClaim }); return id;
      },
    });
    const now = new Date('2026-12-14T08:15:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0];
    if (!seen || replies !== 1 || goals.length !== 1 || goal?.id !== cell || goal.owner !== 'TC' || goal.source !== mail.id || goal.body !== body || goal.claim !== claim)
      return { ok: false, diff: 'expected one acknowledged delegation with the original incident and complete claim' };
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(row => row.id === 'tc:mail#371966');
    if (row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified' || row.symptom !== claim)
      return { ok: false, diff: `DSP prescription lost the red step of the pregate incident: ${row?.symptom}` };
    return { ok: true };
  },
}];
