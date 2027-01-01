// CAUSE-ELSEWHERE-71DEEE2EA8 — Clean main receipt-source regate has no five-second timeout
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds, submit, type Job } from '../../../kit/gate-desk/index.js';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { findSameHeadPregateReceipt } from '../../../kit/receipt/index.js';
import { REHOME_IDENTITY_BY, rehomeDesk } from '../../../land-graph/land-desk.js';
import { rehomeOne } from '../../../land-graph/receipt-rehome.js';
import { receiptSecurityLedgerSink } from '../../../land-graph/receipt-security-seen.js';
import { receiptSecurityRepeatMs } from '../../../cli/land-graph-cli.js';
import { createLiveReviewHold, loadReviewHoldPolicy, verifyReceiptSecurity } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-06T03:00:00Z');
const ONE_MINUTE = 60_000; // not-policy: unit conversion (ms per minute)
const EXPIRED_ABSENCE = {
  id: 'crown-1103-0200-absence',
  grantedAt: '2026-11-03T02:00:00+09:00',
  expiresAt: '2026-12-12T06:20:00+09:00',
};
const KINDS = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));

function legacyDeskReceipt(seatState: string, pr: number, head: string, host: string): string {
  const dir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${host}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'focused.raw'), ' 3 pass\n 0 fail\n');
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
    pr, head, host, mode: 'light', mergedOk: true, status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', focused: ['src/x.test.ts'],
    steps: [{ name: 'focused', exit: 0 }], security: { status: 'REVIEW_REQUIRED', candidates: [], scanned: false }, by: 'land-graph-rehome',
  }, null, 2));
  writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ pr, head, host, mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] }, null, 2));
  return dir;
}

const originalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-71DEEE2EA8',
    title: 'Clean main receipt-source regate has no five-second timeout',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const seatState = join(ctx.universeRoot, 'seat-state');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(seatState, { recursive: true });
      let now = T0;
      const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => now);
      // source: src/land-graph/receipt-source-regate.sim.test.ts
      const rehome = rehomeDesk(store, KINDS, 4, () => ({ stranded: false, why: 'receipt host msb1 is available' }), () => now);
      const ledger = join(stateRoot, 'land-graph', 'ledger.jsonl');
      const repeatMs = receiptSecurityRepeatMs();
      const hold = createLiveReviewHold({
        stateRoot, configRoot: ctx.universeRoot, accept: () => true,
        carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
        fetchReceiptSource: () => null,
        onReceiptSecurity: receiptSecurityLedgerSink(stateRoot, () => repeatMs, () => now),
        policy: () => ({ ...loadReviewHoldPolicy(), absenceDelegation: EXPIRED_ABSENCE }),
      });
      const rows = () => readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
        .map(({ pr, head, event, why }) => ({ pr, head, event, why }));
      const run = (job: Job, host: string) => runPregateLightJob({ ...job, host }, {
        stateRoot, seatState, timeoutMs: ONE_MINUTE, now: () => now,
        ensureCommit: () => ({ ok: true }),
        runRemote: () => ({ kind: 'done', rc: 0, stderr: '', stdout: [
          '__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({ head: job.params.head, grade: 'L2', focused: ['src/x.test.ts'],
            steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
            focusedRaw: ' 3 pass\n 0 fail\n', failure: null }), '__GATE_DESK_PREGATE_END__',
        ].join('\n') }),
      });
      const failures: string[] = [];
      const check = (name: string, observed: unknown, expected: unknown) => {
        if (observed !== expected) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };
      const pr = 42192;
      const head = '8093fa21768fa3b351b5d313c4f813da93896d9f';
      const car = { number: pr, head, title: 'Fixture', files: ['src/x.ts'] };
      try {
        const old = submit(store, KINDS, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(pr), head, why: 'host-unavailable gcp3' } }, now).job;
        store.write({ ...old, status: 'done', host: 'msb1', endedAt: new Date(now).toISOString(), result: { rc: 0 } });
        const legacy = legacyDeskReceipt(seatState, pr, head, 'msb1');
        // source: src/land-graph/receipt-source-regate.sim.test.ts
        for (let i = 0; i < 5; i++) {
          const admission = hold.admission(car, legacy, null);
          check(`C1 refusal ${i + 1}`, admission.admit ? 'admitted' : admission.cls, 'receipt-security-repair');
          now += 5 * ONE_MINUTE;
        }
        check('C1 one receipt-security repair row per window', rows().length, 1);
        check('C1 spent plain re-gate is not reused', rehomeOne(rehome, pr, head, 0).action, 'not-stranded');
        check('C1 security re-gate is requested once', rehomeOne(rehome, pr, head, 0, 'Receipt source could not be verified').action, 'requested');
        const job = store.read(old.key)!;
        check('C1 security re-gate token is queued', JSON.stringify([job.status, job.attempt, job.params.regate]), JSON.stringify(['queued', 2, 'security']));
        check('C1 duplicate security re-gate is in-flight', rehomeOne(rehome, pr, head, 0, 'Receipt source could not be verified').action, 'in-flight');
        now += 2 * ONE_MINUTE;
        const regateResult = run(job, 'msb1');
        check('C1 no five-second timeout is reported', 'busy' in regateResult ? `busy: ${regateResult.busy}` : regateResult.rc, 0);
        store.write({ ...store.read(old.key)!, status: 'done', endedAt: new Date(now).toISOString(), result: { rc: 0 } });
        check('U1 shipped writer completes the re-gate', store.read(old.key)?.status, 'done');
        const fresh = findSameHeadPregateReceipt(seatState, pr, head)!;
        check('E1 receipt directory remains the same', fresh.dir, legacy);
        check('C1 receipt source verifies locally', verifyReceiptSecurity(fresh.dir, pr).kind, 'local');
        const freshAdmission = hold.admission(car, fresh.dir, null);
        check('E1 verified light receipt remains review-required', freshAdmission.admit ? 'admitted' : freshAdmission.cls, 'review-required');
        check('C1 repair ledger remains one row', rows().length, 1);
        ctx.recorder.event('cause-elsewhere.receipt-source-regate', {
          command: 'receipt-source-regate real gate-desk/receipt/land functions',
          checks: failures.length === 0 ? 'all literal checks passed' : failures,
          observations: { receiptRows: rows().length, receiptDir: fresh.dir, verification: verifyReceiptSecurity(fresh.dir, pr).kind },
          fakeDevices: { universeRoot: ctx.universeRoot, host: 'msb1' },
        });
      } catch (error) {
        failures.push(`real path threw: ${String(error)}`);
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
        rmSync(seatState, { recursive: true, force: true });
      }
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...originalScenarios,
  { ...originalScenarios[0]!, id: 'GOAL-LAND-REPAIR-65547-PROOF' },
];
