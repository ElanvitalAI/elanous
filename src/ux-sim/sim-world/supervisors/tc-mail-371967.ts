import { join } from 'node:path';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const incident = '[사건 pr-45549-pregate-red · P1 · 상향 1/2 coordinator] #45549@2cdfe8b33349 pregate-red «feat(nexus): one envelope receive meaning on msg-store and e» — pregate RED: pregate RED: changed-tsc=1 —';
const instruction = 'run the red step on a test host (`bun run test:deterministic test/rules-contract.test.ts scripts/ratchets/*.test.ts` for rules-and-ratchets), fix, push, re-run pregate 45549 --light · owner by branch · supervisor train-manager — 책임자 HAND-03 가 시계 안에 움직이지 않아 TC 에게 넘어왔다 · 감지 land-graph · 시계 120분(10:14Z) 만료 → CLAUDE-OP · 닫기 = 원인 정상화 후 resolve';
const cell = 'TC-MAIL-371967';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'TC delegates the complete pre-gate repair request a person relays (newline normalized · MACHINE-MAIL-NOT-CELL: the LAND-GRAPH copy itself is a lane event)',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };

    for (const [form, separator] of [['single-line', ' '], ['wrapped', '\n']] as const) {
      const root = join(ctx.universeRoot, form);
      const mail = { id: 371967, from: 'OP', kind: 'request', body: incident + separator + instruction };
      const goals: { id: string; title: string; owner: string; source: number; body: string; claim: string }[] = [];
      let seen = false;
      const port = ctx.recorder.wrapSeams({
        // Redeliver deliberately to exercise the ledger's once-per-mail guarantee.
        unread: () => [mail],
        reply: () => {},
        ack: (address: string, id: number, options?: { seenRequired?: boolean }) => {
          seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true;
        },
        fileGoal: (id: string, title: string, owner: string, source: number, body: string, claim: string) => {
          goals.push({ id, title, owner, source, body, claim });
          return id;
        },
      });
      const now = new Date('2026-12-13T08:14:00Z');
      intakeOrganMail(organ, convenerOf(organ).agent!, root, now, port);
      intakeOrganMail(organ, convenerOf(organ).agent!, root, now, port);
      const [goal] = goals;
      if (!seen || goals.length !== 1 || goal?.id !== cell || goal.owner !== 'TC' || goal.source !== mail.id ||
          !readRx(prescriptionsPath(root, organ.id)).some(row => row.actor === 'DSP' && row.status === 'verified')) {
        return { ok: false, diff: `${form}: expected one acknowledged DSP delegation` };
      }
      if (goal.body !== mail.body || !goal.title.startsWith('[OP mail#371967]') || goal.title.includes('\n') ||
          goal.claim !== `[OP mail#371967] ${incident} ${instruction}`) {
        return { ok: false, diff: `${form}: fleet goal lost the repair instruction: ${goal.claim}` };
      }
    }
    return { ok: true };
  },
}];
