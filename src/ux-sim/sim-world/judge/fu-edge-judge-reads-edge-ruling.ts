// Isolated HOME gives the default OP reader its own decision ledger. The child keeps os.homedir isolated.
// The live source owns review and cache wiring; only the PR/receipt, clock and brain devices are faked.
const repo = resolve(import.meta.dir, '../../../..');
const defaultOpScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-JUDGE-READS-EDGE-RULING',
  title: 'Default OP ruling reaches signing through the collector and cache',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'isolated-home');
    const state = join(home, 'state');
    const op = join(home, 'elanous-hq', 'seats', 'OP');
    mkdirSync(op, { recursive: true });
    mkdirSync(join(state, 'review-results'), { recursive: true });
    mkdirSync(join(state, 'land-graph'), { recursive: true });
    writeFileSync(join(state, 'land-graph', 'ledger.jsonl'), JSON.stringify({ event: 'landed', pr: 9100001, head: 'a'.repeat(40) }) + '\n');
    const head = 'a'.repeat(40);
    writeFileSync(join(state, 'review-results', `pr-9100001-${head.slice(0, 12)}.json`), JSON.stringify({ pr: 9100001, reviewed: true, headCommit: head, at: '2026-12-23T04:00:00Z', verdict: 'fail', mustFix: ['Open finding'], securityFindings: [], findings: [{ text: 'Open finding', class: 'core' }] }));
    writeFileSync(join(op, 'DECISIONS-OP.tsv'), `2026-12-23T05:20:26Z\tREVIEW-9100001-EDGE\t@aaaaaaaaaaaa edge\tDIRECTOR\tDIRECTOR\n2026-12-23T05:20:26Z\tREVIEW-9100001-PROOF-OK\t@aaaaaaaaaaaa proof\tDIRECTOR\tDIRECTOR\n`);
    const script = `
      import { liveFactsSources } from ${JSON.stringify(join(repo, 'src/kit/pr-facts/live-sources.ts'))};
      import { collectPrFacts } from ${JSON.stringify(join(repo, 'src/judge-butler/collector.ts'))};
      import { runTick } from ${JSON.stringify(join(repo, 'src/judge-butler/body.ts'))};
      import { fileMemory } from ${JSON.stringify(join(repo, 'src/judge-butler/memory.ts'))};
      import { withPolicies } from ${JSON.stringify(join(repo, 'src/loop-agent/policy-context.ts'))};
      import { lintAgentDir } from ${JSON.stringify(join(repo, 'src/loop-agent/v3/agent-yaml.ts'))};
      import { readFileSync } from 'node:fs';
      import { join } from 'node:path';
      const state = ${JSON.stringify(state)}, head = 'a'.repeat(40), pr = 9100001;
      if (process.env.ELANOUS_STATE_DIR !== state || process.env.ELANOUS_STATE_DIR_SOURCE !== 'explicit') throw new Error('Incorrect child state root or provenance');
      const proof = { kind: 'sim', ref: 'judge/JUDGE-READS-EDGE-RULING', status: 'exists' };
      const contract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: 'The ruling is read', security4: 'none', proof }], edges: [{ id: 'E1', case: 'Wrong heads are refused', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'A ruling reaches the judge', proof }] };
      let item = { id: 'TEST-EDGE', title: 'TEST-EDGE', status: 'yellow', owner: 'SIM-H-01', evidence: '#9100001 merged', doneCriterion: 'judge/JUDGE-READS-EDGE-RULING passes on the landed head', contract, updatedAt: '2026-12-23T06:00:00Z', updatedBy: 'SIM-H-01' };
      const { sources, cache } = liveFactsSources(state, '9.9.32', [item], new Map([[pr, head]]), { pipeline: () => [] });
      let pass;
      const deps = { ...sources, budget: { budgetMs: 1000000, hardBudgetMs: 1000000, carryMaxMs: 1000000, onPass: row => { pass = row; } }, prMeta: () => ({ head, files: ['src/judge-butler/body.ts'], body: '칸: TEST-EDGE' }), landingFiles: undefined, mainReceiptGit: undefined, olderReceiptHead: () => null, receiptMark: undefined, receipt: () => ({ head, dir: 'PREGATE-GREEN/9100001-aaaaaaaaaaaa-simhost', focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] }), security: () => [], ownChangeMain: undefined };
      const facts = collectPrFacts([pr], deps).get(pr);
      cache.flush(true);
      const tier = cache.tier(pr, deps);
      const reopened = liveFactsSources(state, '9.9.32', [item], new Map([[pr, head]]), { pipeline: () => [] });
      const depsAgain = { ...deps, signingCache: reopened.cache };
      const again = collectPrFacts([pr], depsAgain).get(pr);
      const all = new Map([[pr, again]]);
      const disk = [1,2,3,4,5].map(seed => ({ runId: '9100001-aaaaaaaaaaaa-s' + seed + '-JUDGE-READS-EDGE-RULING', summary: { scenarios: ['legacy','graph'].map(engine => ({ world: 'judge', scenario: 'JUDGE-READS-EDGE-RULING', engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
      const ports = {
        memory: fileMemory(state), merged: new Set([pr]), clockMs: () => Date.parse('2026-12-23T06:00:00Z'),
        sign(id, evidence, _expected, by, commit) { commit(() => { item = { ...item, status: 'green', evidence, updatedBy: by.decidedBy }; }); },
        readCell: id => id === item.id ? item : null, runEvidence: () => ({ rc: 0, out: '' }), freshFacts: () => all,
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => {
          const source = input.evidence[0]?.text ?? '';
          const quote = source.split('\\n').map(line => line.trim()).find(line => line.startsWith('return JSON.stringify(signed) === JSON.stringify(want)') && line.includes('told.every(Boolean)'));
          return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must', fulfilled: quote !== undefined, evidenceIds: [input.evidence[0].id], reason: quote ? 'Measured by ' + quote : 'scene assertion line missing' })) };
        },
        simSummaries: () => disk, prSimSummaries: () => [], simSourceAt: (_h, path) => readFileSync(join(${JSON.stringify(repo)}, path), 'utf8'),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const policies = lintAgentDir(join(${JSON.stringify(repo)}, 'graphs/loop-agents/judge-butler'), { triggersDir: join(${JSON.stringify(repo)}, 'graphs/triggers') }).compiled?.policies ?? {};
      const view = { now: new Date('2026-12-23T06:00:00Z'), version: '9.9.32', cells: [item], factsWaiting: [], prFacts: all, holds: [], blocks: [], hands: [] };
      const report = await withPolicies(policies, () => runTick(view, ports));
      const signedItem = item;
      const hits = pass?.cached;
      const fs = require('node:fs');
      fs.writeFileSync(join(${JSON.stringify(op)}, 'DECISIONS-OP.tsv'), '2026-12-23T05:20:26Z\\tREVIEW-9100001-PROOF-OK\\t@aaaaaaaaaaaa proof\\tDIRECTOR\\tDIRECTOR\\n');
      const unruled = collectPrFacts([pr], depsAgain);
      item = { ...item, status: 'yellow', evidence: '#9100001 merged' };
      const rejected = await withPolicies(policies, () => runTick({ ...view, cells: [item], prFacts: unruled }, { ...ports, memory: fileMemory(join(state, 'unruled')), freshFacts: () => unruled }));
      console.log(JSON.stringify({ clear: facts?.reviewCoreClear, ruling: facts?.reviewEdgeRuled, tier, cached: hits, cachedRuling: again?.reviewEdgeRuled, item: signedItem, signed: report.signed, unruled: unruled.get(pr), rejected: { signed: rejected.signed, notSigned: rejected.notSigned, signRefused: rejected.signRefused }, after: item.status }));
    `;
    const child = Bun.spawnSync([process.execPath, '-e', script], { cwd: repo, env: { ...process.env, HOME: home, ELANOUS_CONFIG_DIR: state, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe' });
    const output = child.stdout.toString().trim();
    ctx.recorder.event('default-op-collector', { exit: child.exitCode, output, error: child.stderr.toString().slice(-1000) });
    try {
      const facts = JSON.parse(output.split('\n').at(-1) ?? '');
      return child.exitCode === 0 && facts.clear === true && facts.cached === 1 && facts.item.status === 'green' && JSON.stringify(facts.signed) === '[\"TEST-EDGE\"]' && facts.unruled.reviewCoreClear === false && facts.after === 'yellow' && facts.rejected.signed.length === 0 && facts.item.evidence.includes('#9100001 엣지로 넘긴 지적 1건(DIRECTOR 행 2026-12-23T05:20:26Z)') && JSON.stringify(facts.ruling).includes('2026-12-23T05:20:26Z') && JSON.stringify(facts.cachedRuling).includes('2026-12-23T05:20:26Z')
        ? { ok: true } : { ok: false, diff: `default OP collector: ${output} ${child.stderr.toString().slice(-1000)}` };
    } catch { return { ok: false, diff: `default OP collector: ${output} ${child.stderr.toString().slice(-1000)}` }; }
  },
}];
// JUDGE-READS-EDGE-RULING — 12-23: DIRECTOR ruled what the reviews of 205 landed PRs left open an edge case, and not one of their cells got
// free: the judge reads the review and never the ruling. Real: the review ledger and the saved review files, the reader of the decision
// rows, the judge's review reading, its tick and the line it signs with. Seeded: the rows, the cells, their receipts and scene runs.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { proofsFile, writeProofRecord, type CellProof } from '../../../kit/cell-proof/index.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { liveFactsSources } from '../../../kit/pr-facts/live-sources.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'FU-EDGE-JUDGE-READS-EDGE-RULING';
const T0 = Date.parse('2026-12-23T06:00:00.000Z'), RULED = '2026-12-23T05:20:26Z', LATER = '2026-12-23T05:56:53Z', REVIEWED = '2026-12-23T04:00:00.000Z';
const OPEN = 'The cache reads an entry that has no office.', PROOF = 'The scene writes the value it expects by itself.';
const proof = { kind: 'sim', ref: `judge/${SCENE}`, status: 'exists' } as const;

type Measured = 'green' | 'red-on-main' | 'green-without-the-change' | 'before-the-landing' | 'not-sealed' | 'not-measured';
interface Case {
  readonly cell: string; readonly signs: boolean; readonly findings?: readonly Record<string, unknown>[]; readonly security?: readonly string[]; readonly at?: string; readonly ledger?: true;
  /** What the signature says (default: one edge case). */
  readonly says?: readonly string[];
  /** Scenes that every PROOF-OK row of the case names, each with what the store of scene proofs holds about it, oldest first. */
  readonly named?: readonly (readonly Measured[])[];
  /** What stands behind each scene name in the row: the whole word is the name. */
  readonly written?: string;
  /** The decision rows: what is written, for which head, by whom. */
  readonly rows: readonly (readonly [kind: string, head: 'this' | 'other', by?: string, at?: string])[];
}
const ruled = ['EDGE', 'this'] as const, sorted = ['PROOF-OK', 'this'] as const, doubt = ['PROOF-OPEN', 'this', 'a-reviewer'] as const;
const EDGE = ` 엣지로 넘긴 지적 1건(DIRECTOR 행 ${RULED})`, FIXED = ` 고쳐진 지적 1건, 증명은 DIRECTOR 가 읽음(행 ${RULED})`;
/** The reviewer of this head answered «fixed», and the scene it names is registered nowhere. */
const fixed = { text: OPEN, class: 'core', fixed: true } as const;
const weak = { text: '증명 부족: the scene never enters through the shipped entry.', class: 'core' } as const, WEAK = ` 증명이 약하다는 지적 1건, 장면 judge/NAMED-`;
const CASES: readonly Case[] = ([
  { cell: 'RULED', signs: true, rows: [ruled, sorted] },
  { cell: 'RULED-LEDGER', signs: true, ledger: true, rows: [ruled, sorted] },
  { cell: 'NO-RULING', signs: false, rows: [sorted] },
  { cell: 'OTHER-HEAD', signs: false, rows: [['EDGE', 'other'], sorted] },
  { cell: 'NOT-DIRECTOR', signs: false, rows: [['EDGE', 'this', 'OP'], sorted] },
  { cell: 'SECURITY', signs: false, security: ['A token is written to the log.'], rows: [ruled, sorted] },
  { cell: 'SECURITY-KIND', signs: false, findings: [{ text: OPEN, class: 'core', category: 'auth' }], rows: [ruled, sorted] },
  { cell: 'DOUBTS-PROOF', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, doubt] },
  { cell: 'DOUBT-STAYS', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, doubt, sorted] },
  { cell: 'DOUBT-ANSWERED', signs: true, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, doubt, ['PROOF-OK', 'this', 'DIRECTOR', LATER]] },
  { cell: 'DOUBT-AFTER', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER]] },
  { cell: 'ANSWERED-BY-MAKER', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER], ['PROOF-OK', 'this', 'OP', '2026-12-23T05:58:00Z']] },
  { cell: 'UNFINISHED', signs: false, findings: [{ text: '새 기능 미완: the new reader is called by nothing.', class: 'core' }], rows: [ruled, sorted] },
  { cell: 'NOT-SORTED', signs: false, rows: [ruled] },
  { cell: 'SORTED-BY-MAKER', signs: false, rows: [ruled, ['PROOF-OK', 'this', 'OP']] },
  { cell: 'REVIEWED-LATER', signs: false, at: '2026-12-23T05:40:00.000Z', rows: [ruled, sorted] },
  { cell: 'FIXED', signs: true, findings: [fixed], rows: [sorted], says: [FIXED] },
  { cell: 'FIXED-LEDGER', signs: true, ledger: true, findings: [fixed], rows: [sorted], says: [FIXED] },
  { cell: 'FIXED-BESIDE-EDGE', signs: true, findings: [fixed, { text: PROOF, class: 'core' }], rows: [ruled, sorted], says: [EDGE, FIXED] },
  { cell: 'FIXED-BESIDE-OPEN', signs: false, findings: [fixed, { text: PROOF, class: 'core' }], rows: [sorted] },
  { cell: 'FIXED-NOT-READ', signs: false, findings: [fixed], rows: [ruled] },
  { cell: 'FIXED-READ-BY-MAKER', signs: false, findings: [fixed], rows: [['PROOF-OK', 'this', 'OP']] },
  { cell: 'FIXED-OTHER-HEAD', signs: false, findings: [fixed], rows: [['PROOF-OK', 'other']] },
  { cell: 'FIXED-DOUBTED', signs: false, findings: [fixed], rows: [sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER]] },
  { cell: 'FIXED-SECURITY-KIND', signs: false, findings: [{ ...fixed, category: 'auth' }], rows: [sorted] },
  { cell: 'FIXED-UNFINISHED', signs: false, findings: [{ ...fixed, text: '새 기능 미완: the new reader is called by nothing.' }], rows: [sorted] },
  { cell: 'WEAK-SCENE', signs: true, findings: [weak], rows: [sorted], named: [['green']], says: [WEAK] },
  { cell: 'WEAK-SCENE-LEDGER', signs: true, ledger: true, findings: [weak], rows: [sorted], named: [['green']], says: [WEAK] },
  { cell: 'WEAK-NOT-CORE', signs: true, findings: [{ ...weak, class: 'edge' }], rows: [sorted], named: [['green']], says: [WEAK] },
  { cell: 'WEAK-BESIDE-EDGE', signs: true, findings: [weak, { text: OPEN, class: 'core' }], rows: [ruled, sorted], named: [['green']], says: [EDGE, WEAK] },
  { cell: 'WEAK-REPAIRED-SCENE', signs: true, findings: [weak], rows: [sorted], named: [['green-without-the-change', 'green', 'not-measured']], says: [WEAK] },
  { cell: 'WEAK-NO-SCENE-NAMED', signs: false, findings: [weak], rows: [ruled, sorted] },
  { cell: 'WEAK-NO-MEASUREMENT', signs: false, findings: [weak], rows: [ruled, sorted], named: [[]] },
  { cell: 'WEAK-ONLY-TRIED', signs: false, findings: [weak], rows: [ruled, sorted], named: [['not-measured']] },
  { cell: 'WEAK-RED-ON-MAIN', signs: false, findings: [weak], rows: [ruled, sorted], named: [['red-on-main']] },
  { cell: 'WEAK-RED-SINCE', signs: false, findings: [weak], rows: [ruled, sorted], named: [['green', 'red-on-main']] },
  { cell: 'WEAK-GREEN-WITHOUT-THE-CHANGE', signs: false, findings: [weak], rows: [ruled, sorted], named: [['green-without-the-change']] },
  { cell: 'WEAK-BEFORE-THE-LANDING', signs: false, findings: [weak], rows: [ruled, sorted], named: [['before-the-landing']] },
  { cell: 'WEAK-NOT-SEALED', signs: false, findings: [weak], rows: [ruled, sorted], named: [['not-sealed']] },
  { cell: 'WEAK-ONE-OF-TWO', signs: false, findings: [weak], rows: [ruled, sorted], named: [['green'], ['red-on-main']] },
  { cell: 'WEAK-OTHER-HEAD', signs: false, findings: [weak], rows: [['PROOF-OK', 'other']], named: [['green']] },
  { cell: 'WEAK-READ-BY-MAKER', signs: false, findings: [weak], rows: [['PROOF-OK', 'this', 'OP']], named: [['green']] },
  { cell: 'WEAK-DOUBTED', signs: false, findings: [weak], rows: [sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER]], named: [['green']] },
  { cell: 'WEAK-REVIEWED-LATER', signs: false, at: '2026-12-23T05:40:00.000Z', findings: [weak], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-SECURITY', signs: false, findings: [weak], security: ['A token is written to the log.'], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-SECURITY-KIND', signs: false, findings: [{ ...weak, category: 'auth' }], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-BESIDE-SECURITY-KIND', signs: false, findings: [weak, { text: OPEN, class: 'edge', category: 'auth' }], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-LONGER-NAME', signs: false, findings: [weak], rows: [sorted], named: [['green']], written: '.old' },
  { cell: 'WEAK-BESIDE-OPEN', signs: false, findings: [weak, { text: OPEN, class: 'core' }], rows: [sorted], named: [['green']] },
  { cell: 'UNFINISHED-SCENE', signs: false, findings: [{ text: '새 기능 미완: the new reader is called by nothing.', class: 'core' }], rows: [ruled, sorted], named: [['green']] },
  { cell: 'WEAK-BESIDE-UNFINISHED', signs: false, findings: [weak, { text: '새 기능 미완: the new reader is called by nothing.', class: 'edge' }], rows: [ruled, sorted], named: [['green']] },
  { cell: 'FIXED-REVIEWED-LATER', signs: false, at: '2026-12-23T05:40:00.000Z', findings: [fixed], rows: [sorted] },
] as Case[]).map(c => ({ ...c, cell: `CASE-${c.cell}` }));

const mainScenarios: readonly SimWorldScenario[] = [{
  id: SCENE, title: "A landed head that DIRECTOR ruled an edge case frees its cell, unless it touches security or the cell's own proof",
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge'), results = join(root, 'review-results');
    if (process.env.FU_EDGE_CHILD !== '1') {
      mkdirSync(root, { recursive: true });
      const program = `import { simWorldScenarios } from ${JSON.stringify(import.meta.path)}; const result = await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(ctx.universeRoot)}, recorder: { event() {} } }); console.log('FU_RESULT:'+JSON.stringify(result));`;
      const output = execFileSync(process.execPath, ['-e', program], { encoding: 'utf8', env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', FU_EDGE_CHILD: '1' }, timeout: 90000 });
      const line = output.split('\n').find(s => s.startsWith('FU_RESULT:'));
      if (!line) return { ok: false, reason: 'isolated child did not report', diff: output.slice(-2000) };
      return JSON.parse(line.slice('FU_RESULT:'.length));
    }
    if (process.env.ELANOUS_STATE_DIR !== root || process.env.ELANOUS_STATE_DIR_SOURCE !== 'explicit') {
      return { ok: false, reason: 'isolated child received the wrong state root or provenance' };
    }
    const decisions = join(root, 'elanous-hq', 'seats', 'OP', 'DECISIONS-OP.tsv');
    mkdirSync(join(root, 'elanous-hq', 'seats', 'OP'), { recursive: true });
    mkdirSync(results, { recursive: true });
    const io = liveReviewIo(root);
    if (!io) throw new Error('liveReviewIo returned null (review stage policy missing)');
    const rows: string[] = [], cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>(), disk: SimSummaryIn[] = [];
    const repo = join(root, 'elanous-hq', 'repo.git');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const landed = (subject: string): string => { git('commit', '-q', '--allow-empty', '-m', subject); return git('rev-parse', 'HEAD'); };
    git('init', '-q');
    const before = landed('Before every landing');
    CASES.forEach((c, n) => { if (c.named) landed(`The landing of ${c.cell} (#${9_100_001 + n})`); });
    const main = landed('A later landing (#9200001)');
    // The live facts mirror reads the remote-tracking main, including when it falls back to the isolated HQ repository.
    git('update-ref', 'refs/remotes/origin/main', main);
    const measure = (scene: string, how: Measured): void => {
      const run = (green: boolean) => [{ scene, green, crash: false, line: green ? '' : 'expected true, observed false', seconds: 1 }];
      const record = { v: 1, kind: 'proof', cell: 'ANOTHER-CELL', version: '9.9.32', contractHash: 'c', pr: 9_200_001, commit: main, parent: before, main: how === 'before-the-landing' ? before : main, scenes: [scene],
        reverted: ['src/kit/approval.ts'], kept: [], with: run(true), without: run(how === 'green-without-the-change'), onmain: run(how !== 'red-on-main'), cause: '', seconds: 1,
        outcome: how === 'red-on-main' ? 'main-red' : how === 'green-without-the-change' ? 'scene-does-not-measure' : how === 'not-measured' ? 'cannot-measure' : 'proved' } as unknown as CellProof;
      if (how === 'not-sealed') appendFileSync(proofsFile(root), `${JSON.stringify(record)}\n`); else writeProofRecord(root, record);
    };
    CASES.forEach((c, n) => {
      const names = (c.named ?? []).map((_, i) => `judge/NAMED-${n}-${i}`);
      c.named?.forEach((all, i) => all.forEach(how => measure(names[i]!, how)));
      const pr = 9_100_001 + n, head = (n + 1).toString(16).padStart(2, '0').repeat(20), findings = c.findings ?? [{ text: OPEN, class: 'core' }];
      const must = findings.filter(f => f.fixed !== true && f.class !== 'edge').map(f => String(f.text)), verdict = 'warn', security = [...c.security ?? []], at = c.at ?? REVIEWED;
      {
        if (!io) throw new Error('review stage policy unavailable; cannot record the review');
        const said = recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewed: true, securityReviewed: true, reviewer: 'reviewer-a', model: resourceFacts().review.primary, verdict, findings, must, securityFindings: security } as unknown as Parameters<typeof recordReviewResult>[1], new Date(at));
        if (!said.ok) throw new Error(`the review was not recorded: ${JSON.stringify(said)}`);
      }
      for (const [kind, of, by = 'DIRECTOR', written = RULED] of c.rows) {
        const named = of === 'this' ? head : 'e'.repeat(40);
        rows.push([written, `REVIEW-${pr}-${kind}`, `@${named.slice(0, 12)} the review left only this${kind === 'PROOF-OK' ? names.map(name => `; scene: ${name}${c.written ?? ''}`).join('') : ''}`, by, by].join('\t'));
      }
      const parsed = parseGoalContract({ contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: `${c.cell} works`, security4: 'none', proof }],
        edges: [{ id: 'E1', case: `Input number ${n} is refused`, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `Run number ${n} ends`, proof }] });
      if ('error' in parsed) throw new Error(parsed.error);
      cells.set(c.cell, { id: c.cell, title: c.cell, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head', contract: parsed.value, updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/judge-butler/body.ts'], securityFindings: [], binding: { declared: [c.cell], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      for (const seed of [1, 2, 3, 4, 5]) disk.push({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine =>
        ({ world: 'judge', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } } as unknown as SimSummaryIn);
    });
    writeFileSync(decisions, `${rows.join('\n')}\n`);
    const seeded = new Map(facts);
    const rowsForLive = [...cells.values()];
    const merged = new Map([...facts.keys()].map(pr => [pr, main]));
    const live = liveFactsSources(root, '9.9.32', rowsForLive as never, merged, { cells: rowsForLive, pipeline: () => [] } as never);
    if (live.sources.ownChangeMain?.() !== main) return { ok: false, reason: 'live facts did not read isolated main', diff: JSON.stringify(live.sources.ownChangeMain?.() ?? null) };
    const sources = { ...live.sources,
      landedHead: (pr: number) => seeded.get(pr)?.landedHead ?? null,
      mergedHead: (pr: number) => seeded.get(pr)?.landedHead ?? null,
      prMeta: (pr: number) => { const f = seeded.get(pr)!; const cell = rowsForLive.find(c => c.evidence?.includes(`#${pr} `))!; return { head: f.landedHead!, files: f.files!, title: cell.id, body: `Cell: ${cell.id}`, headRef: null }; },
      deferMissingMeta: false, landingFiles: () => ['src/judge-butler/body.ts'],
      receipt: (pr: number) => seeded.get(pr)!.receipt, security: () => [], securityPostLand: () => false,
    };
    const collected = collectPrFacts(seeded.keys(), sources);
    facts.clear(); for (const [pr, f] of collected) facts.set(pr, f);
    live.cache.flush(true);
    const firstPr = seeded.keys().next().value!;
    const cached = live.cache.lookup(firstPr, sources, true);
    if (cached?.reviewEdgeRuled?.at !== '2026-12-23T05:20:26Z') return { ok: false, reason: 'default OP ruling did not reach cache', diff: JSON.stringify(cached ?? null) };
    for (const pr of seeded.keys()) {
      const hit = live.cache.lookup(pr, sources, true);
      if (!hit) return { ok: false, reason: `case #${pr} did not reach the cache`, diff: JSON.stringify(facts.get(pr)) };
      facts.set(pr, hit);
    }

    // A changed main invalidates the cached facts; restoring it makes the same collected facts usable again.
    git('update-ref', 'refs/remotes/origin/main', before);
    const stale = live.cache.lookup(firstPr, sources, true);
    git('update-ref', 'refs/remotes/origin/main', main);
    const restored = live.cache.lookup(firstPr, sources, true);
    if (stale || restored?.reviewEdgeRuled?.at !== RULED) return { ok: false, reason: 'cache did not follow isolated main', diff: JSON.stringify({ stale: stale ?? null, restored: restored ?? null }) };

    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => T0,
      sign(id, evidence, _expected, by) { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: id => cells.get(id) ?? null, runEvidence: () => ({ rc: 0, out: '' }),
      freshFacts: cell => { const pr = Number(/#(\d+)/u.exec(cell.evidence!)![1]); const hit = live.cache.lookup(pr, sources, true); return hit ? new Map([[pr, hit]]) : new Map(); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => {
        const source = input.evidence[0]?.text ?? '';
        const quote = source.split(/\r?\n/u).map(line => line.trim()).find(line => line.startsWith('return JSON.stringify(signed) ===') && line.includes('CASE-RULED-LEDGER'));
        return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: quote !== undefined, evidenceIds: [input.evidence[0]!.id], reason: quote ? `Measured by ${quote}` : 'scene assertion line missing' })) };
      },
      simSummaries: () => disk, prSimSummaries: () => [], simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const view: ButlerView = { now: new Date(T0), version: '9.9.32', cells: [...cells.values()], factsWaiting: [], prFacts: facts, holds: [], blocks: [], hands: [] };
    const report = await withPolicies(policies, () => runTick(view, ports));
    const want = CASES.filter(c => c.signs).map(c => c.cell).sort(), signed = [...report.signed].sort();
    const told = CASES.filter(c => c.signs).map(c => (c.says ?? [EDGE]).every(line => (cells.get(c.cell)!.evidence ?? '').includes(line)));
    const unjudged = CASES.filter((c, n) => {
      const f = facts.get(9_100_001 + n);
      return !f || (c.signs ? !f.reviewCoreClear || !f.securityClear : f.reviewCoreClear === true && f.securityClear === true);
    }).map(c => c.cell);
    if (unjudged.length) return { ok: false, reason: 'collector did not adjudicate every case', diff: JSON.stringify(unjudged.map(id => ({ id, fact: facts.get(9_100_001 + CASES.findIndex(c => c.cell === id)) }))).slice(0, 5000) };
    const refused = new Set([...report.notSigned, ...report.signRefused].map(row => row.cell));
    const missingRefusals = CASES.filter(c => !c.signs && !refused.has(c.cell)).map(c => c.cell);
    if (missingRefusals.length) return { ok: false, reason: 'runTick did not refuse every negative case', diff: JSON.stringify(missingRefusals) };
    ctx.recorder.event('judge.edge-ruling', { signed, told, notSigned: report.notSigned });
    return JSON.stringify(signed) === JSON.stringify(['CASE-DOUBT-ANSWERED','CASE-FIXED','CASE-FIXED-BESIDE-EDGE','CASE-FIXED-LEDGER','CASE-RULED','CASE-RULED-LEDGER','CASE-WEAK-BESIDE-EDGE','CASE-WEAK-NOT-CORE','CASE-WEAK-REPAIRED-SCENE','CASE-WEAK-SCENE','CASE-WEAK-SCENE-LEDGER']) && told.every(Boolean) && (cells.get('CASE-RULED-LEDGER')?.evidence ?? '').includes('엣지로 넘긴 지적 1건(DIRECTOR 행 2026-12-23T05:20:26Z)') ? { ok: true }
      : { ok: false, reason: 'the judge read a ruling wrongly', diff: JSON.stringify({ signed, want, told, notSigned: report.notSigned, refused: report.signRefused, evidence: want.map(id => cells.get(id)!.evidence) }).slice(0, 3000) };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...mainScenarios[0],
  async run(ctx) {
    const main = await mainScenarios[0].run(ctx);
    if (!main.ok || process.env.FU_EDGE_CHILD === '1') return main;
    return defaultOpScenarios[0].run(ctx);
  },
}];
