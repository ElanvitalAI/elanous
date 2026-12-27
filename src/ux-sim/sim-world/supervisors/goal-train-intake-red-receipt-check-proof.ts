// GOAL-TRAIN-INTAKE-RED-RECEIPT-CHECK-PROOF — Train rejects unverified RED receipts
// The scene feeds synthetic RED receipts to the shipped land-graph intake.  The
// merge operation is the only outside-machine boundary and is a local fake.
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const head = (n: number): string => `${n.toString(16).padStart(2, '0')}${'a'.repeat(38)}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-TRAIN-INTAKE-RED-RECEIPT-CHECK-PROOF',
    title: 'Train rejects unverified RED receipts',
    async run(ctx) {
      const acceptedPr = 51724;
      const rejectedPr = 51725;
      const incompleteBaselinePr = 51726;
      const acceptedHead = head(acceptedPr);
      const rejectedHead = head(rejectedPr);
      const incompleteBaselineHead = head(incompleteBaselinePr);
      const prs: PrInfo[] = [
        { number: acceptedPr, head: acceptedHead, base: 'main', draft: false, state: 'OPEN', title: 'verified RED', author: 'TRAIN-TEST', files: ['src/verified.ts'], headRef: 'verified-red' },
        { number: rejectedPr, head: rejectedHead, base: 'main', draft: false, state: 'OPEN', title: 'unverified RED', author: 'TRAIN-TEST', files: ['src/unverified.ts'], headRef: 'unverified-red' },
        { number: incompleteBaselinePr, head: incompleteBaselineHead, base: 'main', draft: false, state: 'OPEN', title: 'incomplete baseline RED', author: 'TRAIN-TEST', files: ['src/incomplete-baseline.ts'], headRef: 'incomplete-baseline-red' },
      ];
      const receipts = new Map<number, Receipt>([
        [acceptedPr, {
          dir: `${ctx.universeRoot}/receipts/${acceptedPr}-${acceptedHead.slice(0, 12)}-synthetic`,
          head: acceptedHead, host: ctx.scenarioId, focused: ['src/verified.test.ts'], rawDir: '', focusedExit: 1,
          red: { failed: [{ name: 'focused', exit: 1 }] },
          focusedBaseline: { mine: 1, onMain: 1, newFailures: [] },
        }],
        [rejectedPr, {
          dir: `${ctx.universeRoot}/receipts/${rejectedPr}-${rejectedHead.slice(0, 12)}-synthetic`,
          head: rejectedHead, host: ctx.scenarioId, focused: ['src/unverified.test.ts'], rawDir: '', focusedExit: 1,
          red: { failed: [{ name: 'focused', exit: 1 }] },
        }],
        [incompleteBaselinePr, {
          dir: `${ctx.universeRoot}/receipts/${incompleteBaselinePr}-${incompleteBaselineHead.slice(0, 12)}-synthetic`,
          head: incompleteBaselineHead, host: ctx.scenarioId, focused: ['src/incomplete-baseline.test.ts'], rawDir: '', focusedExit: 1,
          red: { failed: [{ name: 'focused', exit: 1 }] },
          focusedBaseline: { mine: 1, newFailures: [] } as unknown as NonNullable<Receipt['focusedBaseline']>,
        }],
      ]);
      const merges: number[] = [];
      const pregates: number[] = [];
      const deps: LandDeps = {
        stateRoot: ctx.universeRoot,
        mode: 'live',
        slots: 2,
        now: () => new Date('2026-12-17T06:40:00Z'),
        listPrs: async () => prs,
        prNow: async number => prs.find(pr => pr.number === number) ?? null,
        receipt: number => receipts.get(number) ?? null,
        olderReceiptHead: () => null,
        focused: receipt => receipt.head === acceptedHead ? ({ pass: 1, fail: 1 }) : ({ pass: 0, fail: 1 }),
        security: () => [],
        land: async pr => { merges.push(pr.number); return { rc: 0, text: 'local synthetic merge' }; },
        post: () => {},
        record: () => {},
        finisher: {
          launchPregate: pr => { pregates.push(pr.number); return { ok: true, pid: 1 }; },
          alive: () => false,
          refresh: () => ({ result: 'error' as const }),
        },
      };

      const tick = await tickLand(deps);
      const rows = readLedger(ctx.universeRoot).filter(row => row.event === 'decision' && prs.some(pr => pr.number === row.pr));
      const accepted = tick.decisions.find(decision => decision.pr === acceptedPr);
      const rejected = tick.decisions.find(decision => decision.pr === rejectedPr);
      const incompleteBaseline = tick.decisions.find(decision => decision.pr === incompleteBaselinePr);
      const expected = {
        accepted: { action: 'land', reason: 'focused preexisting-only: name diff new 0 · 1 also red on main (1)' },
        rejected: { action: 'refuse', cls: 'baseline-failing-focused', next: 'finisher pregate' },
        incompleteBaseline: { action: 'refuse', cls: 'baseline-failing-focused', next: 'finisher pregate' },
        merges: [acceptedPr],
        pregates: [rejectedPr, incompleteBaselinePr],
        ledgerDecisions: 3,
      };
      const observed = {
        accepted: accepted && { action: accepted.action, reason: accepted.why },
        rejected: rejected && { action: rejected.action, cls: rejected.cls, next: rejected.next?.action },
        incompleteBaseline: incompleteBaseline && { action: incompleteBaseline.action, cls: incompleteBaseline.cls, next: incompleteBaseline.next?.action },
        merges,
        pregates,
        ledgerDecisions: rows.length,
      };
      ctx.recorder.event('red-receipt-intake', { expected, observed, mode: deps.mode });

      const failures: string[] = [];
      if (accepted?.action !== expected.accepted.action || !accepted.why.endsWith(expected.accepted.reason)) {
        failures.push(`expected verified RED accepted as ${expected.accepted.reason}; observed ${JSON.stringify(observed.accepted)}`);
      }
      if (rejected?.action !== expected.rejected.action || rejected.cls !== expected.rejected.cls || !rejected.next?.action.includes('pregate')) {
        failures.push(`expected missing-baseline RED refused with re-pregate; observed ${JSON.stringify(observed.rejected)}`);
      }
      if (incompleteBaseline?.action !== expected.incompleteBaseline.action || incompleteBaseline.cls !== expected.incompleteBaseline.cls || incompleteBaseline.next?.action !== expected.incompleteBaseline.next) {
        failures.push(`expected incomplete-baseline RED refused with re-pregate; observed ${JSON.stringify(observed.incompleteBaseline)}`);
      }
      if (JSON.stringify(merges) !== JSON.stringify(expected.merges)) {
        failures.push(`expected only verified RED to merge ${JSON.stringify(expected.merges)}; observed ${JSON.stringify(merges)}`);
      }
      if (JSON.stringify(pregates) !== JSON.stringify(expected.pregates)) {
        failures.push(`expected missing-baseline RED to request pregate ${JSON.stringify(expected.pregates)}; observed ${JSON.stringify(pregates)}`);
      }
      if (rows.length !== expected.ledgerDecisions) {
        failures.push(`expected ${expected.ledgerDecisions} literal decision-ledger rows; observed ${rows.length}`);
      }
      if (!rows.some(row => row.pr === acceptedPr && row.action === 'land' && row.why?.endsWith('focused preexisting-only: name diff new 0 · 1 also red on main (1)'))) {
        failures.push('expected the accepted decision ledger row to preserve the measured-baseline reason');
      }
      return failures.length ? simWorldFailure(failures.join(' · ')) : { ok: true };
    },
  },
];
