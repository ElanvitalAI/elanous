// JUDGE-LANDED-HEAD-REVIEW-CARRY (0.4.18 P0 · 12-17): the judge's review_core at a PR's LANDED head.
// core  = a merge-only landed head with no review of its own takes the review of the identity-equal older head (12-17: 9 Windows PRs
//         landed on a carried review and never settled) · a fixed core finding whose scene is registered nowhere is named.
// edges = unmeasured identity / a changed own diff never carry (fail closed) · a review AT the landed head wins over any carry ·
//         a review in a rotated ledger generation is still carried · a world-prefixed scene label keeps its scene.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { parseReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { contractReviewAtLanded, reviewCarryDoor } from '../../../kit/requirement-judge/contract-review.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { recordReviewResult, REVIEW_STAGE } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-LANDED-HEAD-REVIEW-CARRY',
  title: 'review_core at the landed head: a merge-only head carries the older review · unmeasured or changed never carries · absent scenes are named',
  async run(ctx) {
    const root = ctx.universeRoot;
    const io = liveReviewIo(root);
    if (!io) return { ok: false, diff: 'review stage policy unreadable' };
    const model = resourceFacts().review.primary;
    const base = 81_000 + ctx.seed * 10;
    const h = (c: string) => c.repeat(40);
    const record = (pr: number, head: string, verdict: string, findings: unknown[]) => recordReviewResult(io, {
      pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict, securityFindings: [], findings,
    } as Parameters<typeof recordReviewResult>[1], new Date()).ok;
    const edge = { text: 'add a regression scene for the empty profile', class: 'edge' as const };
    // identity door stand-in: «a→b» pairs the test declares same / different / unmeasured (the door itself is #47394's)
    const door = (table: Record<string, IdentityMatch>) => (o: string, n: string): IdentityMatch =>
      table[`${o[0]}>${n[0]}`] ?? { same: false, unmeasured: false, reason: 'PR-own diff changed' };
    const same: IdentityMatch = { same: true, via: 'own-content', patchId: 'p' };
    const unmeasured: IdentityMatch = { same: false, unmeasured: true, reason: 'old: head unreadable' };
    const registered = (s: string) => s === 'REAL-SCENE';

    // core ① — review clean at old head a · landed head b (merge-only, same change) → carried, clear
    if (!record(base + 1, h('a'), 'warn', [edge])) return { ok: false, diff: 'record 1 failed' };
    const c1 = contractReviewAtLanded(root, base + 1, h('b'), { carries: door({ 'a>b': same }), sceneRegistered: registered });
    if (c1.reviewCoreClear !== true || c1.reviewCarriedFrom !== h('a')) return { ok: false, diff: `merge-only carry: clear ${c1.reviewCoreClear} from ${c1.reviewCarriedFrom} (want true from ${h('a')})` };
    // without the door (the old behaviour) the same landed head stays unclear — the scene measures the carry, not the review
    const c1old = contractReviewAtLanded(root, base + 1, h('b'), {});
    if (c1old.reviewCoreClear !== false) return { ok: false, diff: 'no door still cleared the landed head' };

    // edge ② — identity unmeasured → no carry (fail closed) and the why says so
    const c2 = contractReviewAtLanded(root, base + 1, h('b'), { carries: door({ 'a>b': unmeasured }) });
    if (c2.reviewCoreClear !== false || !/unmeasured/.test(c2.reviewCarryWhy ?? '')) return { ok: false, diff: `unmeasured: clear ${c2.reviewCoreClear} why ${c2.reviewCarryWhy}` };
    // edge ③ — own diff changed → no carry
    const c3 = contractReviewAtLanded(root, base + 1, h('b'), { carries: door({}) });
    if (c3.reviewCoreClear !== false || !/PR-own diff changed/.test(c3.reviewCarryWhy ?? '')) return { ok: false, diff: `changed: clear ${c3.reviewCoreClear} why ${c3.reviewCarryWhy}` };

    // edge ④ — a review AT the landed head (open core) wins over a clean older review
    if (!record(base + 4, h('c'), 'warn', [edge])) return { ok: false, diff: 'record 4a failed' };
    if (!record(base + 4, h('d'), 'fail', [{ text: 'wrong total', class: 'core', scene: 'CORE-TOTAL' }])) return { ok: false, diff: 'record 4b failed' };
    const c4 = contractReviewAtLanded(root, base + 4, h('d'), { carries: door({ 'c>d': same }) });
    if (c4.reviewCoreClear !== false || c4.reviewCarriedFrom) return { ok: false, diff: `landed review must win: clear ${c4.reviewCoreClear} from ${c4.reviewCarriedFrom}` };

    // core ⑤ — fixed core findings, one scene registered nowhere, one with no scene → named as absent (never a silent wait)
    if (!record(base + 5, h('e'), 'warn', [{ text: 'cap drops files', class: 'core', scene: 'GHOST-SCENE', fixed: true },
      { text: 'path read null', class: 'core', fixed: true }, { text: 'kept', class: 'core', scene: 'REAL-SCENE', fixed: true }])) return { ok: false, diff: 'record 5 failed' };
    const c5 = contractReviewAtLanded(root, base + 5, h('e'), { sceneRegistered: registered });
    const absent = [...(c5.reviewSceneAbsent ?? [])].sort().join(',');
    if (c5.reviewCoreClear !== false || absent !== '(none),GHOST-SCENE') return { ok: false, diff: `scene absent: clear ${c5.reviewCoreClear} absent [${absent}] (want [(none),GHOST-SCENE])` };

    // Drive the real judge tick with the review result above, not a manufactured refusal.
    const repo = resolve(import.meta.dir, '../../../..');
    const scene = 'JUDGE-LANDED-HEAD-REVIEW-CARRY';
    const pr5 = base + 5;
    const id = 'CARRY-REFUSAL';
    const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' } as const;
    const cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr5} merged`, doneCriterion: 'The scene passes on the landed head',
      contract: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'review core', security4: 'none', proof }],
        edges: [{ id: 'E1', case: 'review edge', expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'review ledger', proof }] } };
    const focused = 'src/judge-butler/judge-tick-complete.sim.test.ts';
    const facts = new Map<number, PrFacts>([[pr5, { pr: pr5, merged: true, landedHead: h('e'), files: ['src/judge-butler/body.ts', focused], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, ...c5, securityClear: true,
      receipt: { head: h('e'), dir: `PREGATE-GREEN/${pr5}-${h('e').slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: [focused] } }]]);
    const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr5}-${h('e').slice(0, 12)}-s${seed}-${scene}`,
      summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: scene, engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
    const ports: ButlerPorts = { memory: fileMemory(join(root, 'refusal-memory')), merged: new Set([pr5]), readCell: () => cell, freshFacts: () => facts,
      sign: () => { throw new Error('unexpected signature'); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'receipt present' })) }),
      simSummaries: () => summaries, prSimSummaries: () => [], simSourceAt: (_head, path) => readFileSync(join(repo, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    // The refusal must exercise carry too: the findings are on e, with no review on landed head 3.
    const carried5 = contractReviewAtLanded(root, pr5, h('3'), { carries: door({ 'e>3': same }), sceneRegistered: registered });
    if (carried5.reviewCoreClear !== false || carried5.reviewCarriedFrom !== h('e') || carried5.reviewSceneAbsent?.join(',') !== 'GHOST-SCENE,(none)')
      return { ok: false, diff: `carried absent scenes: expected blocked from ${h('e')} with GHOST-SCENE,(none); observed ${JSON.stringify(carried5)}` };
    const carriedFacts = new Map<number, PrFacts>([[pr5, { ...facts.get(pr5)!, landedHead: h('3'), ...carried5,
      receipt: { ...facts.get(pr5)!.receipt!, head: h('3'), dir: `PREGATE-GREEN/${pr5}-${h('3').slice(0, 12)}-sim` } }]]);
    const carriedSummaries = summaries.map(s => ({ ...s, runId: s.runId.replace(h('e').slice(0, 12), h('3').slice(0, 12)) }));
    // The external reader quotes actual checks, rather than answering with an ungrounded model response.
    const sceneChecks: Record<string, string> = { C1: 'if (c1.reviewCoreClear !== true', E1: 'if (c2.reviewCoreClear !== false', U1: 'if (c3.reviewCoreClear !== false' };
    const carriedPorts: ButlerPorts = { ...ports, freshFacts: () => carriedFacts, simSummaries: () => carriedSummaries,
      judgeCriterion: async input => input.sceneReview ? ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({
        id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'],
        reason: input.evidence[0]!.text.split('\n').find(line => line.includes(sceneChecks[q.id] ?? 'NO-SUCH-CHECK'))?.trim() ?? '',
      })) }) : ports.judgeCriterion!(input) };
    const policies = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: join(repo, 'graphs/triggers') }).compiled?.policies ?? {};
    const report = await withPolicies(policies, () => runTick({ now: new Date('2026-12-17T10:00:00Z'), version: '0.4.25', build: 'b'.repeat(40),
      cells: [cell], prFacts: carriedFacts, holds: [], blocks: [], hands: [] }, carriedPorts));
    const refusal = report.signRefused.find(row => row.cell === id)?.why;
    const expectedAbsent = `#${pr5} 장면 부재 GHOST-SCENE · (none)`;
    if (!refusal?.includes(expectedAbsent)) return { ok: false, diff: `C1 refusal must contain ${JSON.stringify(expectedAbsent)}; observed ${JSON.stringify(refusal ?? null)}` };
    if (!refusal?.includes(`#${pr5} 장면 부재`) || !refusal.includes('GHOST-SCENE')) return { ok: false, diff: `C1 refusal missing scene: ${JSON.stringify(report.signRefused)}` };

    // edge ⑥ — the older review rotated out of review.jsonl (10 MB → .1) is still carried
    if (!record(base + 6, h('f'), 'warn', [edge])) return { ok: false, diff: 'record 6 failed' };
    const live = stageLedgerPath(root, REVIEW_STAGE);
    renameSync(live, `${live}.1`);
    if (!record(base + 7, h('9'), 'warn', [edge])) return { ok: false, diff: 'record after rotation failed' };
    const c6 = contractReviewAtLanded(root, base + 6, h('0'), { carries: door({ 'f>0': same }) });
    if (c6.reviewCoreClear !== true || c6.reviewCarriedFrom !== h('f')) return { ok: false, diff: `rotated carry: clear ${c6.reviewCoreClear} from ${c6.reviewCarriedFrom}` };

    // edge ⑦ — a world-prefixed scene label keeps its scene (bare id) and leaves the finding text
    const parsed = parseReviewResult('VERDICT: WARN\nMUST-FIX:\n- [core scene=desktop/WIN-X-PROOF] fsync skipped\n');
    const f = parsed.findings?.find(x => x.text === 'fsync skipped');
    if (f?.scene !== 'WIN-X-PROOF' || f.class !== 'core') return { ok: false, diff: `scene label: ${JSON.stringify(f)} (want scene WIN-X-PROOF · core)` };

    // core ⑧ — the landed head was reviewed, but only the saved review file has it (no ledger row · 12-17 #46890 류) → read, clear
    const results = join(root, 'review-results');
    mkdirSync(results, { recursive: true });
    const saved = (pr: number, head: string, body: Record<string, unknown>) => writeFileSync(join(results, `pr-${pr}-${head.slice(0, 12)}.json`), `${JSON.stringify({ reviewed: true, headCommit: head, ...body })}\n`);
    saved(base + 8, h('8'), { verdict: 'warn', mustFix: [], securityFindings: [], findings: [edge] });
    const c8 = contractReviewAtLanded(root, base + 8, h('8'), {});
    if (c8.reviewCoreClear !== true || c8.reviewFromSavedFile !== true) return { ok: false, diff: `saved landed review: clear ${c8.reviewCoreClear} saved ${c8.reviewFromSavedFile} (want true · true)` };
    // edge ⑨ — a saved file with an open core finding · a file of another head · a waiver file alone → never clear
    saved(base + 9, h('7'), { verdict: 'warn', mustFix: [], findings: [{ text: 'wrong total', class: 'core', scene: 'CORE-TOTAL' }] });
    writeFileSync(join(results, `pr-${base + 10}-${h('6').slice(0, 12)}.json`), `${JSON.stringify({ reviewed: true, headCommit: h('5'), verdict: 'pass', mustFix: [] })}\n`);
    writeFileSync(join(results, `opwaiver-${base + 11}-${h('4').slice(0, 12)}.json`), `${JSON.stringify({ headCommit: h('4'), verdict: 'pass', reviewer: 'OP-waiver' })}\n`);
    const c9 = [contractReviewAtLanded(root, base + 9, h('7'), {}), contractReviewAtLanded(root, base + 10, h('6'), {}), contractReviewAtLanded(root, base + 11, h('4'), {})];
    if (c9.some(r => r.reviewCoreClear !== false)) return { ok: false, diff: `saved-file edges cleared: ${c9.map(r => r.reviewCoreClear).join(',')} (want false,false,false)` };

    // edge ⑩ (#47453 r1 must) — one door judges two PRs; the second PR's heads are not local yet → the door fetches THAT PR's ref
    const g = (cwd: string, ...args: string[]) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 's', GIT_AUTHOR_EMAIL: 's@x', GIT_COMMITTER_NAME: 's', GIT_COMMITTER_EMAIL: 's@x' } }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
    const up = join(root, 'carry-up'); const local = join(root, 'carry-local');
    mkdirSync(up, { recursive: true });
    g(up, 'init', '-q', '-b', 'main'); writeFileSync(join(up, 'base.txt'), 'base\n'); g(up, 'add', '.'); g(up, 'commit', '-qm', 'm0');
    const m0 = g(up, 'rev-parse', 'HEAD');
    const pr = (n: number, file: string): [string, string] => {
      g(up, 'checkout', '-q', '--detach', m0); writeFileSync(join(up, file), `${file}\n`); g(up, 'add', '.'); g(up, 'commit', '-qm', `pr${n}`);
      return [g(up, 'rev-parse', 'HEAD'), ''];
    };
    const [a1] = pr(1, 'one.txt'); const [a2] = pr(2, 'two.txt');
    g(up, 'checkout', '-q', 'main'); writeFileSync(join(up, 'main.txt'), 'main moved\n'); g(up, 'add', '.'); g(up, 'commit', '-qm', 'm1');
    const merged = (a: string, n: number) => { g(up, 'checkout', '-q', '--detach', a); g(up, 'merge', '-q', '--no-edit', 'main'); const b = g(up, 'rev-parse', 'HEAD'); g(up, 'update-ref', `refs/pull/${n}/head`, b); return b; };
    const b1 = merged(a1, 1); const b2 = merged(a2, 2);
    g(up, 'checkout', '-q', 'main');
    g(root, 'clone', '-q', '--no-local', up, local);
    g(local, 'fetch', '-q', 'origin', 'pull/1/head');
    const has = (sha: string) => spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: local }).status === 0;
    if (!has(a1) || !has(b1) || has(a2) || has(b2)) return { ok: false, diff: 'fixture: PR 1 objects must be local and PR 2 objects missing' };
    // Enter the shipped live PR-facts source in a child with its HOME inside the universe.
    // HOME is fixed before imports so HQ_REPO_DIR points to this isolated clone, never the host HQ.
    const home = join(root, 'live-home');
    mkdirSync(join(home, 'elanous-hq'), { recursive: true });
    renameSync(local, join(home, 'elanous-hq', 'repo.git'));
    const isolatedRepo = join(home, 'elanous-hq', 'repo.git');
    if (!record(1, a1, 'pass', []) || !record(2, a2, 'pass', [])) return { ok: false, diff: 'live fixture review recording failed' };
    const moduleUrl = pathToFileURL(resolve(import.meta.dir, '../../../kit/pr-facts/live-sources.ts')).href;
    const script = `import { liveFactsSources } from ${JSON.stringify(moduleUrl)};
const rows = [{ evidence: 'pull/1', contract: {} }, { evidence: 'pull/2', contract: {} }];
const live = liveFactsSources(${JSON.stringify(root)}, '9.9.99', rows, new Map(), { pipeline: () => [] });
const first = live.sources.contractReview(1, ${JSON.stringify(b1)});
const second = live.sources.contractReview(2, ${JSON.stringify(b2)});
console.log(JSON.stringify({ first, second }));`;
    const child = spawnSync(process.execPath, ['-e', script], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home } });
    if (child.status !== 0) return { ok: false, diff: `live facts child failed: ${child.stderr.slice(-1200)}` };
    const measured = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as { first: { reviewCoreClear: boolean; reviewCarriedFrom?: string }; second: { reviewCoreClear: boolean; reviewCarriedFrom?: string } };
    if (measured.first.reviewCoreClear !== true || measured.first.reviewCarriedFrom !== a1 || measured.second.reviewCoreClear !== true || measured.second.reviewCarriedFrom !== a2)
      return { ok: false, diff: `live facts two-PR carry failed: ${JSON.stringify(measured)}` };
    // Recreate the missing-object state for the original direct-door regression below.
    g(root, 'clone', '-q', '--no-local', up, local);
    g(local, 'fetch', '-q', 'origin', 'pull/1/head');
    if (spawnSync('git', ['cat-file', '-e', `${b2}^{commit}`], { cwd: isolatedRepo }).status !== 0)
      return { ok: false, diff: 'live facts did not fetch PR 2 head' };
    if (has(a2) || has(b2)) return { ok: false, diff: 'direct-door fixture: PR 2 objects already local' };
    const carry = reviewCarryDoor(local, root, { store: false, policy: () => ({ ...loadReceiptIdentityPolicy(), mainRef: 'origin/main' }) });
    const r1 = carry(1, a1, b1); const r2 = carry(2, a2, b2);
    if (!r1.same || !r2.same) return { ok: false, diff: `two-PR door: pr1 ${JSON.stringify(r1)} · pr2 ${JSON.stringify(r2)} (want both same — pr2 heads fetched from pull/2/head)` };

    // Measure real Git identities against the same ledger the judge reads. Only review_core travels.
    if (!record(base + 12, a1, 'pass', [edge])) return { ok: false, diff: 'record real review failed' };
    const judge = (head: string) => contractReviewAtLanded(root, base + 12, head, {
      carries: (old, landed) => carry(1, old, landed), sceneRegistered: registered,
    });
    if (!judge(a1).securityClear) return { ok: false, diff: 'fixture lacks old-head security evidence' };
    const mergedReview = judge(b1);
    if (!mergedReview.reviewCoreClear || mergedReview.reviewCarriedFrom !== a1 || mergedReview.securityClear)
      return { ok: false, diff: `merge must carry only review_core: ${JSON.stringify(mergedReview)}` };
    if (judge(b2).reviewCarriedFrom) return { ok: false, diff: 'different Git patch carried' };

    // A world-qualified label survives parsing, ledger rotation and carry to a merge-only head.
    const labeled = parseReviewResult('VERDICT: WARN\nMUST-FIX:\n- [core scene= desktop/GHOST-SCENE] wrong total\n');
    const core = labeled.findings?.find(x => x.text === 'wrong total');
    if (core?.class !== 'core' || core.scene !== 'GHOST-SCENE') return { ok: false, diff: 'spaced scene label lost' };
    if (!record(base + 13, a2, 'warn', [{ ...core, fixed: true }])) return { ok: false, diff: 'record labeled review failed' };
    renameSync(`${live}.1`, `${live}.2`);
    renameSync(live, `${live}.1`);
    const blocked = contractReviewAtLanded(root, base + 13, b2, {
      carries: (old, landed) => carry(2, old, landed), sceneRegistered: registered,
    });
    if (blocked.reviewCoreClear || blocked.reviewCarriedFrom !== a2 || blocked.reviewSceneAbsent?.join() !== core.scene)
      return { ok: false, diff: `missing carried scene: ${JSON.stringify(blocked)}` };

    ctx.recorder.event('judge.review-core.carried', { carried: c1.reviewCarriedFrom, absent: c5.reviewSceneAbsent, rotated: c6.reviewCarriedFrom });
    return { ok: true };
  },
}];
