import { mkdirSync, readFileSync } from 'node:fs';

import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { tickTimeoutMs } from '../../../kit/tick-clock/index.js';
import { quotingReader } from '../judge/SCENE-READ-WHERE-IT-STANDS.js';
import type { SimWorldScenario } from '../types.js';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'GOAL-JUDGE-SIGN-NOT-STARVED-BY-FACT-MISS-PROOF';
const T0 = Date.parse('2026-12-21T10:14:00.000Z');

const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
/** One contract per cell: a row three cells share is not signed. */
const contractFor = (pr: number): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Sign cached PRs before submitting missing facts', security4: 'none', proof }], edges: [{ id: 'E1', case: `Changed head (PR ${pr})`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `200 slow misses and five cached PRs (PR ${pr})`, proof }],
});
const passRow = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
const receipt = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed =>
  ({ runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: [passRow('legacy', seed), passRow('graph', seed)] } }) as unknown as SimSummaryIn);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE, title: 'Sign cached cells before slow PR fact misses',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'facts');
    mkdirSync(root, { recursive: true });
    const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); const disk: SimSummaryIn[] = [];
    const add = (id: string, pr: number, reviewCoreClear: boolean) => {
      const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head',
        contract: contractFor(pr), updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
    };

    const heads = new Map<number, string>();
    let clock = T0, slow = 0, reads = 0, submittedAt = -1;
    const pending = new Set<number>();
    const store = fileDeskStore(join(root, 'desk'));
    const cache = signingCache(root, pr => heads.get(pr), () => {}, { inactiveRefreshTicks: 2 });
    const read = fleetFacts({ cache, store, kinds: parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8')),
      sources: { merged: heads, landedHead: pr => heads.get(pr) ?? null, receipt: () => null, security: () => [], prMeta: () => null },
      build: head(1), policyHash: 'c'.repeat(64), main: head(2), version: 'scene', pending: pr => pending.add(pr) });
    for (let i = 1; i <= 205; i++) {
      const pr = 47000 + i;
      add('C-' + i, pr, true);
      heads.set(pr, head(pr));
      if (i >= 200) cache.begin(pr)({ ...facts.get(pr)!, ledgerHead: head(pr) }, true);
      if (i > 200) disk.push(...receipt(pr));
    }
    heads.set(47200, head(49000 + ctx.seed)); // changed after publication
    const cached = read(heads.keys(), true, 'cache-only');
    if (store.list().length || cached.size !== 5) return { ok: false, diff: 'Sweep submitted early or reused a stale head' };
    const snapshot = new Map([...cached.keys()].map(pr => [pr, facts.get(pr)!]));
    const signed: string[] = [];
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(heads.keys()), clockMs: () => clock,
      sign(id, evidence, _expected, attribution) { signed.push(id); const c = cells.get(id)!; cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
      readCell: id => cells.get(id) ?? null,

      pendingFacts: pr => pending.has(pr),
      enqueueFacts: prs => {
        submittedAt = signed.length;
        read(prs, false, 'enqueue');
        read(prs, false, 'enqueue'); // replay the same wake against the real desk dedupe key
      },
      freshFacts: cell => {
        reads++;
        const pr = Number(cell.evidence!.match(/#(\d+)/)![1]);
        if (!cached.has(pr)) { clock += 5000; slow++; return new Map(); }
        return new Map([[pr, facts.get(pr)!]]);
      },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => input.sceneReview ? quotingReader(input) : ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
      simSummaries: () => disk, prSimSummaries: () => [],
      simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};

    const view: ButlerView = { now: new Date(T0), version: '0.4.23', cells: [...cells.values()], prFacts: snapshot,
      holds: [], blocks: [], hands: [], signDeadlineMs: T0 + policies.tick_sign_min_sec! * 1000 };
    const result = await withPolicies(policies, () => runTick(view, ports));
    const jobs = store.list();
    const moved = jobs.find(j => j.params.pr === '47200');
    const observed = { signed, submittedAt, slow, reads, jobs: jobs.length, waiting: result.factsMissDeferred,
      deferred: result.budget?.deferredSigns, moved: moved?.params.head };
    ctx.recorder.event('judge.facts', observed);
    if (signed.length !== 5 || signed.some(id => Number(id.slice(2)) <= 200) || submittedAt !== 5 ||
        slow || jobs.length !== 200 || moved?.params.head !== heads.get(47200) || result.factsMissDeferred !== 200 ||
        result.budget?.deferredSigns !== 0 || result.notSigned.length !== 200 || result.notSigned.some(r => r.why !== 'Waiting for PR facts'))
      return { ok: false, diff: JSON.stringify({ ...observed, reasons: result.notSigned.slice(0, 2), refused: result.signRefused.slice(0, 2) }) };
    // The idle lane allows an inline retry, only after a cached signature. The synthetic
    // transport respects the remaining slice, including on its second call.
    const idle = [cells.get('C-1')!, cells.get('C-2')!, { ...cells.get('C-201')!, status: 'yellow' as const, evidence: '#47201 merged' }];
    const timeouts: number[] = [];
    const idleRoot = join(root, 'idle');
    mkdirSync(idleRoot, { recursive: true });
    cells.set('C-201', idle[2]!);
    const idleResult = await withPolicies({ ...policies, tick_sign_facts_sec: 6 }, () => runTick({
      ...view, cells: idle.slice(2), factsWaiting: idle.slice(0, 2),
    }, {
      ...ports, memory: fileMemory(idleRoot),
      retryIdleFacts() {
        const ms = tickTimeoutMs(5000);
        timeouts.push(signed.length === 6 ? ms : -ms);
        clock += ms;
        return new Map();
      },
    }));
    if (timeouts.join() !== '5000,1000' || idleResult.signed.length !== 1 || idleResult.budget?.deferredSigns)
      return { ok: false, diff: 'Idle retry exceeded slice or preceded cached signing: ' + JSON.stringify(timeouts) };

    // A head changes after the action door. A missing final row must defer, never sign
    // or cache a refusal on the old head.
    const lateRoot = join(root, 'late');
    mkdirSync(lateRoot, { recursive: true });
    const late = { ...cells.get('C-202')!, status: 'yellow' as const, evidence: '#47202 merged' };
    cells.set(late.id, late);
    const lateResult = await withPolicies(policies, () => runTick({ ...view, cells: [late] }, {
      ...ports, memory: fileMemory(lateRoot),
      freshFacts(cell, previous) {
        if (!previous) return ports.freshFacts(cell);
        heads.set(47202, head(48000 + ctx.seed));
        return read([47202], false, 'cache-only');
      },
    }));
    if (lateResult.signed.length || lateResult.signRefused.length || lateResult.factsMissDeferred !== 1 ||
        !store.list().some(j => j.params.pr === '47202' && j.params.head === heads.get(47202)))
      return { ok: false, diff: 'Final revalidation failed to queue the moved head' };
    return { ok: true };
  },
}];
