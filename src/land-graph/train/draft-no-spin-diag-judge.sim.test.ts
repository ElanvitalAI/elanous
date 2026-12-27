// LAND-TRAIN-DRAFT-NO-SPIN ⊕ LAND-TRAIN-DIAG-SHARED-JUDGE (12-17 02:5x KST landing audit).
// 1) 117 «draft» skip rows / 8 PRs in one hour: the intake re-picked the same drafts every sweep. A draft is now left out at the
//    candidate step with ONE row per PR@head (also across a restart) and boards on the first sweep after «ready».
// 2) `eln land train plan` showed culprit / repeat-cap PRs as cars: the diagnosis now asks the intake's own verdict (intakeBlockers).
import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePregateReceipt } from '../../kit/receipt/index.js';
import { createGreenIntake, intakeBlockers, type GreenPr } from './green-intake.js';
import { fileQueueStore } from './queue.js';

test('draft no-spin: 20 sweeps over a draft write one skip row · a restart writes none · «ready» boards it next sweep', async () => {
  const root = mkdtempSync(join(tmpdir(), 'draft-no-spin-'));
  try {
    const dir = join(root, 'GREEN');
    const ledgerFile = join(root, 'train.jsonl');
    const queue = fileQueueStore(join(root, 'lane.queue'));
    const head = 'c'.repeat(40);
    const receipt = `7-${head.slice(0, 12)}-fixture`;
    const at = Date.UTC(2026, 11, 17);
    writePregateReceipt(join(dir, receipt), { pr: 7, head, status: 'GATES_PASS_REVIEW_REQUIRED' });
    utimesSync(join(dir, receipt, 'receipt.json'), at / 1000, at / 1000);
    let pr: GreenPr = { head, state: 'OPEN', draft: true, roundCap: false };
    const rows: Record<string, unknown>[] = [];
    const ledger = (e: Record<string, unknown>) => { rows.push(e); appendFileSync(ledgerFile, `${JSON.stringify(e)}\n`); };
    const deps = { dir, queue, ledger, ledgerFile, now: () => at + 60_000, readCurrent: () => pr, facts: async () => new Map([[7, pr]]) };
    const limits = { cap: 3, tickMs: 1000, windowMs: 3_600_000 };
    const intake = createGreenIntake(deps, limits);
    for (let i = 0; i < 20; i++) await intake.sweep();
    const drafts = () => rows.filter(r => r.why === 'draft');
    expect(drafts()).toHaveLength(1);
    expect(drafts()[0]).toMatchObject({ event: 'train.green-intake-skip', pr: 7, head: head.slice(0, 12) });
    // a serve restart replays the ledger: the same PR@head is not logged again
    const restarted = createGreenIntake(deps, limits);
    for (let i = 0; i < 5; i++) await restarted.sweep();
    expect(drafts()).toHaveLength(1);
    expect(queue.snapshot()).toBe('');
    // ready → the receipt (never marked seen) boards on the next sweep
    pr = { ...pr, draft: false };
    await restarted.sweep();
    expect(queue.snapshot()).toBe('7|p1 green-intake head=cccccccccccc receipt=7-cccccccccccc-fixture green=2026-12-17T00:00Z\n');
    expect(readFileSync(ledgerFile, 'utf8').split('\n').filter(l => l.includes('"why":"draft"'))).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('diagnosis shares the intake verdict: culprit · receipt predates departure · repeat-cap are named, a clean car is not', () => {
  const t = (iso: string) => Date.parse(iso);
  const h = (c: string) => c.repeat(40);
  const log = [
    // #46038: boarded, then the combined check went red with it alone → culprit ⊕ parked (departure)
    { at: '2026-12-15T00:50:00.000Z', event: 'train.green-intake', pr: 46038, head: h('a').slice(0, 12), receipt: 'r1', receiptAt: t('2026-12-15T00:40:00Z'), repeats: 0 },
    { at: '2026-12-15T01:01:21.177Z', event: 'train.culprit', pr: 46038, head: h('a'), why: 'combined check red with this car alone on main e53b95952beb (train 1)' },
    { at: '2026-12-15T01:01:22.000Z', event: 'train.parked', pr: 46038, head: h('a'), why: 'culprit' },
    // #46500: parked (left the train) after its receipt — no culprit row
    { at: '2026-12-16T10:00:00.000Z', event: 'train.parked', pr: 46500, head: h('b'), why: 'needs-merge' },
    // #41893: three re-admissions = cap 3
    ...[1, 2, 3].map(n => ({ at: `2026-12-13T0${n}:00:00.000Z`, event: 'train.green-intake', pr: 41893, head: h('d').slice(0, 12), receipt: `r${n}`, receiptAt: t(`2026-12-13T0${n}:00:00Z`) - 1, repeats: n })),
    { at: '2026-12-14T00:34:09.362Z', event: 'train.human', pr: 41893, why: 'repeat-cap', cardPending: false },
  ].map(r => JSON.stringify(r)).join('\n');
  const blocked = intakeBlockers(log, 3, [
    { pr: 46038, head: h('a'), receiptAt: t('2026-12-15T00:40:00Z') },
    { pr: 46500, head: h('b'), receiptAt: t('2026-12-16T09:00:00Z') },
    { pr: 41893, head: h('d'), receiptAt: t('2026-12-14T05:00:00Z') },
    { pr: 47000, head: h('e'), receiptAt: t('2026-12-16T09:00:00Z') },
  ]);
  expect(blocked.get(46038)).toStartWith('culprit @aaaaaaaaaaaa: combined check red with this car alone on main');
  expect(blocked.get(46500)).toStartWith('receipt predates departure @bbbbbbbbbbbb');
  expect(blocked.get(41893)).toBe('repeat-cap: 3 GREEN re-admissions ≥ cap 3 (human card sent)');
  expect(blocked.has(47000)).toBe(false);
  // a NEW pregate GREEN after the culprit run is the way back — not blocked
  const fresh = intakeBlockers(log, 3, [{ pr: 46038, head: h('a'), receiptAt: t('2026-12-15T02:00:00Z') }]);
  expect(fresh.has(46038)).toBe(false);
  // a new head after the culprit is judged on its own
  expect(intakeBlockers(log, 3, [{ pr: 46038, head: h('f'), receiptAt: t('2026-12-15T00:30:00Z') }]).has(46038)).toBe(false);
});
