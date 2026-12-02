// SIM-WORLD supervisors · FED-FACT-RELEASE-KIND (0.4.7 P2):
// Replays bulk board returns across seeds 1-5 on legacy & graph engines verifying:
//   1. Board returns classify as `cell:release` (distinct from steward `cell:veto`)
//   2. OP achievement score & inbound mail KPI are NOT inflated
//   3. One digest line summarizes the batch instead of per-cell self-mails.
import { join } from 'node:path';
import {
  classifySeatVetoAction,
  formatSeatReleaseDigest,
  loadRubricPolicy,
  recordAction,
  seatAchievement,
} from '../../../fed-state/actions.js';
import { computeFedKpi } from '../../../fed-state/kpi.js';
import { readFacts } from '../../../fed-state/ledger.js';
import { formatSeatVetoSelfReturnDigest, seatVeto, type SeatVetoDeps } from '../../../seat/seat-veto.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runFedFactReleaseKind(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const ledgerPath = join(ctx.universeRoot, `facts-s${ctx.seed}.jsonl`);
  const start = new Date(Date.UTC(2026, 10, 27, 2, 0));
  const end = new Date(Date.UTC(2026, 10, 27, 3, 0));
  const policy = loadRubricPolicy();

  const mailCount: number[] = [];
  const entries: Array<{ cellId: string; version: string; actor: string }> = [];
  const batchCount = 10 + ctx.seed;

  for (let i = 1; i <= batchCount; i++) {
    const cellId = `BOARD-RET-S${ctx.seed}-${i}`;
    const item: ChecklistItem = { id: cellId, title: cellId, status: 'yellow', owner: 'OP', updatedAt: start.toISOString(), updatedBy: 'OP' };
    const deps: SeatVetoDeps = {
      findCell: (id) => (id === cellId ? { version: '0.4.7', item } : undefined),
      liveStewardScope: () => null,
      federationSeats: () => new Set(['OP', 'TC', 'HAND-01']),
      swapOwner: (_v, _id, input) => ({ outcome: 'swapped', owner: input.to }),
      post: () => {
        mailCount.push(1);
        return { id: mailCount.length };
      },
      hq: 'OP',
    };
    const res = seatVeto({ cellId, actor: 'OP', reason: 'board cleanup' }, deps);
    if (!res.ok || res.mailId !== null) return fail('unexpected-self-mail-or-failure', res);

    const kind = classifySeatVetoAction({ actor: 'OP', from: res.from, to: res.to, audit: res.audit });
    if (kind !== 'release') return fail('expected-release-kind', { kind, res });

    recordAction({
      kind,
      by: 'OP',
      cell: res.cellId,
      ref: res.version,
      why: 'board cleanup',
      source: 'seat-veto',
      ts: new Date(start.getTime() + i * 1000).toISOString(),
    }, ledgerPath);
    entries.push({ cellId: res.cellId, version: res.version, actor: 'OP' });
  }

  // Also record 1 genuine steward veto by TC to prove cell:veto still scores normally.
  recordAction({
    kind: 'veto',
    by: 'TC',
    cell: `STEWARD-VETO-S${ctx.seed}`,
    ref: '0.4.7',
    why: 'wrong scope',
    source: 'seat-veto',
    ts: new Date(start.getTime() + 90_000).toISOString(),
  }, ledgerPath);

  const facts = readFacts({ path: ledgerPath }).facts;
  const opAch = seatAchievement(facts, 'OP', start, end, policy);
  const tcAch = seatAchievement(facts, 'TC', start, end, policy);
  const kpi = computeFedKpi(facts, start, end, 'OP');
  const factDigest = formatSeatReleaseDigest(facts, 'OP', start, end);
  const vetoDigest = formatSeatVetoSelfReturnDigest(entries);

  if (mailCount.length !== 0 || kpi.opInbound !== 0) return fail('self-mail-leaked', { mailCount: mailCount.length, opInbound: kpi.opInbound });
  if (opAch.actions !== 0 || opAch.score !== 1) return fail('op-achievement-inflated', opAch);
  if (tcAch.actions !== 1 || tcAch.byKind['cell:veto'] !== 1) return fail('steward-veto-broken', tcAch);
  if (!factDigest || !factDigest.includes(`${batchCount} returned to board`)) return fail('fact-digest-missing', factDigest);
  if (!vetoDigest || !vetoDigest.includes(`returned ${batchCount} cell(s)`)) return fail('veto-digest-missing', vetoDigest);

  ctx.recorder.event('sim:fed-fact-release-kind', {
    seed: ctx.seed,
    engine: ctx.engine,
    returned: batchCount,
    opActions: opAch.actions,
    tcVetoActions: tcAch.actions,
    digest: factDigest,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-FED-FACT-RELEASE-KIND',
    title: 'FED-FACT-RELEASE-KIND separates cell:release from cell:veto, prevents OP score/mail inflation, and emits 1-line digest',
    run: runFedFactReleaseKind,
  },
];
