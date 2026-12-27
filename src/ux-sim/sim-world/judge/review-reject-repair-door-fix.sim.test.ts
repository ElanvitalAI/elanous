// TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER — the scene passes on the shipped policies, is registered green, and each old rule restored
// (push on done only · no timeout relaunch · no lease relaunch) turns it RED on exactly its own shape.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runRepairDoorScene, simWorldScenarios } from './review-reject-repair-door-fix.js';

const ROOT = resolve(import.meta.dir, '../../../..');

test('judge/REVIEW-REJECT-REPAIR-DOOR-FIX passes and is registered green', async () => {
  expect(readFileSync(join(ROOT, 'src/ux-sim/worlds/packs/judge/review-reject-repair-door-fix.yaml'), 'utf8')).toContain('id: REVIEW-REJECT-REPAIR-DOOR-FIX');
  const doc = JSON.parse(readFileSync(join(ROOT, 'src/ux-sim/worlds/expect/judge/review-reject-repair-door-fix.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(doc.entries['judge/REVIEW-REJECT-REPAIR-DOOR-FIX']?.expect).toBe('green');
  const r = await runRepairDoorScene();
  if (!r.ok) console.error(r.diff);
  expect(r.ok).toBe(true);
  expect(simWorldScenarios[0]!.id).toBe('REVIEW-REJECT-REPAIR-DOOR-FIX');
}, 60_000);

test('mutations: each old rule restored is RED on its own shape', async () => {
  const push = await runRepairDoorScene('push-done-only');
  // the old call site: nothing reaches the PR branch → the real batch result is a stranded launch → the ledger counts 0/3
  expect([push.ok, push.observed.s1.remoteIsFix, push.observed.ledger.stranded?.result, push.observed.kpi.startsWith('Elan repaired PRs 0 (pushed head with PASS) · repair launches pushed 0/3')]).toEqual([false, false, 'stranded', true]);
  // #47545 r1gx ①: a relaunch clamped to wallclock.max_min again → the 180-min goal relaunches at 180 → RED
  const cap = await runRepairDoorScene('relaunch-clamped-to-max');
  expect([cap.ok, cap.observed.s2cap.timeoutMin]).toEqual([false, cap.observed.s2cap.firstMin]);
  // #47545 r1gx ②: the plan writes no attempt rows → no ledger, KPI 0/0 → RED (the KPI is read from what the plan wrote)
  const skip = await runRepairDoorScene('skip-attempt-record');
  expect([skip.ok, skip.observed.ledger.file, skip.observed.kpi.startsWith('Elan repaired PRs 0 (pushed head with PASS) · repair launches pushed 0/0')]).toEqual([false, false, true]);
  // ② every finished launch recorded as pushed (with the old call site: a gate-failed launch that pushed nothing counts) → RED
  const lie = await runRepairDoorScene('record-failed-as-pushed');
  expect([lie.ok, lie.observed.kpi.startsWith('Elan repaired PRs 0 (pushed head with PASS) · repair launches pushed 3/3')]).toEqual([false, true]);
  const timeout = await runRepairDoorScene('no-timeout-relaunch');
  expect([timeout.ok, timeout.observed.s2.kind]).toEqual([false, 'handed']);
  const lease = await runRepairDoorScene('no-lease-relaunch');
  expect([lease.ok, lease.observed.s3.kind]).toEqual([false, 'handed']);
  // #47545 OP decision: drop the policy line «absence does not cover a repair-push head» → the marked head lands unreviewed → RED
  const rule = await runRepairDoorScene('no-repair-push-rule');
  expect([rule.ok, rule.observed.s5.absenceMarked, rule.observed.s5.absenceOrdinary]).toEqual([false, true, true]);
  // #47545 r4: the head-only read lets an author's push on top of the marked repair ride the absence window → RED
  const headOnly = await runRepairDoorScene('mark-head-only');
  expect([headOnly.ok, headOnly.observed.s5.absenceMarked, headOnly.observed.s5.absenceStackedOnMark]).toEqual([false, false, true]);
  // #47545 r1c: let an earlier same-diff PASS carry to the marked head again → it is admitted before its own clear → RED
  const carry = await runRepairDoorScene('repair-carry-allowed');
  expect([carry.ok, carry.observed.s6.beforeOwnClear, carry.observed.s6.afterOwnClear]).toEqual([false, true, true]);
  // #47545 r1d: an unreadable mark outside the absence window carrying the earlier PASS again (the r1c rule) → RED
  const outside = await runRepairDoorScene('null-carry-outside-window');
  expect([outside.ok, outside.observed.s6.unreadableOutsideBefore, outside.observed.s6.noFailOutsideBefore]).toEqual([false, true, true]);
  // #47545 r1e: an own-clear-only head taking the early «review not required» again → docs-only / no-absence-row admitted unreviewed → RED
  const early = await runRepairDoorScene('own-only-early-admit');
  // (in the window repairPushNeed already asks the review before docs-only — the gaps were outside it and with no absence row)
  expect([early.ok, early.observed.s6.docsInWindow[0], early.observed.s6.docsOutsideWindow[0], early.observed.s6.noAbsenceRow[0]]).toEqual([false, false, true, true]);
}, 180_000);
