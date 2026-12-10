// REQ-LAND-REPAIR-AUTOCLOSE-ON-MERGE — replays:
// "요구 원장 LAND-REPAIR-<PR> 요구는 수리 대상 PR 이 MERGED 면 스스로 닫힌다"
// Drives REAL requirement-loop (`seedRequirements`, `reconcileP0Closures`, `runRequirementTurnEnd`) + `parseMergeLog`:
//   1) Missing old-version (0.4.5) LAND-REPAIR-<PR> P0 rows whose PR is MERGED auto-close with `{ kind: 'pr', number }`
//   2) Current-version (0.4.11) LAND-REPAIR-<PR> P0 rows without `pr` on the cell fact also auto-close when PR is MERGED
//   3) Over a 24h window of ticks, 0 merged LAND-REPAIR-<PR> rows ever appear in requirement-loop continuations
//   4) Edge (E1): unmerged LAND-REPAIR-<PR>, non-repair missing P0 cells, and already-final rows behave identically to main
import { join } from 'node:path';
import {
  emptyStore,
  readStore,
  requirementStorePath,
  seedRequirements,
  writeStore,
  type P0ClosureFacts,
} from '../../../op-requirements/requirement-loop.js';
import { runRequirementTurnEnd } from '../../../op-requirements/turn-end.js';
import { parseMergeLog } from '../../../release-loop/green-triage.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HOUR_MS = 60 * 60_000;
const HOURS_24 = 24;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function runSeed(root: string, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const offset = seed * 100;
  const oldVersion = '0.4.5';
  const curVersion = '0.4.11';
  const mergedMissingPrs = [41332 + offset, 41428 + offset, 41554 + offset];
  const mergedBlockedPr = 41556 + offset;
  const mergedNoPrFieldPr = 41586 + offset;
  const unmergedPr = 41899 + offset;
  const alreadyClosedPr = 41923 + offset;
  const otherCellId = `CELL-KEEP-${seed}`;

  const t0 = new Date(Date.parse('2026-12-09T00:00:00Z') + seed * 60_000);
  const path = requirementStorePath(root, 'OP');
  const store = emptyStore();

  seedRequirements(store, {
    p0Cells: [
      ...mergedMissingPrs.map((pr) => ({ version: oldVersion, id: `LAND-REPAIR-${pr}`, title: `Repair PR ${pr}`, status: 'yellow' })),
      { version: oldVersion, id: `LAND-REPAIR-${mergedBlockedPr}`, title: `Repair PR ${mergedBlockedPr}`, status: 'yellow' },
      { version: curVersion, id: `LAND-REPAIR-${mergedNoPrFieldPr}`, title: `Repair PR ${mergedNoPrFieldPr}`, status: 'yellow' },
      { version: oldVersion, id: `LAND-REPAIR-${unmergedPr}`, title: `Repair PR ${unmergedPr}`, status: 'yellow' },
      { version: oldVersion, id: otherCellId, title: `Keep ${otherCellId}`, status: 'yellow' },
      { version: oldVersion, id: `LAND-REPAIR-${alreadyClosedPr}`, title: `Repair PR ${alreadyClosedPr}`, status: 'done' },
    ],
  }, t0.toISOString());

  const blockedReq = store.requirements.find((r) => r.id === `p0:${oldVersion}:LAND-REPAIR-${mergedBlockedPr}`);
  if (blockedReq) {
    blockedReq.status = 'blocked';
    blockedReq.blocked = { code: 'SAME_GAP', fingerprint: `${blockedReq.id}#r1`, at: t0.toISOString() };
  }
  const alreadyClosedBefore = store.requirements.find((r) => r.id === `p0:${oldVersion}:LAND-REPAIR-${alreadyClosedPr}`)!;
  const initialClosedRevision = alreadyClosedBefore.revision;
  const initialClosedEvidence = alreadyClosedBefore.evidence;
  writeStore(path, store);

  const allMergedPrs = [...mergedMissingPrs, mergedBlockedPr, mergedNoPrFieldPr, alreadyClosedPr];
  const gitLog = allMergedPrs
    .map((pr) => `${String(pr).padStart(40, '0')}\tLand repair (#${pr})`)
    .join('\n');
  const mergedPrs = new Set(parseMergeLog(gitLog).keys());

  const facts: P0ClosureFacts = {
    cells: [{ version: curVersion, id: `LAND-REPAIR-${mergedNoPrFieldPr}`, status: 'yellow' }],
    mergedPrs,
  };

  const continuedTexts: string[] = [];
  const closedEvents: Array<{ requirementId: string; evidence: string }> = [];

  for (let hour = 0; hour <= HOURS_24; hour++) {
    const now = new Date(t0.getTime() + hour * HOUR_MS);
    await runRequirementTurnEnd({
      seat: 'OP',
      humanTurn: null,
      now: () => now,
      stateRoot: () => root,
      gather: async () => ({
        seed: { p0ClosureFacts: facts },
        waitState: () => 'none',
      }),
      startTurnIfIdle: (text) => {
        continuedTexts.push(text);
        return { opened: true, turnId: `t-${hour}` };
      },
      raiseException: () => undefined,
      postMail: () => undefined,
      coordinatorOf: () => undefined,
      log: (_category, event, data) => {
        if (event === 'closed') {
          closedEvents.push({ requirementId: String(data.requirementId), evidence: String(data.evidence) });
        }
      },
    });
  }

  const after = readStore(path).requirements;
  const expectedMergedIds = [
    ...mergedMissingPrs.map((pr) => ({ id: `p0:${oldVersion}:LAND-REPAIR-${pr}`, pr })),
    { id: `p0:${oldVersion}:LAND-REPAIR-${mergedBlockedPr}`, pr: mergedBlockedPr },
    { id: `p0:${curVersion}:LAND-REPAIR-${mergedNoPrFieldPr}`, pr: mergedNoPrFieldPr },
  ];

  for (const { id, pr } of expectedMergedIds) {
    const req = after.find((r) => r.id === id);
    if (!req || req.status !== 'closed' || req.evidence?.kind !== 'pr' || req.evidence.number !== pr) {
      return fail(
        `merged LAND-REPAIR-${pr} did not auto-close with pr:${pr}`,
        JSON.stringify({ id, req }),
      );
    }
  }

  const mergedInLoop = continuedTexts.filter((text) =>
    expectedMergedIds.some(({ id }) => text.includes(id)),
  );
  if (mergedInLoop.length > 0) {
    return fail(
      'merged LAND-REPAIR requirement appeared in requirement-loop within 24h',
      JSON.stringify({ mergedInLoop }),
    );
  }

  const unmergedReq = after.find((r) => r.id === `p0:${oldVersion}:LAND-REPAIR-${unmergedPr}`);
  if (!unmergedReq || unmergedReq.status === 'closed') {
    return fail('unmerged LAND-REPAIR was unexpectedly closed', JSON.stringify({ unmergedReq }));
  }

  const otherReq = after.find((r) => r.id === `p0:${oldVersion}:${otherCellId}`);
  if (!otherReq || otherReq.status === 'closed') {
    return fail('non-repair missing P0 cell was unexpectedly closed', JSON.stringify({ otherReq }));
  }

  const closedAfter = after.find((r) => r.id === `p0:${oldVersion}:LAND-REPAIR-${alreadyClosedPr}`);
  if (!closedAfter || closedAfter.status !== 'closed' || closedAfter.revision !== initialClosedRevision
    || JSON.stringify(closedAfter.evidence) !== JSON.stringify(initialClosedEvidence)) {
    return fail('already-closed requirement was mutated', JSON.stringify({ closedAfter }));
  }

  return {
    seed,
    autoClosed: expectedMergedIds.length,
    mergedInLoop: mergedInLoop.length,
    closedEvents: closedEvents.length,
    unmergedStatus: unmergedReq.status,
    otherStatus: otherReq.status,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 3; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}`);
    const out = await runSeed(dir, seed);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('req-land-repair-autoclose-on-merge', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REQ-LAND-REPAIR-AUTOCLOSE-ON-MERGE',
    title: 'LAND-REPAIR-<PR> requirements auto-close with pr:<N> evidence when the target PR is MERGED',
    run,
  },
];
