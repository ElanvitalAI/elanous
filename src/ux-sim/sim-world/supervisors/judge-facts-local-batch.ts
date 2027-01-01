import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { readFirst, triedFacts } from '../../../kit/pr-facts/facts-reader.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { collectLocalFacts, mergedPrsAtOnce } from '../../../kit/pr-facts/local-batch.js';
import { readMetaPr } from '../../../kit/pr-facts/meta-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { quotingReader } from '../judge/SCENE-READ-WHERE-IT-STANDS.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const OWN = 'src/kit/pr-facts/local-batch.ts'; // a contract scene counts only for a PR that changes code it imports
const SCENE = 'JUDGE-FACTS-LOCAL-BATCH-PROOF';
const T0 = Date.parse('2026-12-22T02:10:00.000Z');
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const cases: Record<number, readonly [string, string]> = {
  47001: ['Cached metadata confirms the first pull ref', 'First merged pull is read from the mirror'],
  47002: ['Cached metadata confirms the second pull ref', 'Second merged pull is read from the mirror'],
  47003: ['Cached metadata confirms the third pull ref', 'Third merged pull is read from the mirror'],
  47004: ['The land ledger supplies the head', 'A landed row is read alongside cached metadata'],
  47005: ['Stale metadata names an older head', 'GitHub refreshes the merged head before signing'],
  47006: ['GitHub does not know the pull request', 'An unknown pull remains waiting for facts'],
  47007: ['GitHub head differs from the pull ref', 'A mismatched head remains waiting for facts'],
};
const contract = (pr: number): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'A merged PR is read from git and signed only with confirmed facts', security4: 'none', proof }],
  edges: [{ id: 'E1', case: cases[pr]![0], expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: cases[pr]![1], proof }],
});
const row = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });

/** 출처: 12-22 02:04Z tick — 784 merged PRs without a `landed` row were never read; their 637 cells waited forever.
 *  47001–3: no ledger row, cached meta · 4: ledger row · 5: cached meta is an older head (GitHub knows the merged one) ·
 *  6: GitHub does not know it · 7: GitHub answers a head GitHub's pull ref does not hold. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE, title: 'Merged PRs without a ledger row are read from the git mirror and signed',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'local-batch'), origin = join(root, 'origin'), home = join(root, 'home');
    mkdirSync(origin, { recursive: true }); mkdirSync(home, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    const commit = (file: string, text: string) => { mkdirSync(dirname(join(origin, file)), { recursive: true }); writeFileSync(join(origin, file), text); git('add', file); git('commit', '-qm', text); return git('rev-parse', 'HEAD'); };
    git('init', '-q', '-b', 'main');
    const base = commit('base.txt', 'base');
    git('remote', 'add', 'origin', origin);
    const prs = [47001, 47002, 47003, 47004, 47005, 47006, 47007], heads = new Map<number, string>();
    for (const pr of prs) {
      git('checkout', '-q', '-b', `b${pr}`, base);
      heads.set(pr, commit(OWN, `change ${pr} seed ${ctx.seed}`));
      git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
    }
    git('checkout', '-q', 'main');
    const mirror = (batch: number[]) => judgeMirror(origin, batch, origin);

    const cell = (pr: number): CellIn => ({ id: `C-${pr}`, title: `C-${pr}`, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`,
      doneCriterion: 'the scene passes on the landed head', contract: contract(pr), updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    const cells = new Map(prs.map(pr => [`C-${pr}`, cell(pr)]));
    const metaFile = join(home, 'pr-meta.json');
    const meta = (pr: number, head: string) => ({ head, files: [OWN], title: `C-${pr} work`, body: `칸: C-${pr}`, headRef: `b${pr}` });
    writeFileSync(metaFile, JSON.stringify(Object.fromEntries([...[47001, 47002, 47003, 47004].map(pr => [pr, meta(pr, heads.get(pr)!)]), [47005, meta(47005, base)]])));

    let scenes = new Map([[SCENE, 'supervisors']]);
    const openAt = (home: string, metaFile: string) => () => {
      const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => scenes, inactiveRefreshTicks: 2 });
      const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(prs.map(pr => [pr, base])),
        landedHead: pr => (pr === 47004 ? heads.get(47004)! : null),
        mergedHead: pr => readMetaPr(metaFile, pr)?.head ?? null,
        prMeta: () => { throw new Error('a tick never reads metadata itself'); }, cells: [...cells.values()].map(c => ({ id: c.id })), security: () => [],
        contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
        receipt: (pr, head) => ({ head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: [OWN] }) };
      return { cache, sources };
    };
    const open = openAt(home, metaFile);
    const store = fileDeskStore(join(root, 'desk'));
    const restAsked: number[] = [];
    const calls: number[][] = [];
    let refusing = false;
    // The real GitHub reader; only the gh process is simulated.
    const gh = ((args: string[]) => {
      const asked = [...args.at(-1)!.matchAll(/pullRequest\(number:(\d+)\)/g)].map(m => Number(m[1]));
      calls.push(asked); restAsked.push(...asked);
      if (refusing) return { ok: false, refused: 'cooldown', stdout: Buffer.alloc(0) };
      const repository = Object.fromEntries(asked.map(pr => [`p${pr}`, pr === 47006 ? null : { number: pr, state: 'MERGED', headRefOid: pr === 47007 ? base : heads.get(pr)!, headRefName: `b${pr}`,
        baseRefOid: base, baseRefName: 'main', title: `C-${pr} work`, body: `칸: C-${pr}`, changedFiles: 1, additions: 1, deletions: 0, labels: { nodes: [] } }]));
      return { ok: false, stdout: Buffer.from(JSON.stringify({ data: { repository }, errors: [{ type: 'NOT_FOUND' }] })) };
    }) as unknown as typeof runGhCliWithResult;
    const merged = (batch: readonly number[]) => mergedPrsAtOnce(origin, batch, gh);
    const policies = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled?.policies ?? {};
    const summaries = prs.flatMap(pr => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${heads.get(pr)!.slice(0, 12)}-s${seed}-${SCENE}`,
      summary: { scenarios: [row('legacy', seed), row('graph', seed)] } }) as unknown as SimSummaryIn));

    // One judge tick as live.ts wires it: cache-only reads, sign, then the local batch.
    const tick = async (n: number, budgetMs = 60_000) => {
      const { cache, sources } = open();
      const pending = new Set<number>(), due = new Set<number>();
      const read = fleetFacts({ cache, sources, store, kinds: parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8')),
        build: base, policyHash: 'c'.repeat(64), main: base, version: 'scene', pending: (pr, served) => (served ? due : pending).add(pr) });
      const facts = read(prs, true, 'cache-only');
      const signed: string[] = [];
      const ports: ButlerPorts = {
        memory: fileMemory(join(root, `memory-${n}`)), merged: new Set(prs), clockMs: () => T0,
        sign(id, evidence, _expected, by) { signed.push(id); cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
        readCell: id => cells.get(id) ?? null, pendingFacts: pr => pending.has(pr),
        freshFacts: c => read([Number(/#(\d+)/.exec(c.evidence!)![1])], false, 'cache-only'),
        enqueueFacts: more => { collectLocalFacts({ store, open, metaFile, repo: origin, budgetMs, restMax: 10, mirror, merged, perCall: 2 }, [...pending, ...more, ...due]); },
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => input.sceneReview ? quotingReader(input) : ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
        simSummaries: () => summaries, prSimSummaries: () => [], simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      mkdirSync(join(root, `memory-${n}`), { recursive: true });
      const view: ButlerView = { now: new Date(T0), version: '0.4.24', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: T0 + policies.tick_sign_min_sec! * 1000 };
      const r = await withPolicies(policies, () => runTick(view, ports));
      return { signed: signed.sort(), waiting: r.factsMissDeferred, refused: r.signRefused, served: facts.size, due: [...due] };
    };

    const first = await tick(1);
    // An install registers an unrelated scene between the two ticks: the collected rows must survive it.
    scenes = new Map([...scenes, ['UNRELATED-INSTALL', 'supervisors']]);
    const second = await tick(2);
    const again = open(), late = again.cache.cached(47001, again.sources);
    ctx.recorder.event('judge.facts.local', { first, second, restAsked, ledger: late?.ledgerHead ?? null });
    if (first.signed.length || first.waiting !== 7) return { ok: false, diff: `cold tick: ${JSON.stringify(first)}` };
    if (second.signed.join() !== 'C-47001,C-47002,C-47003,C-47004,C-47005' || second.waiting !== 2)
      return { ok: false, diff: `second tick: ${JSON.stringify(second)}` };
    if (!late || late.landedHead !== heads.get(47001) || late.ledgerHead !== undefined) return { ok: false, diff: 'a git head was recorded as a ledger landing' };
    if (store.list().length) return { ok: false, diff: 'a merged PR still cost a fleet job' };
    if (restAsked.slice(0, 3).sort().join() !== '47005,47006,47007') return { ok: false, diff: `GitHub asked for a PR git answers: ${restAsked}` };
    if (calls[0]?.length !== 2 || calls[1]?.length !== 1) return { ok: false, diff: `three PRs must cost two calls of two: ${JSON.stringify(calls)}` };
    // Cached PRs that use the whole budget never keep the unread one from being asked (12-22: 7 of 14 passes asked GitHub nothing).
    const beforeBusy = restAsked.length;
    let clock = 0;
    const busyHome = join(root, 'busy'), busyMeta = join(busyHome, 'pr-meta.json');
    mkdirSync(busyHome, { recursive: true }); writeFileSync(busyMeta, readFileSync(metaFile));
    const busy = collectLocalFacts({ store, open: openAt(busyHome, busyMeta), metaFile: busyMeta, repo: origin, budgetMs: 1, restMax: 10, merged, perCall: 2, now: () => clock,
      mirror: batch => { if (batch.length && !batch.includes(47006)) clock = 10; return mirror(batch); } }, prs);
    if (!restAsked.slice(beforeBusy).includes(47006)) return { ok: false, diff: `a busy pass asked GitHub nothing: ${JSON.stringify(busy)}` };
    // GitHub answers slower than the whole budget and each round makes the judge's first list anew from the same cells, with a PR in front that never
    // reads (47001: its cached head is not the pull ref). Each pass sends out one lock chunk of either kind and the end is reached.
    const slowHome = join(root, 'slow'), slowMeta = join(slowHome, 'pr-meta.json');
    mkdirSync(slowHome, { recursive: true });
    writeFileSync(slowMeta, JSON.stringify(Object.fromEntries([47001, 47002, 47003, 47004].map(pr => [pr, meta(pr, pr === 47001 ? base : heads.get(pr)!)]))));
    const slowOpen = openAt(slowHome, slowMeta), out = () => { const o = slowOpen(); return prs.filter(pr => o.cache.tier(pr, o.sources) === 'reuse'); };
    const passes: number[][] = [], slowAsked: number[][] = [];
    let slow = 1;
    for (let n = 0; n < 4; n++) {
      const done = out();
      collectLocalFacts({ store, open: slowOpen, metaFile: slowMeta, repo: origin, budgetMs: 100, restMax: 10, mirror, perCall: 2, chunk: 1, now: () => slow,
        merged: batch => { slow += 300; slowAsked.push([...batch]); return merged(batch); } },
        readFirst(prs.map(cell), new Set(prs), evidencePrRefs, triedFacts(slowHome)));
      passes.push(out().filter(pr => !done.includes(pr)));
    }
    ctx.recorder.event('judge.facts.slow', { passes, slowAsked });
    if (passes.map(p => p.join('+')).join() !== '47005,47002,47003,47004') return { ok: false, diff: `slow GitHub answers kept a PR back: ${JSON.stringify(passes)}` };
    if (slowAsked[1]?.[0] !== 47007) return { ok: false, diff: `the same PRs were asked again before the others: ${JSON.stringify(slowAsked)}` };
    // GitHub refuses: the pass asks once, reads nothing and leaves the rest for the next tick.
    refusing = true;
    const before = calls.length;
    const refused = collectLocalFacts({ store, open, metaFile: join(root, 'no-meta.json'), repo: origin, budgetMs: 60_000, restMax: 10, mirror, merged, perCall: 2 }, prs);
    refusing = false;
    if (calls.length !== before + 1 || !refused.refused || refused.calls !== 1) return { ok: false, diff: `one refusal must end the pass: ${calls.length - before} calls · ${JSON.stringify(refused)}` };
    // Rows whose refresh is due stay served: their cells never wait for the refresh.
    for (const pr of prs.slice(0, 5)) cells.set(`C-${pr}`, cell(pr));
    open().cache.beginPass();
    let third = await tick(3, 0);
    if (!third.due.length) third = await tick(4, 0);
    if (!third.due.length || third.served !== 5 || third.waiting !== 2) return { ok: false, diff: `due rows blocked their cells: ${JSON.stringify(third)}` };
    return { ok: true };
  },
}];
