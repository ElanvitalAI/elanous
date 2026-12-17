import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const mailRepair: SimWorldScenario = {
  id: 'TC-MAIL-371955',
  title: 'TC keeps the full pre-gate repair instruction in the fleet goal',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };

    const instruction = 'run the red step on a test host (bun run test:deterministic test/rules-contract.test.ts scripts/ratchets/*.test.ts for rules-and-ratchets), fix, push, re-run pregate 44082 --light';
    const body = `[사건 pr-44082-pregate-red · P1] #44082@7088b4bad720 pregate-red «SIM-FAKE: 0.4.9 P0 · TC · SIM-FAKE-AT-BOUNDARY-ONLY» — pregate RED: pregate RED: ratchet=1 — ${instruction}`;
    // MACHINE-MAIL-NOT-CELL: the LAND-GRAPH incident itself is a lane event (no cell) — the 200-char title ⊕ full-claim boundary is kept
    // on the path that still files a goal: a person (OP) relaying the same repair request
    const mail = { id: 371955, from: 'OP', kind: 'request', body };
    let acked = false;
    const filed: { cell: string; title: string; body: string; claim?: string }[] = [];

    const port = ctx.recorder.wrapSeams({
      unread: () => acked ? [] : [mail],
      reply: () => {},
      ack: () => { acked = true; },
      fileGoal: (cell: string, title: string, _owner: string, _mail: number, original: string, claim?: string) => {
        filed.push({ cell, title, body: original, claim });
        return cell;
      },
    });
    const now = new Date('2026-12-13T08:14:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);

    const [goal] = filed;
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    if (!acked || filed.length !== 1 || goal?.cell !== 'TC-MAIL-371955' ||
        !rows.some(row => row.actor === 'DSP' && row.status === 'verified')) {
      return { ok: false, diff: 'Expected one acknowledged DSP delegation' };
    }
    if (goal.body !== body || goal.title.length !== 200 || goal.claim !== `[OP mail#371955] ${body}`) {
      return { ok: false, reason: 'truncated-repair-instruction', diff: `Fleet goal claim: ${goal.claim ?? goal.title}` };
    }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [mailRepair, {
  id: 'GOAL-LAND-REPAIR-45965-PROOF',
  title: 'The full mail repair boards the train with a green receipt for its current head',
  async run(ctx) {
    // independent of the mail intake (#47079 r1 m3): the train intake alone refuses the stale receipt and boards the repaired head
    const pr = 45965;
    const original = 'd7e719d051258726633fb3dbf6aca276c7f5ae6c';
    const repaired = 'a123456789ab0123456789abcdef0123456789ab';
    const now = Date.parse('2026-12-13T08:14:00Z');
    const dir = join(ctx.universeRoot, 'GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'train.queue'));
    const current = { head: repaired, state: 'OPEN', draft: false, roundCap: false };
    const intake = createGreenIntake({
      dir, queue, ledger: row => ctx.recorder.event('train.intake', row),
      ledgerFile: join(ctx.universeRoot, 'train.jsonl'), now: () => now,
      readCurrent: () => current, facts: async () => new Map([[pr, current]]),
    }, { cap: 2, tickMs: 1_000, windowMs: 60_000 });
    const receipt = (name: string, head: string) => {
      const path = join(dir, name);
      writePregateReceipt(path, { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(path, 'receipt.json'), now / 1000, now / 1000);
    };
    receipt('45965-d7e719d05125-fixture', original);
    await intake.sweep();
    if (queue.snapshot() !== '') return { ok: false, diff: 'The stale receipt boarded the repaired head' };
    receipt('45965-a123456789ab-fixture', repaired);
    await intake.sweep();
    const queued = queue.snapshot();
    if (queued !== '45965|p1 green-intake head=a123456789ab receipt=45965-a123456789ab-fixture\n') {
      return { ok: false, diff: `Unexpected train queue: ${queued}` };
    }
    return { ok: true };
  },
}];
