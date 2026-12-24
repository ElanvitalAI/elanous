import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'NEW-RECORD-REOPENS-THE-ROW';
const SCENE = 'SETTLED-FORMULA-ONE';
const PROOF = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';
const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
const NOW = '2026-12-24T09:00:00.000Z';
const texts = { C1: 'The approval decision preserves the evidence', E1: 'A missing evidence item prevents approval', U1: 'The approval receipt identifies the decision' };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: texts.C1, security4: 'none', proof: PROOF }],
  edges: [{ id: 'E1', case: texts.E1, expect: 'pinned', proof: PROOF }],
  universe: [{ id: 'U1', universe: 'test', event: texts.U1, proof: PROOF }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A new sealed record reopens the refused row', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'reopen-')), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => { const result = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (result.status !== 0) throw new Error(result.stderr); return result.stdout.trim(); };
  const put = (path: string, body: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); };
  git('init', '-q');
  put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n`);
  put(SOURCE, "export function check() { return 'measured result'; }\n");
  put(PRODUCT, 'export const approval = true;\n');
  git('add', '.'); git('commit', '-qm', 'evidence'); const main = git('rev-parse', 'HEAD');
  const hashes = currentHashes(repo, main, PROOF.ref, [PRODUCT]);
  put(PRODUCT, 'export const approval = false;\n'); git('add', '.'); git('commit', '-qm', 'product becomes stale'); const changedMain = git('rev-parse', 'HEAD');
  const policies = lintAgentDir(join(process.cwd(), 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(process.cwd(), 'graphs', 'triggers') }).compiled?.policies ?? {};
  const installed = join(root, 'installed'), missingInstall = join(root, 'missing-install');
  for (const target of [installed, missingInstall]) cpSync(join(process.cwd(), 'graphs'), join(target, 'graphs'), { recursive: true });
  rmSync(join(missingInstall, 'graphs', 'policies', 'judging.yaml'));
  const failures: string[] = [];
  const cases = [
    { name: 'new record reopens', change: 'new', green: true },
    { name: 'another cell record does not reopen', change: 'other', green: false },
    { name: 'no change keeps the refusal', change: 'none', green: false },
    { name: 'stale record reopens the refusal', change: 'stale', green: false },
    { name: 'words only in later lines are refused', change: 'later', green: false },
    { name: 'expected and received lines answer the row', change: 'expected', green: true },
    { name: 'JSON dump does not name the promise', change: 'dump', green: false },
    { name: 'JSON labels do not describe a diagnostic', change: 'dumplabels', green: false },
    { name: 'diagnostic after a JSON dump answers the row', change: 'dumpsuffix', green: true },
    { name: 'a row whose universe is a real device goes to the reader', change: 'universe', green: false },
    { name: 'expected and observed diagnostic answers the row', change: 'observed', green: true },
    { name: 'unreadable policy sends universe to reader', change: 'unreadable', green: false },
    { name: 'real app row goes to the reader', change: 'app', green: false },
    { name: 'installed app row goes to the reader', change: 'installed', green: false },
    { name: 'Korean real app row goes to the reader', change: 'koapp', green: false },
    { name: 'Korean installed app row goes to the reader', change: 'koinstalled', green: false },
    { name: 'real device row goes to the reader', change: 'device', green: false },
    { name: 'Korean device row goes to the reader', change: 'kodevice', green: false },
    { name: 'customer row goes to the reader', change: 'customer', green: false },
    { name: 'Korean customer row goes to the reader', change: 'kocustomer', green: false },
    { name: 'a changed answerer is written for the same refusal', change: 'answerer', green: false },
  ] as const;
  for (const scenario of cases) {
    const id = `CELL-${scenario.change.toUpperCase()}`, state = join(root, scenario.change), memory = fileMemory(state);
    const realEvents: Record<string, string> = { app: 'real app', installed: 'installed app', koapp: '실제 앱', koinstalled: '설치본', device: 'real device', kodevice: '실기기', customer: 'customer', kocustomer: '고객' };
    const event = realEvents[scenario.change] ? `${texts.U1} ${realEvents[scenario.change]}` : texts.U1;
    const exampleContract = { ...contract, universe: [{ ...contract.universe![0]!, event, ...(scenario.change === 'universe' ? { universe: 'real device' as never } : {}) }] };
    const rows: RowParts[] = Object.entries({ ...texts, U1: event }).map(([row, text]) => ({ cell: id, row, textHash: rowTextHash(row === 'U1' ? `${exampleContract.universe[0]!.universe}: ${text}` : text), scene: PROOF.ref,
      parts: [{ text: `${row} approval` }], at: NOW }));
    const records: Measurement[] = rows.map(row => ({ cell: id, row: row.row, part: row.parts[0]!.text, rowHash: row.textHash, ...hashes, scene: row.scene, commit: main,
      patch: `--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -1 +1 @@\n-export const approval = true;\n+export const approval = false;\n`,
      firstRedLine: `${row.row} approval check failed`, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: NOW })); // source: #54762
    if (scenario.change === 'later') records[0] = { ...records[0]!, firstRedLine: 'AssertionError: unrelated failure\nDetails: approval decision' };
    if (scenario.change === 'expected') records[0] = { ...records[0]!, firstRedLine: 'AssertionError: mismatch\nExpected: approval\nReceived: decision' };
    if (scenario.change === 'dump') records[0] = { ...records[0]!, firstRedLine: 'AssertionError: {"approval":"decision"}' };
    if (scenario.change === 'dumplabels') records[0] = { ...records[0]!, firstRedLine: 'AssertionError: {"expected":"approval", "observed":"decision"}' };
    if (scenario.change === 'dumpsuffix') records[0] = { ...records[0]!, firstRedLine: 'AssertionError: {"approval":"decision"} expected 3, observed 4' };
    if (scenario.change === 'observed') records[0] = { ...records[0]!, firstRedLine: 'AssertionError: approval decision: expected 3, observed {"value":4}' };
    const missing = scenario.change === 'new' || scenario.change === 'other' || scenario.change === 'none' || scenario.change === 'answerer';
    const initial = missing ? records.slice(scenario.change === 'answerer' ? 2 : 1) : scenario.change === 'stale' ? [records[0]!, records[2]!] : records;
    writeUndoStore(state, rows, initial);
    let cell: CellIn = { id, title: id, status: 'yellow', contract: exampleContract, evidence: '#101' };
    const facts = new Map<number, PrFacts>([[101, { pr: 101, merged: true, landedHead: main, files: [PRODUCT], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } }]]);
    const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `101-${main.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })); // source: #54762
    let asked = 0; const askedRows: string[] = [];
    const reviewContext = { stateRoot: state, repo, main };
    const ports = { memory, cellReviewContext: reviewContext, merged: new Set(facts.keys()), freshFacts: () => facts, readCell: () => cell,
      sign: (_id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSourceAt: gitSceneSourceAt(repo), simSummaries: () => summaries,
      judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => { asked++; askedRows.push(input.requirements[0]!.id); const answer = await quotingReader(input); if (!answer.trusted) return answer; return { ...answer, requirements: answer.requirements.map(row => ({ ...row, fulfilled: false, reason: 'not measured' })) }; },
    } as unknown as ButlerPorts;
    const tick = async () => {
      const previous = process.env.ELANOUS_RUNTIME_ROOT;
      process.env.ELANOUS_RUNTIME_ROOT = scenario.change === 'unreadable' ? missingInstall : installed;
      try { return await withPolicies(policies, () => runTick({ now: new Date(NOW), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports)); }
      finally { if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = previous; }
    };
    const first = await tick(); const askedFirst = asked;
    if (scenario.change === 'new') writeUndoStore(state, [], [records[0]!]);
    if (scenario.change === 'other') writeUndoStore(state, [], [{ ...records[0]!, cell: 'OTHER' }]);
    if (scenario.change === 'stale') reviewContext.main = changedMain;
    if (scenario.change === 'answerer') writeUndoStore(state, [], [records[1]!]);
    const second = await tick();
    const green = cell.status === 'green';
    const firstGreen = scenario.change === 'expected' || scenario.change === 'observed' || scenario.change === 'dumpsuffix';
    const carried = scenario.change === 'other' || scenario.change === 'none';
    const staleRejudged = scenario.change !== 'stale' || (asked > askedFirst && !!second.refusalCache?.changed);
    const casesWritten = memory.cases().filter(row => row.kind === 'sign-refused' && row.subject === id);
    const changedAnswerer = scenario.change !== 'answerer' || (casesWritten.length > 1 && casesWritten[0]?.why === casesWritten.at(-1)?.why && (casesWritten.at(-1)?.extra?.rowAnswers as Record<string, string> | undefined)?.E1?.startsWith('by record'));
    const reopened = scenario.change !== 'new' || !!second.refusalCache?.changed;
    const realRowAsked = (!realEvents[scenario.change] && scenario.change !== 'unreadable' && scenario.change !== 'universe') || askedRows.includes('U1');
    if ((firstGreen ? first.signed.length === 0 : first.signRefused.length !== 1 || askedFirst === 0) || green !== scenario.green || (carried && (asked !== askedFirst || !second.refusalCache?.carried)) || !staleRejudged || !changedAnswerer || !reopened || !realRowAsked)
      failures.push(`${scenario.name}: expected refused first and ${scenario.green ? 'green' : 'carried refusal'} next; observed ${JSON.stringify({ first: first.signRefused, second: second.signRefused, status: cell.status, askedFirst, asked })}`);
    ctx.recorder.event('judge.reopen', { name: scenario.name, green, askedFirst, asked });
  }
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
