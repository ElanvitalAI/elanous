// MAIN-TYPES-BECOME-GOALS — every measured round of checkMainTypes puts open errors into prioritised bundles with explicit goalIds
// so repair goals enter the ledger or its queue at once without waiting for the inbox sweep.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { dropConductorLock, takeConductorLock } from '../../../kit/fleet-conductor/conductor-lock.js';
import { withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import { takeGoalQueue, waitingGoals } from '../../../kit/fleet-conductor/goal-queue.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { checkMainTypes, mainTypesPath, type MainTypesIo, type MainTypesLand } from '../../../land-graph/train/main-types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-BECOME-GOALS',
  title: 'Measured main type errors become bundled repair goals immediately without a sweep',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'types-goals-'));
    const cDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const now = new Date('2026-12-23T00:00:00Z');
    let currentErrors: string[] = [];
    let currentLands: MainTypesLand[] = [];
    let unmeasured = false;
    let checkDelayMs = 0;

    const io: MainTypesIo = {
      clock: () => new Date(now),
      lands: () => currentLands,
      check: async () => {
        if (checkDelayMs) await new Promise(r => setTimeout(r, checkDelayMs));
        return unmeasured ? undefined : { errors: currentErrors, host: 'sim-server' };
      },
    };
    const next = (head: string) => { now.setTime(+now + 11 * 60_000); return checkMainTypes(root, head, io); };
    const openRows = () => failures(root).filter(r => !r.closed && r.ref?.startsWith('main-types:'));
    const mainGoals = () => Object.values(readLedger({ dir: cDir }).goals).filter(g => g.id.startsWith('MAIN-TYPES-'));

    // Baseline clean round
    await checkMainTypes(root, sha(0), io);

    // C1: 30 errors in 20 files (1 syntax in src/ux-sim, 3 apps/scripts/release-loop, 12 src/, 4 src/ux-sim)
    const syntaxFile = 'src/ux-sim/syntax.ts';
    const syntaxErr = `${syntaxFile}: error TS1005: ';' expected.`;
    const custFiles = ['apps/pwa/a.ts', 'apps/pwa/b.ts', 'scripts/release-loop/c.ts'];
    const custErrs = custFiles.flatMap(f => [`${f}: error TS2322: bad type 1`, `${f}: error TS2345: bad arg 2`]);
    const srcFiles = Array.from({ length: 12 }, (_, i) => `src/mod/f${String(i + 1).padStart(2, '0')}.ts`);
    const srcErrs = srcFiles.flatMap((f, i) => i < 5 ? [`${f}: error TS2322: mismatch a`, `${f}: error TS2339: missing b`] : [`${f}: error TS2322: mismatch a`]);
    const simFiles = ['src/ux-sim/u1.ts', 'src/ux-sim/u2.ts', 'src/ux-sim/u3.ts', 'src/ux-sim/u4.ts'];
    const simErrs = [`${simFiles[0]}: error TS2322: sim1`, `${simFiles[0]}: error TS2322: sim2`, `${simFiles[1]}: error TS2322: sim3`, `${simFiles[2]}: error TS2322: sim4`, `${simFiles[3]}: error TS2322: sim5`, `${simFiles[3]}: error TS2322: sim6`];

    const all30 = [syntaxErr, ...custErrs, ...srcErrs, ...simErrs];
    const all20 = [syntaxFile, ...custFiles, ...srcFiles, ...simFiles];
    currentErrors = [...all30];
    currentLands = [{ sha: sha(1), pr: 101, files: all20 }];
    const c1Verdict = await next(sha(1));
    const c1Rows = openRows();
    const c1Goals = mainGoals();
    const firstRow = c1Rows[0];
    const firstGoal = firstRow?.goalId ? readLedger({ dir: cDir }).goals[firstRow.goalId] : undefined;
    const errorGoalHits = all30.map(err => c1Goals.filter(g => (g.goal ?? '').includes(err)).length);
    const fileGoalHits = all20.map(f => c1Goals.filter(g => (g.goal ?? '').includes(f)).length);
    const c1Ok = c1Verdict === 'new-errors' && c1Rows.length === 4 && c1Goals.length === 4
      && firstRow?.priority === 'P0' && !!firstGoal?.goal?.includes(syntaxErr) && !firstGoal?.goal?.includes('apps/pwa/a.ts')
      && errorGoalHits.every(n => n === 1) && fileGoalHits.every(n => n === 1);

    // C2: repair of the syntax bundle lands -> its row closes, the other 3 stay open, no second goal made
    currentErrors = [...custErrs, ...srcErrs, ...simErrs];
    currentLands = [{ sha: sha(2), pr: 102, files: [syntaxFile] }];
    await next(sha(2));
    const c2Open = openRows();
    const c2Closed = failures(root).filter(r => r.closed !== undefined && r.ref?.startsWith('main-types:'));
    const c2Ok = c2Closed.length === 1 && c2Open.length === 3 && mainGoals().length === 4;

    // E1: ledger is held during the round -> goal is queued, then appears when ledger is free
    const extraErr = 'src/extra.ts: error TS2322: extra fail';
    currentErrors = [...custErrs, ...srcErrs, ...simErrs, extraErr];
    currentLands = [{ sha: sha(3), pr: 103, files: ['src/extra.ts'] }];
    const lock = takeConductorLock({ dir: cDir, runId: 'sim-holder', now: new Date(now), staleMin: 10 });
    await next(sha(3));
    const extraRow = openRows().find(r => r.line.includes('src/extra.ts'));
    const queuedBeforeFree = !!extraRow?.goalId && waitingGoals(cDir).has(extraRow.goalId) && !readLedger({ dir: cDir }).goals[extraRow.goalId];
    dropConductorLock(cDir, 'sim-holder');
    withConductorLock(cDir, 'sim-take', new Date(now), 10, l => {
      const took = takeGoalQueue(cDir, l.goals, 10);
      took.settle();
    });
    const inLedgerAfterFree = !!extraRow?.goalId && !waitingGoals(cDir).has(extraRow.goalId) && !!readLedger({ dir: cDir }).goals[extraRow.goalId];
    const e1Ok = lock.ok && queuedBeforeFree && inLedgerAfterFree;

    // E2: a bundle's goal ended and its error is still on a newer main -> new goal up to 3 times; 4th time stays open P0
    const endGoal = (goalId: string) => {
      now.setTime(+now + 1000);
      withConductorLock(cDir, 'sim-end', new Date(now), 10, l => {
        const g = l.goals[goalId];
        if (g) { g.status = 'done'; g.at = now.toISOString(); }
      });
    };
    const g1 = extraRow!.goalId!;
    endGoal(g1);
    currentLands = [{ sha: sha(4), pr: 104, files: ['src/extra.ts'] }];
    await next(sha(4));
    const g2 = openRows().find(r => r.line.includes('src/extra.ts'))?.goalId;
    endGoal(g2!);
    currentLands = [{ sha: sha(5), pr: 105, files: ['src/extra.ts'] }];
    await next(sha(5));
    const g3 = openRows().find(r => r.line.includes('src/extra.ts'))?.goalId;
    endGoal(g3!);
    currentLands = [{ sha: sha(6), pr: 106, files: ['src/extra.ts'] }];
    await next(sha(6));
    const row4 = openRows().find(r => r.line.includes('src/extra.ts'));
    const extraGoals = mainGoals().filter(g => (g.goal ?? '').includes('src/extra.ts'));
    const e2Ok = !!g2 && g2 !== g1 && !!g3 && g3 !== g2 && extraGoals.length === 3
      && row4?.goalId === g3 && row4.priority === 'P0' && !!row4.decision?.includes('Max 3 repair bundles');

    // E3: unmeasured round changes nothing, and two rounds at once never make two goals or close anything
    unmeasured = true;
    currentErrors = [];
    const goalsBeforeE3 = mainGoals().length, openBeforeE3 = openRows().length;
    const uVerdict = await next(sha(7));
    unmeasured = false;
    currentErrors = [...custErrs, ...srcErrs, ...simErrs, extraErr];
    checkDelayMs = 80;
    const [r1, r2] = await Promise.all([next(sha(8)), checkMainTypes(root, sha(9), io)]);
    checkDelayMs = 0;
    const e3Ok = uVerdict === 'unmeasured' && mainGoals().length === goalsBeforeE3 && openRows().length === openBeforeE3
      && ((r1 === 'skipped') !== (r2 === 'skipped'));

    // E4: adding error B to a file with an open bundle for A, then fixing A, leaves B as an open repair
    const sameErrA = 'src/samefile.ts: error TS2322: error A';
    const sameErrB = 'src/samefile.ts: error TS2345: error B';
    currentErrors = [...custErrs, ...srcErrs, ...simErrs, extraErr, sameErrA];
    currentLands = [{ sha: sha(10), pr: 110, files: ['src/samefile.ts'] }];
    await next(sha(10));
    const rowA = openRows().find(r => r.line.includes('src/samefile.ts'));
    currentErrors = [...custErrs, ...srcErrs, ...simErrs, extraErr, sameErrA, sameErrB];
    currentLands = [{ sha: sha(11), pr: 111, files: ['src/samefile.ts'] }];
    await next(sha(11));
    currentErrors = [...custErrs, ...srcErrs, ...simErrs, extraErr, sameErrB];
    currentLands = [{ sha: sha(12), pr: 112, files: ['src/samefile.ts'] }];
    await next(sha(12));
    const rowAClosed = !!rowA && failures(root).find(r => r.id === rowA.id)?.closed !== undefined;
    const rowB = openRows().find(r => r.line.includes('src/samefile.ts'));
    const goalB = rowB?.goalId ? readLedger({ dir: cDir }).goals[rowB.goalId] : undefined;
    const e4Ok = rowAClosed && !!rowB && !!goalB?.goal?.includes(sameErrB);

    // E5: pre-deploy last.open row that already has a goalId is preserved in bundles and auto-closes when its error is fixed
    const root2 = mkdtempSync(join(ctx.universeRoot, 'types-legacy-'));
    const legacyErr = 'src/legacy.ts: error TS2322: legacy error';
    const legacyGoalId = 'LEGACY-GOAL-201';
    const legacyRow = await submitFailure('Main has new type errors from #201', {
      kind: 'loop', ref: 'main-types:201', by: 'TRAIN-MANAGER', head: sha(20), goalId: legacyGoalId, evidence: legacyErr,
    }, root2, +now);
    writeJsonAtomic(mainTypesPath(root2), {
      commit: sha(20), at: now.toISOString(), errors: [legacyErr], open: [{ id: legacyRow.id, pr: 201, errors: [legacyErr] }],
    });
    let legacyErrors = [legacyErr];
    let legacyLands: MainTypesLand[] = [{ sha: sha(21), pr: 202, files: ['src/other.ts'] }];
    const io2: MainTypesIo = { clock: () => new Date(now), lands: () => legacyLands, check: async () => ({ errors: legacyErrors, host: 'sim-server' }) };
    now.setTime(+now + 11 * 60_000);
    await checkMainTypes(root2, sha(21), io2);
    const stateAfterMigrate = readJson<{ bundles?: { id: string; goalId: string }[] }>(mainTypesPath(root2));
    const preservedInBundles = !!stateAfterMigrate?.bundles?.some(b => b.id === legacyRow.id && b.goalId === legacyGoalId);
    const legacyStillOpen = failures(root2).find(r => r.id === legacyRow.id)?.closed === undefined;
    const noDupLegacy = failures(root2).filter(r => r.closed === undefined && r.ref?.startsWith('main-types:')).length === 1;
    legacyErrors = [];
    legacyLands = [{ sha: sha(22), pr: 203, files: ['src/legacy.ts'] }];
    now.setTime(+now + 11 * 60_000);
    await checkMainTypes(root2, sha(22), io2);
    const closedAfterFix = failures(root2).find(r => r.id === legacyRow.id)?.closed !== undefined;
    const e5Ok = preservedInBundles && legacyStillOpen && noDupLegacy && closedAfterFix;

    const got = { c1Ok, c2Ok, e1Ok, e2Ok, e3Ok, e4Ok, e5Ok };
    ctx.recorder.event('main-types-become-goals', got);
    return c1Ok && c2Ok && e1Ok && e2Ok && e3Ok && e4Ok && e5Ok ? { ok: true } : simWorldFailure(JSON.stringify(got));
  },
}];
