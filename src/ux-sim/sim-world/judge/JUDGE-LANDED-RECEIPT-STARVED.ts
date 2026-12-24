import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-22T11:20:00.000Z');
const PLAN_MS = 89_000; // 출처: the slowest planning of 12-22 20:20 KST ticks (45–89 s) against the 30 s classify slice
const headOf = (pr: number) => pr.toString(16).padStart(40, 'b');

/** 출처: 12-22 — 60 receipt requests for landed PRs were planned on every tick and none was made after 12-21 11:42 KST; 155 cells waited.
 *  A real tick whose planning uses up the classify slice must still make them, and the real desk runs an open PR's check first. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-LANDED-RECEIPT-STARVED', title: 'A slow tick still asks for the receipts of landed PRs, and open PRs are checked before them',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'landed-receipt'); mkdirSync(root, { recursive: true });
    const prs = [48001, 48002, 48003].map(pr => pr + ctx.seed * 10);
    const facts = new Map(prs.map(pr => [pr, { pr, merged: true, landedHead: headOf(pr), receipt: null, files: ['src/a.ts'], securityFindings: [],
      binding: { declared: [`C-${pr}`, ...(pr === prs[0] ? ['C-EDGE'] : [])], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true } as unknown as PrFacts]));
    // One more landed PR has its receipt but no scene run: a refused cell whose inputs stand still between two ticks.
    const still = 48009 + ctx.seed * 10;
    const all = new Map([...facts, [still, { ...facts.get(prs[0]!)!, pr: still, landedHead: headOf(still), scenes: ['JUDGE-LANDED-RECEIPT-STARVED'], diffScenes: ['JUDGE-LANDED-RECEIPT-STARVED'], simTests: [],
      binding: { declared: [`C-${still}`], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head: headOf(still), dir: `/sim/PREGATE-GREEN/${still}`, focusedFiles: 1, focused: { pass: 5, fail: 0 }, focusedExit: 0, focusedList: ['src/a.test.ts'], grade: 'L2' } } as unknown as PrFacts]]);
    const edgePr = 48008 + ctx.seed * 10;
    all.set(edgePr, { ...all.get(still)!, pr: edgePr, landedHead: headOf(edgePr), binding: { declared: ['C-EDGE'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { ...all.get(still)!.receipt!, head: headOf(edgePr) } } as PrFacts);
    let assessed = 0;
    const summaries = [{ runId: `${still}-${headOf(still).slice(0, 12)}-s1-OTHER`, get summary() { assessed++; return { scenarios: [] }; } }];
    const cells = [...prs, still].map((pr): CellIn => ({ id: `C-${pr}`, title: `C-${pr}`, status: 'yellow', owner: 'OP', evidence: `#${pr}`, doneCriterion: pr === still ? 'the scene judge/JUDGE-LANDED-RECEIPT-STARVED passes on the landed head' : 'the result is confirmed',
      updatedAt: new Date(T0 - 3_600_000).toISOString(), updatedBy: 'OP' }));
    cells.push({ id: 'C-EDGE', title: 'C-EDGE', status: 'yellow', owner: 'OP', evidence: `#${edgePr} #${prs[0]}`, doneCriterion: 'the result is confirmed', updatedAt: new Date(T0 - 3_600_000).toISOString(), updatedBy: 'OP' });
    const policies = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled?.policies ?? {};
    const kinds = parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(root, 'desk'));
    for (let i = 0; i < 60; i++) submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: `OLD-${i}`, build: 'old' } }, T0 - 60_000);
    const queuedBefore = store.list().filter(j => j.kind === 'e4-evidence' && j.status === 'queued').length;
    let reads = 0;
    const submitted: string[] = [];
    const ports = { memory: fileMemory(root), merged: new Set([...prs, still, edgePr]), simSummaries: () => summaries, simSourceAt: (_head: string, path: string) => { try { return readFileSync(join(REPO, path), 'utf8'); } catch { return null; } }, clockMs: () => (reads++ ? T0 + PLAN_MS : T0), readCell: (id: string) => cells.find(c => c.id === id) ?? null,
      sign: () => { throw new Error('nothing here is signable'); }, freshFacts: () => all, expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => 1,
      desk: { submit: (kind: string, params: Record<string, string>) => { if (kind === 'pregate-light' && params.merged === 'true') submitted.push(params.pr!); const s = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, T0); return { key: s.job.key, status: s.job.status, reused: s.reused }; },
        collect: () => [] } } as unknown as ButlerPorts;
    const view: ButlerView = { now: new Date(T0), version: '0.4.25', cells, prFacts: all, holds: [], blocks: [], hands: [], signDeadlineMs: T0 + policies.tick_sign_min_sec! * 1000 };
    await withPolicies(policies, () => runTick(view, ports));
    const firstAssessed = assessed;
    const asked = store.list().filter(j => j.kind === 'pregate-light').map(j => Number(j.params.pr)).sort();
    const submittedFirst = submitted.map(Number).sort();

    // An open PR asks last; the one free slot is still its own, and the landed ones run once it is gone.
    const open = submit(store, kinds, { kind: 'pregate-light', by: 'TRAIN-MANAGER', params: { pr: '51000', head: 'c'.repeat(40) } }, T0 + 60_000).job;
    const hosts = DEFAULT_HOSTS.filter(h => h.roles.includes('gate')).map(h => h.host);
    const pass = (n: number) => dispatchOnce(store, kinds, { nowMs: T0 + 120_000 + n * 1000, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1,
      room: () => [{ host: hosts[0]!, free: 1 + n }], registryHosts: () => new Set(hosts) }).launched.map(l => l.key);
    const first = pass(0), second = pass(1);
    const prOf = (keys: readonly string[]) => keys.map(k => Number(store.read(k)?.params.pr));
    const askedOnce = store.list().length;
    reads = 0; assessed = 0;
    await withPolicies(policies, () => runTick({ ...view, now: new Date(T0 + 600_000) }, ports));
    const again = assessed;
    // A damaged cache file is no answer: the cell is assessed again.
    writeFileSync(join(ports.memory.root, 'readiness.json'), '{"C-');
    reads = 0; assessed = 0;
    await withPolicies(policies, () => runTick({ ...view, now: new Date(T0 + 1_200_000) }, ports));
    const damaged = assessed;
    ctx.recorder.event('judge.landed-receipt', { firstAssessed, again, damaged, askedOnce, asked, first: prOf(first), second: prOf(second) });
    if (queuedBefore !== 60) return { ok: false, diff: `expected 60 earlier evidence jobs queued, observed ${queuedBefore}` };
    if (asked.includes(edgePr)) return { ok: false, diff: `expected no receipt request for PR ${edgePr} with a matching receipt, observed ${JSON.stringify(asked)}` };
    if (asked.join() !== prs.join()) return { ok: false, diff: `expected receipt requests for ${JSON.stringify(prs)}, observed ${JSON.stringify(asked)}` };
    if (submittedFirst.join() !== prs.join()) return { ok: false, diff: `expected real tick desk submissions for ${JSON.stringify(prs)}, observed ${JSON.stringify(submittedFirst)}` };
    if (first.join() !== open.key) return { ok: false, diff: `expected open PR 51000 checked first, observed ${JSON.stringify(prOf(first))}` };
    if (!second.length || !prOf(second).every(pr => prs.includes(pr))) return { ok: false, diff: `expected landed PRs from ${JSON.stringify(prs)} checked next, observed ${JSON.stringify(prOf(second))}` };
    if (!firstAssessed || again) return { ok: false, diff: `expected initial assessment greater than 0 and unchanged reassessments 0, observed ${firstAssessed} → ${again}` };
    if (!damaged) return { ok: false, diff: `expected a damaged readiness file to cause an assessment, observed ${damaged}` };
    return { ok: true };
  },
}, {
  id: 'JUDGE-CARRIED-RECEIPT-AFTER-SIGN', title: 'Receipt requests left over from an earlier tick never cost a signature',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'carried-receipt'); mkdirSync(root, { recursive: true });
    const test = 'src/judge-butler/collector.test.ts', scene = 'CHILD-HARNESS-BG-SUBAGENT-WAIT', sign = 47001 + ctx.seed * 10;
    const asking = [48001, 48002].map(pr => pr + ctx.seed * 10);
    const bound = (pr: number) => ({ declared: [`C-${pr}`], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });
    const waits = asking.map(pr => [pr, { pr, merged: true, landedHead: headOf(pr), receipt: null, files: ['src/a.ts'], securityFindings: [], binding: bound(pr), reviewCoreClear: true }]);
    const ready = [sign, { pr: sign, merged: true, landedHead: headOf(sign), files: [test], securityFindings: [], securityClear: true, binding: bound(sign), reviewCoreClear: true, scenes: [scene], diffScenes: [scene], simTests: [],
      receipt: { head: headOf(sign), dir: `/sim/PREGATE-GREEN/${sign}`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [test], grade: 'L2' } }];
    const facts = new Map([...waits, ready] as unknown as [number, PrFacts][]);
    const contract = parseGoalContract({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'The landed change works', security4: 'none', proof: { kind: 'test', ref: test, status: 'exists' } }],
      edges: [{ id: 'E1', case: 'The scene stands', expect: 'pinned', proof: { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' } }],
      universe: [{ id: 'U1', universe: 'test', event: 'Collect PR facts', proof: { kind: 'synthetic', ref: `bun test ${test}`, status: 'exists' } }] });
    if ('error' in contract) return { ok: false, diff: contract.error };
    // The review of the signable PR finished after the tick read its facts: by value its cell ranks behind the waiting ones, and the fresh read signs it.
    const planned = new Map([...facts, [sign, { ...facts.get(sign)!, reviewCoreClear: false } as PrFacts]]);
    const at = new Date(T0 - 3_600_000).toISOString();
    const cells = new Map<string, CellIn>(asking.map(pr => [`C-${pr}`, { id: `C-${pr}`, title: `C-${pr}`, status: 'yellow', owner: 'OP', evidence: `#${pr}`, doneCriterion: 'the result is confirmed', updatedAt: at, updatedBy: 'OP' }]));
    cells.set(`C-${sign}`, { id: `C-${sign}`, title: `C-${sign}`, status: 'yellow', owner: 'OP', contract: contract.value, updatedAt: at, updatedBy: 'OP',
      evidence: `pull/${sign} merged\nE4 test 층 — runId C-${sign} · 칸 C-${sign} · 명령: bun test ${test} · rc 0` });
    const policies = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled?.policies ?? {};
    const signMs = policies.tick_sign_min_sec! * 1000;
    let clock = T0, done: string[] = [];
    const ports = { memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock, readCell: (id: string) => cells.get(id) ?? null, freshFacts: () => facts,
      simSummaries: () => [1, 2, 3, 4, 5].map(seed => ({ runId: `${sign}-${headOf(sign).slice(0, 12)}-s${seed}-${scene}`,
        summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: scene, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: root, wallMs: 1 })) } })),
      simSourceAt: (_sha: string, file: string) => (file === 'src/ux-sim/sim-world/supervisors/child-harness-bg-subagent-wait.ts' ? readFileSync(join(REPO, file), 'utf8') : null),
      sign: (id: string, evidence: string) => { done.push('sign'); cells.set(id, { ...cells.get(id)!, status: 'green', evidence }); },
      expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => 1,
      // One request spends everything the tick has left.
      desk: { submit: (_kind: string, params: Record<string, string>) => { done.push(params.pr!); clock += signMs; return { key: `k-${params.pr}`, status: 'queued', reused: false }; }, collect: () => [] } } as unknown as ButlerPorts;
    let report: unknown;
    const tick = async (n: number, prs: readonly number[]) => {
      const start = clock = T0 + n * 600_000; done = [];
      const r = await withPolicies(policies, () => runTick({ now: new Date(start), version: '0.4.25', cells: prs.map(pr => cells.get(`C-${pr}`)!), prFacts: planned, holds: [], blocks: [], hands: [], signDeadlineMs: start + signMs }, ports));
      report = { refused: r.signRefused, unsigned: r.notSigned };
      return done;
    };
    const first = await tick(0, asking); // one request fits, the other is left over
    const second = await tick(1, [...asking, sign]); // the leftover meets a cell that can be signed
    ctx.recorder.event('judge.carried-receipt', { first, second });
    const left = asking.map(String).filter(pr => !first.includes(pr));
    if (first.length !== 1 || left.length !== 1) return { ok: false, diff: `expected one request on the first tick and one left over, observed ${JSON.stringify(first)} and ${JSON.stringify(left)} left` };
    if (second.join() !== ['sign', ...left].join()) return { ok: false, diff: `expected the signature then leftover request ${JSON.stringify(left)}, observed ${JSON.stringify(second)}; report ${JSON.stringify(report)}` };
    return { ok: true };
  },
}];
