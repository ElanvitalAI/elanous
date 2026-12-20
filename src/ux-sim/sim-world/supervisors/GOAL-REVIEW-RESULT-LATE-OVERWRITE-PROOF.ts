// GOAL-REVIEW-RESULT-LATE-OVERWRITE-PROOF — REVIEW-RESULT-LATE-OVERWRITE (0.4.21).
// Start order breaks ties, but an unresolved FAIL must block landing even when it finishes late.
// Synthetic review rows enter the real persistence and admission paths.
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { persistReviewedResult, sameHeadStoredFails } from '../../../agent-substrate/self-review-cli.js';
import { createLiveReviewHold, LATE_OLDER_REVIEW_SCOPE, parseScopedReviewFile } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const T0 = Date.parse('2026-12-18T10:00:00.000Z');
const row = (reviewer: string, startMin: number, durationS: number, verdict: string) => ({
  pr: '47893', headCommit: HEAD, currentHeadCommit: HEAD, stale: false, reviewed: true, verdict, reviewer,
  mustFix: verdict === 'fail' ? ['late finding'] : [], shouldFix: [],
  at: new Date(T0 + startMin * 60_000 + durationS * 1000).toISOString(), reviewDurationMs: durationS * 1000,
});
const save = (dir: string, enriched: Record<string, unknown>) => persistReviewedResult({ enriched, pinnedHead: HEAD, pr: '47893',
  canonicalResultPath: join(dir, `pr-47893-${HEAD.slice(0, 12)}.json`), normalized: { result: enriched, count: 0 }, lessonSignal: false });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-RESULT-LATE-OVERWRITE-PROOF',
  title: 'A late older PASS stays scoped while a late unresolved FAIL blocks landing',
  async run(ctx) {
    // An older PASS cannot overwrite a newer PASS.
    const a = join(ctx.universeRoot, 'late'); mkdirSync(a, { recursive: true });
    await save(a, row('second', 5, 120, 'pass'));
    const late = await save(a, row('first', 0, 1161, 'pass'));
    const head = JSON.parse(readFileSync(join(a, `pr-47893-${HEAD.slice(0, 12)}.json`), 'utf8')) as { reviewer?: string };
    const scoped = readdirSync(a).filter((n) => parseScopedReviewFile(n)?.kind === LATE_OLDER_REVIEW_SCOPE);
    if (head.reviewer !== 'second' || late.scope !== LATE_OLDER_REVIEW_SCOPE || scoped.length !== 1)
      return simWorldFailure(JSON.stringify({ head: head.reviewer, scope: late.scope ?? null, files: readdirSync(a) }), 'the later-started second verdict stays · the late first row sits beside it, scoped');
    // ② the normal order: an earlier-started review saved first, a later-started one finishing last replaces it
    const b = join(ctx.universeRoot, 'normal'); mkdirSync(b, { recursive: true });
    // (a pass never lowers an open same-head FAIL — REVIEW-SAME-HEAD-FULL-NO-LOWER — so the normal order here is pass → stricter fail)
    await save(b, row('first', 0, 60, 'pass'));
    const next = await save(b, row('second', 5, 60, 'fail'));
    const headB = JSON.parse(readFileSync(join(b, `pr-47893-${HEAD.slice(0, 12)}.json`), 'utf8')) as { reviewer?: string };
    if (headB.reviewer !== 'second' || next.scope !== undefined)
      return simWorldFailure(JSON.stringify({ head: headB.reviewer, scope: next.scope ?? null }), 'a later-started review finishing last replaces the verdict as before');
    // M2: the same timing with a blocking finding must reverse admission.
    const configRoot = join(ctx.universeRoot, 'blocking');
    const dir = join(configRoot, 'review-results');
    const hold = createLiveReviewHold({ configRoot, stateRoot: join(configRoot, 'state'), accept: () => true,
      carries: () => ({ same: false, unmeasured: false, reason: 'independent head' }),
      postLand: () => true, nowIso: () => '2026-12-18T10:22:00Z' });
    const admission = () => hold.admission({ number: 47893, head: HEAD, title: 'Review timing', labels: [],
      files: ['src/atelier/canvas-view.ts'] }, null, null);
    await save(dir, row('second', 5, 120, 'pass'));
    const before = admission();
    if (!before.admit) return simWorldFailure(JSON.stringify(before), 'the initial PASS admits this head');
    const failed = await save(dir, { ...row('first', 0, 1161, 'fail'), findings: [{ text: 'late finding', class: 'core' }] });
    const after = admission();
    const stored = sameHeadStoredFails(dir, '47893', HEAD);
    if (!stored.some(f => f.open.includes('late finding')))
      return simWorldFailure(JSON.stringify({ stored, scope: failed.scope }), 'the same-head reader sees the late MUST-FIX');
    if (after.admit || after.cls !== 'review-fail' || !after.why.includes('late finding') || failed.scope !== undefined)
      return simWorldFailure(JSON.stringify({ after, scope: failed.scope }), 'the late open core finding blocks landing');
    const retry = await save(dir, row('second', 20, 60, 'pass'));
    if (retry.scope !== 'same-head-rereview' || admission().admit)
      return simWorldFailure(JSON.stringify(retry), 'a later PASS cannot clear the open finding on unchanged code');
    // M1: both saves used to read the seed PASS before either published its result.
    const concurrent = join(ctx.universeRoot, 'concurrent');
    const seed = await save(concurrent, row('seed', 0, 60, 'pass'));
    const blocking = { ...row('blocking', 5, 120, 'fail'), findings: [{ text: 'late finding', class: 'core' }] };
    const [fail, pass] = await Promise.all([save(concurrent, blocking), save(concurrent, row('clear', 6, 60, 'pass'))]);
    const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as { reviewer: string };
    const kept = read(seed.path).reviewer;
    const serialized = kept === 'blocking' && fail.path === seed.path && pass.scope === 'same-head-rereview'
      && read(pass.path).reviewer === 'clear';

    // M2: only the route has an open finding. Neither existing file should change.
    const routed = join(ctx.universeRoot, 'routed');
    const current = await save(routed, row('current', 5, 120, 'pass'));
    const route = join(routed, `route-secondary-47893-${HEAD.slice(0, 12)}.json`);
    await persistReviewedResult({ enriched: blocking, pinnedHead: HEAD, pr: '47893', canonicalResultPath: route,
      normalized: { result: blocking, count: 1 }, lessonSignal: false });
    const original = [current.path, route].map(path => readFileSync(path, 'utf8'));
    const older = await save(routed, { ...blocking, ...row('older', 0, 1161, 'fail') });
    const preserved = older.scope === LATE_OLDER_REVIEW_SCOPE && read(older.path).reviewer === 'older'
      && [current.path, route].every((path, i) => readFileSync(path, 'utf8') === original[i]);
    if (!serialized || !preserved)
      return simWorldFailure(JSON.stringify({ serialized, kept, preserved, routedHead: read(current.path).reviewer }),
        'concurrent PASS stays scoped after FAIL, and a route FAIL keeps the late FAIL beside the head');
    ctx.recorder.event('review-late-overwrite', { kept: head.reviewer, scoped: scoped[0] });
    return { ok: true };
  },
}];
