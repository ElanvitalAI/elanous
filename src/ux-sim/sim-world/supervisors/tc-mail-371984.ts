import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'TC-MAIL-371984';
const body = '[graph-trigger exception] op-pulse window 2026-12-12T07:30:00.000Z (live) failed 2/2 attempts: goal not met by deadline: ~/.elanous-hqstate/loops/op-pulse.jsonl has no line containing "goal":"met","window":"2026-12-12T07:30:00.000Z". Goal: ledger-line {stateRoot}/loops/op-pulse.jsonl. Re-run: eln loop trigger retry op-pulse --window 2026-12-12T07:30:00.000Z. Owner supervisor: loop:guardian';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'TC retains the graph-trigger exception and retry boundary for DSP',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };
    const mail = { id: 371984, from: 'GRAPH-TRIGGER', kind: 'request', body };
    const claim = `[GRAPH-TRIGGER mail#371984] ${body}`;
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    let seen = false; let replies = 0;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: () => { replies++; },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, body: string, claim: string) => {
        goals.push({ id, owner, source, body, claim }); return id;
      },
    });
    const now = new Date('2026-12-13T08:15:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0];
    if (!seen || replies !== 1 || goals.length !== 1 || goal?.id !== cell || goal.owner !== 'TC' || goal.source !== mail.id || goal.body !== body || goal.claim !== claim)
      return { ok: false, diff: 'expected one acknowledged delegation with the original exception and complete claim' };
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(row => row.id === 'tc:mail#371984');
    if (row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified' || row.symptom !== claim)
      return { ok: false, diff: `DSP prescription lost the exception boundary or retry: ${row?.symptom}` };
    return { ok: true };
  },
}];
