import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import { assessRow, type Measurement } from '../../../kit/undo-records/assessment.js';
import { patchPaths } from '../../../kit/undo-records/measure.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import { reviewSceneRows } from '../../../kit/requirement-judge/scene-row-review.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import { priorityRound } from './UNDO-RECORD-PRIORITY.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { enqueueUndoMeasurement } from '../../../kit/undo-records/measurement-goal.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'UNDO-RECORD-ANSWERS-THE-ROW';
const SCENE = 'SETTLED-FORMULA-ONE';
const PROOF = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
const SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';
const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const ALT = 'JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE';
const ALT_SOURCE = 'src/ux-sim/sim-world/supervisors/judge-c0-build-sim-device-unsettleable.ts';
const now = '2026-12-24T09:00:00.000Z';
const texts = { C1: 'The approval decision preserves the evidence', E1: 'A missing evidence item prevents approval', U1: 'The approval receipt identifies the decision' };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: texts.C1, security4: 'none', proof: PROOF }],
  edges: [{ id: 'E1', case: texts.E1, expect: 'pinned', proof: PROOF }],
  universe: [{ id: 'U1', universe: 'test', event: texts.U1, proof: PROOF }] };

const run: SimWorldScenario['run'] = async ctx => {
  const root = mkdtempSync(join(ctx.universeRoot, 'undo-row-')), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => { const result = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (result.status !== 0) throw new Error(result.stderr); return result.stdout.trim(); };
  const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  git('init', '-q');
  put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n`);
  put('src/ux-sim/worlds/packs/supervisors/judge-c0-build-sim-device-unsettleable.yaml', `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${ALT}\n    module: ${ALT_SOURCE}\n`);
  put(SOURCE, "import { contractEvidence } from '../../../kit/requirement-judge/contract-evidence.js';\nexport function check() { return contractEvidence; }\n");
  put(ALT_SOURCE, "import { contractEvidence } from '../../../kit/requirement-judge/contract-evidence.js';\nexport function check() { return contractEvidence; }\n");
  put(PRODUCT, 'export const approval = true;\n');
  put('src/kit/another.ts', 'export const evidence = true;\n');
  put('src/ux-sim/fixture.ts', 'export const fixture = true;\n');
  put('src/fixtures/example.ts', 'export const fixture = true;\n');
  put('src/kit/example.fixture.ts', 'export const fixture = true;\n');
  put('src/kit/example-test.ts', 'export const fixture = true;\n');
  put('src/payment.ts', 'export const amount = true;\n');
  put('src/auth/login.ts', 'export const login = true;\n');
  git('add', '.'); git('commit', '-qm', 'baseline'); const prior = git('rev-parse', 'HEAD');
  put('README.txt', 'later main\n'); git('add', '.'); git('commit', '-qm', 'later main'); const main = git('rev-parse', 'HEAD');
  put(SOURCE, readFileSync(join(repo, SOURCE), 'utf8') + '// changed\n'); git('add', '.'); git('commit', '-qm', 'scene changes'); const sceneChanged = git('rev-parse', 'HEAD');
  put(SOURCE, readFileSync(join(repo, SOURCE), 'utf8').replace('// changed\n', '')); put(PRODUCT, 'export const approval = false;\n'); git('add', '.'); git('commit', '-qm', 'product changes'); const productChanged = git('rev-parse', 'HEAD');
  const baseline = currentHashes(repo, main, PROOF.ref, [PRODUCT]);
  const failures: string[] = [];
  const want = (label: string, yes: boolean, detail: unknown) => { if (!yes) failures.push(`${label}: expected true, observed ${JSON.stringify(detail)}`); };

  const checkSource = [
    'function check(ok: boolean) { if (!ok) throw Error("bad"); }',
    'check(result.value === 0);',
    'check(true);',
    '// check(result.value === 1);',
    'console.log("check(result.value === 0)");',
    'result.value equals zero',
  ].join('\n');
  const checkLines = sceneCheckLines(checkSource, SOURCE, main, 101, () => null);
  want('helper call counts', checkLines.has('check(result.value === 0);'), [...checkLines]);
  want('comment, definition, log and paraphrase do not count', checkLines.size === 1, [...checkLines]);
  const lines = (text: string[]) => [...sceneCheckLines(text.join('\n'), SOURCE, main, 101, () => null)];
  const throwing = 'const equal = (a: unknown, b: unknown) => { if (a !== b) throw Error("differs"); };';
  for (const [label, text, expected] of [
    ['a helper that hands the value on counts', [throwing, 'const checkFailure = (seen: number) => equal(seen, 1);', 'checkFailure(result.failed);'], ['checkFailure(result.failed);']],
    ['a helper around assert counts', ["import assert from 'node:assert/strict';", 'const same = (n: number) => assert.equal(n, 1);', 'same(result.value);'], ['same(result.value);']],
    ['a helper that writes a failure counts', ['const failures: string[] = [];', 'const want = (ok: boolean) => { if (!ok) failures.push("no"); };', 'want(result.done);'], ['want(result.done);']],
    ['the first line of a longer decision counts', ['if (result.count !== 2) {', '  throw Error("two");', '}'], ['if (result.count !== 2) {', 'throw Error("two");']],
    ['the first line of a longer call counts', [throwing, 'equal(result.first,', '  result.second);'], ['equal(result.first,']],
    ['a helper with the right name that never fails is refused', ['const check = (ok: boolean) => { console.log(ok); };', 'check(result.value === 0);'], []],
    ['a helper that only collects is refused', ['const rows: number[] = [];', 'const check = (n: number) => { if (n > 0) rows.push(n); };', 'check(result.value);'], []],
    ['a helper that leaves early or fails counts', ['const check = (ok: boolean) => { if (ok) return; throw Error("no"); };', 'check(result.done);'], ['check(result.done);']],
    ['a helper whose failure does not hang on the value is refused', ['const check = (n: number) => { if (n > 0) console.log(n); if (never) throw Error("no"); };', 'check(result.value);'], []],
    ['a helper that only answers is refused', ['const check = (n: number) => n === 0;', 'check(result.value);'], []],
    ['an unknown helper is refused', ['check(result.value === 0);'], []],
    ['a step that can throw but whose answer is kept is refused', ['const load = (n: number) => { if (n < 0) throw Error("setup"); return n * 2; };', 'const loaded = load(result.value);'], []],
    ['the comparison inside a check of several lines counts', [throwing, 'equal(', "  'the stage',", "  result.stage === 'not measured',", '  true);'], ["result.stage === 'not measured',"]],
    ['comparisons kept in a value count when a check looks at it', ['const facts = { listedOnce: result.lists === 1, fixed: 1 };', 'const bad = Object.values(facts).includes(false);', "if (bad) throw Error('no');"], ["if (bad) throw Error('no');", 'const facts = { listedOnce: result.lists === 1, fixed: 1 };']],
    ['comparisons kept in a value nobody checks are refused', ['const facts = { listedOnce: result.lists === 1 };', 'console.log(facts);'], []],
    ['a helper named twice is refused', [throwing, 'function other() { const equal = (_a: unknown, _b: unknown) => 0; equal(result.a, result.b); }'], []],
  ] as [string, string[], string[]][]) want(label, JSON.stringify(lines(text)) === JSON.stringify(expected), lines(text));
  for (const [module, call] of [['src/ux-sim/sim-world/supervisors/GOAL-HOST-CHECK-FAILS-ALONE-PROOF.ts', "equal('C1.1', 'all error sweep'"], ['src/ux-sim/sim-world/supervisors/smart-receipt-gaps-e4.ts', "check(why.includes(scene)"]] as const) {
    const real = [...sceneCheckLines(readFileSync(join(process.cwd(), module), 'utf8'), module, main, 101, () => null)];
    want(`${module} is heard at its own check`, real.some(line => line.startsWith(call)) && !real.some(line => /^const (?:equal|check)\b/u.test(line)), real.filter(line => /^(?:const|equal|check)\b/u.test(line)).slice(0, 5));
  }
  const imported = "import { equal as same } from './helper.js';\nsame(actual, expected);";
  const importedLines = sceneCheckLines(imported, SOURCE, main, 101, (_head, path) => path.endsWith('/helper.ts') ? 'export function equal(a: unknown, b: unknown) { if (a !== b) throw Error("different"); }' : null);
  want('scene helper import counts', importedLines.has('same(actual, expected);'), [...importedLines]);
  const oneRow = { ...contract, edges: [], universe: [] };
  const proofEvidence = { passedProofs: new Set([`sim:${PROOF.ref}`]) };
  const heads = [{ pr: 101, head: main }];
  const rowCache: Record<string, string> = {};
  const answers: Record<string, string> = {};
  let readerCalls = 0;
  const reader = async (input: Parameters<typeof quotingReader>[0]) => {
    readerCalls++;
    return { trusted: true as const, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'], reason: 'check(result.value === 0);' }] };
  };
  const checked = await reviewSceneRows(oneRow, proofEvidence, heads, () => checkSource, reader, rowCache, 'CHECK', undefined, undefined, main, undefined, answers);
  want('reader quoting helper call answers row', checked.has('C1') && answers.C1 === 'by reader', { checked: [...checked], answers });
  const noQuote = async (input: Parameters<typeof quotingReader>[0]) => ({ ...(await reader(input)), requirements: [{ id: 'C1', classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'], reason: 'result is zero' }] });
  // VERDICT-LINES: the comparisons of the constant the answer hangs on, and what must stay refused.
  const ends = 'return ok ? { ok: true } : { ok: false };';
  const verdictLines = (text: string[], verdicts: boolean) => [...sceneCheckLines(text.join('\n'), SOURCE, main, 101, () => null, { verdicts })];
  for (const [label, text, expected] of [
    ['several lines', ['const ok = result.lists === 1', '&& result.rows.every(row => row.pass === true)', '&& isDeepStrictEqual(result.a, result.b);', ends], ['const ok = result.lists === 1', '&& result.rows.every(row => row.pass === true)', '&& isDeepStrictEqual(result.a, result.b);']],
    ['through a second constant', ['const once = result.lists === 1;', 'const ok = once && done;', 'return { ok };'], ['const once = result.lists === 1;']],
    ['a list that the product fills', ['const calls: string[] = [];', 'await product({ call: name => { calls.push(name); } });', "const ok = calls.join() === 'one,two';", ends], ["const ok = calls.join() === 'one,two';"]],
    ['a scene that stops on it', ['const ok = result.lists === 1;', "if (!ok) throw Error('no');"], ['const ok = result.lists === 1;']],
    ['a list of checks that is fixed after it is written', ["const checks = [['once', result.lists === 1]] as const;", 'const failed = checks.find(([, pass]) => !pass);', "if (failed) return simWorldFailure('no', 'yes');"], ["const checks = [['once', result.lists === 1]] as const;"]],
    ['named checks that are searched together', ['const C1 = result.lists === 1;', 'const failed = Object.entries({ C1 }).filter(([, pass]) => !pass);', 'return failed.length ? { ok: false } : { ok: true };'], ['const C1 = result.lists === 1;']],
    ['a check inside a branch of the scene', ["import assert from 'node:assert/strict';", 'async function exercise(edges: boolean) {', 'if (edges) assert.ok(result.edges);', 'if (!edges) {', 'assert.equal(result.count, 3);', '}', '}'], ['if (edges) assert.ok(result.edges);', 'assert.equal(result.count, 3);']],
    ['two scenes that each have their check', ['function one() { ' + throwing, 'equal(result.a, 1); }', 'function two() { ' + throwing, 'equal(result.b, 2); }'], ['equal(result.a, 1); }', 'equal(result.b, 2); }']],
    ['a helper that looks at the state itself', ['const saw = (name: string, wanted: string, actual = shell) => { if (actual !== wanted) throw Error(name); };', "saw('English', 'a');"], ["saw('English', 'a');"]],
    ['what is expected in this case', ['function play(mode: string) {', "const expected = mode === 'blocked' ? 1 : 0;", "const known = mode === 'blocked';", 'const ok = known && result.code === expected;', ends, '}'], ['const ok = known && result.code === expected;']],
    ['an item of a list the product gave', ['const ok = result.rows.every(row => row.state === "done");', ends], ['const ok = result.rows.every(row => row.state === "done");']],
    ['a thing looked up by its name', ["const target = scenes.find(scene => scene.id === 'ONE');", "if (!target) return simWorldFailure('no', 'yes');"], []],
    ['a branch of a helper that only decides', ['const equal = (a: unknown, b: unknown) => {', "if (a !== b) { throw Error('differs'); }", '};'], []],
    ['a fixed look of a helper', [throwing, "equal('a', 'a');"], []],
    ['two of one name, one of them silent', [throwing, 'function other() { const equal = (_a: unknown, _b: unknown) => 0; equal(result.a, result.b); }'], []],
    ['a fixed yes', ['const ok = true as boolean;', ends], []],
    ['a verdict taken over', ['const ok = result.ok;', ends], []],
    ['a double no', ['const ok = !!result.value;', ends], []],
    ['a thing compared with itself', ['const ok = result.rows === result.rows;', ends], []],
    ['a constant of another function', ['function other() { const ok = result.lists === 1; return product(ok); }', ends], []],
    ['another name is returned', ['const ok = result.lists === 1; const fine = result.fine;', 'return fine ? { ok: true } : { ok: false };'], []],
    ['a comparison that is only reported', ['const listed = result.lists === 1;', 'return { ok: true, listed };'], []],
    ['a value the scene wrote itself', ["const wrote = { lists: 1 }; const names = ['a']; names.push('b');", "const ok = wrote.lists === 1 && names.length === 2 && JSON.stringify(wrote) === '{}';", ends], []],
    ['fixed values', ["const ok = 'one' === 'one' && 1 + 1 === 2;", ends], []],
    ['a verdict written twice', ['let ok = result.lists === 1;', 'ok = true;', ends], []],
    ['not a constant', ['let ok = result.lists === 1;', ends], []],
  ] as [string, string[], string[]][]) {
    const before = verdictLines(text, false), added = verdictLines(text, true).filter(line => !before.includes(line));
    want(`verdict: ${label}`, JSON.stringify(added) === JSON.stringify(expected), { added, before });
  }
  const verdictScene = ['const ok = result.lists === 1;', ends].join('\n');
  const quoting = async (input: Parameters<typeof quotingReader>[0]) => ({ ...(await reader(input)), requirements: [{ id: 'C1', classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'], reason: 'It measures `const ok = result.lists === 1;`' }] });
  const escaped: Record<string, string> = {}, escapedSource = ['const ok = result.name === "one";', ends].join('\n');
  const doubled = 'It measures const ok = result.name === ' + String.raw`\"one\";`;
  const escapedRow = await reviewSceneRows(oneRow, proofEvidence, heads, () => escapedSource, async input => ({ ...(await quoting(input)), requirements: [{ id: 'C1', classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'], reason: doubled }] }), {}, 'ESCAPED', undefined, undefined, main, undefined, escaped, undefined, { verdictLines: true });
  want('a quote with doubled backslashes is still the line', escapedRow.has('C1'), escaped);
  for (const verdictLinesOn of [true, false]) {
    const answer: Record<string, string> = {};
    const seen = await reviewSceneRows(oneRow, proofEvidence, heads, () => verdictScene, quoting, {}, 'VERDICT', undefined, undefined, main, undefined, answer, undefined, { verdictLines: verdictLinesOn });
    want(`a verdict line answers the row only where it is allowed (${verdictLinesOn})`, seen.has('C1') === verdictLinesOn && answer.C1 === (verdictLinesOn ? 'by reader' : 'no quoted check line (1/3)'), answer);
  }
  const missed: Record<string, string> = {};
  await reviewSceneRows(oneRow, proofEvidence, heads, () => checkSource, noQuote, {}, 'MISSED', undefined, undefined, main, undefined, missed);
  want('lost quote is named', missed.C1 === 'no quoted check line (1/3)', missed);
  const untrusted: Record<string, string> = {}, unreadable: Record<string, string> = {}, different: Record<string, string> = {};
  await reviewSceneRows(oneRow, proofEvidence, heads, () => checkSource, async () => ({ trusted: false, status: 'yellow', card: { to: 'JUD', reason: 'untrusted' } }), {}, 'UNTRUSTED', undefined, undefined, main, undefined, untrusted);
  await reviewSceneRows(oneRow, proofEvidence, heads, () => null, reader, {}, 'UNREADABLE', undefined, undefined, main, undefined, unreadable);
  await reviewSceneRows(oneRow, proofEvidence, [{ pr: 101, head: 'a' }, { pr: 102, head: 'b' }], head => head === 'a' ? 'first source' : head === 'b' ? 'second source' : 'third source', reader, {}, 'DIFFERENT', undefined, undefined, main, undefined, different);
  want('untrusted reader is named', untrusted.C1 === 'reader not trusted (1/3)', untrusted);
  want('unreadable scene is named', unreadable.C1 === 'scene text not readable at the landed heads', unreadable);
  want('different texts are named', different.C1 === 'heads hold different texts and none is the text of main', different);
  const broken: Record<string, string> = {}, retries: Record<string, string> = {};
  for (let i = 0; i < 3; i++) await reviewSceneRows(oneRow, proofEvidence, heads, () => checkSource, async () => { throw Error('broken'); }, retries, 'BROKEN', undefined, undefined, main, undefined, broken);
  want('broken reader is named with its retry limit', broken.C1 === 'reader broke off (3/3)', broken);
  const notMeasured = async (input: Parameters<typeof quotingReader>[0]) => ({ ...(await reader(input)), requirements: [{ id: 'C1', classification: 'must' as const, fulfilled: false, evidenceIds: [], reason: 'not measured' }] });
  const saved: Record<string, string> = {}, said: Record<string, string> = {};
  await reviewSceneRows(oneRow, proofEvidence, heads, () => checkSource, notMeasured, saved, 'NOT-MEASURED', undefined, undefined, main, undefined, said);
  const before = readerCalls;
  await reviewSceneRows(oneRow, proofEvidence, heads, () => checkSource, notMeasured, saved, 'NOT-MEASURED', undefined, undefined, main, undefined, said);
  want('not measured is named and not asked twice', said.C1 === 'the reader does not see it measured' && before === readerCalls, { said, before, readerCalls });

  try {
    const patch = (path: string, name: string) => `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-export const ${name} = true;\n+export const ${name} = false;\n`;
    let product: string[] = [], productRefused = false;
    try { product = patchPaths(repo, patch('src/kit/another.ts', 'evidence')); }
    catch (error) { if (error instanceof Error && error.message.includes('patch touches scene')) productRefused = true; else throw error; }
    let fixtureRejected = false;
    try { patchPaths(repo, patch('src/fixtures/example.ts', 'fixture')); }
    catch (error) { if (error instanceof Error && error.message.includes('patch touches scene')) fixtureRejected = true; else throw error; }
    want('the measuring door rejects fixture patches while accepting product patches', !productRefused && JSON.stringify(product) === JSON.stringify(['src/kit/another.ts']) && fixtureRejected, { product, productRefused, fixtureRejected });
  } catch (error) {
    ctx.recorder.event('patch-validation-failed', { error: String(error) });
    failures.push(String(error));
  }

  try {
    const part = { text: 'approval evidence' }, row = { cell: 'HASH', id: 'C1', textHash: 'hash', scene: PROOF.ref, parts: [part] };
    const record: Measurement = { cell: row.cell, row: row.id, part: part.text, rowHash: row.textHash, scene: row.scene, ...baseline,
      commit: main, patch: 'patch', firstRedLine: 'C1 approval evidence', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: now }; // source: #54762
    const result = assessRow(row, () => null, [record]);
    want('unreadable current hashes are reported for the row', !result.proven && result.cause === 'current files unreadable', result);
  } catch (error) {
    ctx.recorder.event('hash-assessment-failed', { error: String(error) });
    failures.push(String(error));
  }

  // The task card has no row answers of its own and must say so even when the scene receipt is green.
  try {
    const { Command } = await import('commander');
    const { registerTaskReadCommands } = await import('../../../cli/tasks-read-cli.js');
    const { writeTaskCards } = await import('../../../task-agent/task-hand.js');
    const { contractDocumentBlock } = await import('../../../kit/goal-contract/index.js');
    const taskStatePath = join(root, 'task-card.json'), task = 'ta-undo-card';
    writeTaskCards(taskStatePath, [{ id: task, status: 'landed', createdAt: now, text: 'UNDO-CARD', history: [], pr: 101 }]);
    const summary = { schema: 'sim-world.summary/1', runId: `101-${main.slice(0, 12)}-fixture`, // source: #54762
      scenarios: [1, 2, 3, 4, 5].flatMap(seed => ['legacy', 'graph'].map(engine => ({ scenario: SCENE, world: 'supervisors', engine, seed, verdict: 'pass' }))) }; // source: #54762
    const body = `${contractDocumentBlock(contract)}\n\n\`\`\`json\n${JSON.stringify(summary)}\n\`\`\`\n`;
    const status = { number: 101, head: main, base: 'main', draft: false, state: 'MERGED' as const, title: 'UNDO-CARD', author: 'sim', body, files: [PRODUCT] };
    const lines: string[] = [], cli = new Command().exitOverride();
    registerTaskReadCommands(cli, { taskStatePath, output: line => lines.push(line), registerSink: async () => undefined,
      cardSettlementReads: { stateRoot: join(root, 'card-state'), repo, prNow: async () => status, receipt: () => null, security: () => [], summaries: () => [] } });
    await cli.parseAsync(['tasks', 'show', task, '--json'], { from: 'user' });
    const card = JSON.parse(lines[0]!) as { settlement?: { settled?: unknown; next?: string } };
    want('task card names unread scene answers and is not settled', card.settlement?.settled === false && !!card.settlement.next?.includes('scene row answers not read'), card.settlement);
  } catch (error) {
    ctx.recorder.event('task-card-failed', { error: String(error) });
    failures.push(String(error));
  }

  async function example(name: string, change?: string) {
    const state = join(root, name), id = `CELL-${name.toUpperCase()}`, memory = fileMemory(state);
    const rows: RowParts[] = Object.entries(texts).map(([row, text]) => ({ cell: id, row, textHash: rowTextHash(row === 'U1' && change !== 'event-only' ? `test: ${text}` : text), scene: PROOF.ref,
      parts: [{ text: `${row} approval first` }, ...(row === 'C1' ? [{ text: `${row} approval second` }] : [])], at: now }));
    if (change === 'alternate' || change === 'alternate-green' || change === 'alternate-carry' || change === 'alternate-carry-denied') for (const row of rows) Object.assign(row, { scene: `supervisors/${ALT}` });
    const records: Measurement[] = rows.flatMap(row => row.parts.map(part => ({ cell: id, row: row.row, part: part.text, rowHash: row.textHash,
      ...(row.scene === PROOF.ref ? baseline : currentHashes(repo, main, row.scene, [PRODUCT])), scene: row.scene, commit: main, patch: `--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -1 +1 @@\n-export const approval = true;\n+export const approval = false;\n`,
      firstRedLine: `${row.row} approval check failed`, greenSeeds: [1, 2, 3, 4, 5], without: 'red' as const, server: 'sim', time: now })));
    records[1] = { ...records[1]!, ...currentHashes(repo, main, rows[0]!.scene, ['src/kit/another.ts']),
      patch: '--- a/src/kit/another.ts\n+++ b/src/kit/another.ts\n@@ -1 +1 @@\n-export const evidence = true;\n+export const evidence = false;\n' };
    if (change === 'words-positive') for (let i = 0; i < records.length; i++) records[i] = { ...records[i]!, firstRedLine: ({ C1: 'approval decision check failed', E1: 'missing evidence check failed', U1: 'approval receipt check failed' } as Record<string, string>)[records[i]!.row]! };
    if (change === 'missing' || change === 'no-reader' || change === 'break') records.splice(1, 1);
    if (change === 'words') records[0] = { ...records[0]!, firstRedLine: 'Expected values to be strictly equal' };
    if (change === 'enoent') records[0] = { ...records[0]!, firstRedLine: 'ENOENT C1 approval' };
    if (change === 'trace') records[0] = { ...records[0]!, firstRedLine: '    at C1 (approval.ts:4:1)' };
    if (change === 'error-header') records[0] = { ...records[0]!, firstRedLine: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:' };
    if (change === 'error-words') records[0] = { ...records[0]!, firstRedLine: 'AssertionError [ERR_ASSERTION]: approval decision check failed' };
    if (change === 'dump') records[0] = { ...records[0]!, firstRedLine: '{"approval":"decision"}' };
    if (change === 'nonproduct') records[0] = { ...records[0]!, ...currentHashes(repo, main, PROOF.ref, ['src/ux-sim/fixture.ts']),
      patch: '--- a/src/ux-sim/fixture.ts\n+++ b/src/ux-sim/fixture.ts\n@@ -1 +1 @@\n-export const fixture = true;\n+export const fixture = false;\n' };
    const excluded = ({ 'fixture-dir': 'src/fixtures/example.ts', 'fixture-file': 'src/kit/example.fixture.ts', 'test-file': 'src/kit/example-test.ts' } as Record<string, string>)[change ?? ''];
    if (excluded) records[0] = { ...records[0]!, ...currentHashes(repo, main, PROOF.ref, [excluded]),
      patch: `--- a/${excluded}\n+++ b/${excluded}\n@@ -1 +1 @@\n-export const fixture = true;\n+export const fixture = false;\n` };
    if (change === 'sensitive-file') records[0] = { ...records[0]!, ...currentHashes(repo, main, PROOF.ref, ['src/payment.ts']),
      patch: '--- a/src/payment.ts\n+++ b/src/payment.ts\n@@ -1 +1 @@\n-export const amount = true;\n+export const amount = false;\n' };
    if (change === 'security-file') records[0] = { ...records[0]!, ...currentHashes(repo, main, PROOF.ref, ['src/auth/login.ts']),
      patch: '--- a/src/auth/login.ts\n+++ b/src/auth/login.ts\n@@ -1 +1 @@\n-export const login = true;\n+export const login = false;\n' };
    writeUndoStore(state, rows, records);
    if (!change) {
      const otherRow = { ...rows[0]!, cell: 'CELL-OTHER', parts: [rows[0]!.parts[0]!] };
      const unreadable = { ...records[0]!, cell: 'CELL-OTHER', productFiles: { 'src/missing.ts': 'unreadable' },
        patch: '--- a/src/missing.ts\n+++ b/src/missing.ts\n@@ -1 +1 @@\n-export const approval = true;\n+export const approval = false;\n' };
      writeUndoStore(state, [otherRow], [unreadable]);
    }
    if (change === 'seal') {
      const file = join(state, 'undo-records', 'records.jsonl');
      const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
      const first = JSON.parse(lines[0]!); first.firstRedLine = 'C1 approval forged'; lines[0] = JSON.stringify(first); writeFileSync(file, lines.join('\n') + '\n');
    }
    const c = change === 'row' ? { ...contract, core: [{ ...contract.core[0]!, claim: 'The approval decision preserves the changed evidence' }] }
      : change === 'missing' ? { ...contract, core: [{ ...contract.core[0]!, claim: `${texts.C1}, and the scene is red when the change is taken out` }] }
      : change === 'security' ? { ...contract, core: [{ ...contract.core[0]!, security4: 'secret' as const }] } : contract;
    let cell: CellIn = { id, title: change === 'customer' || change === 'money' || change === 'deletion' ? change : id, status: 'yellow', contract: c, evidence: '#101' };
    const facts = new Map<number, PrFacts>([[101, { pr: 101, merged: true, landedHead: main, files: [PRODUCT], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } } as PrFacts]]);
    const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `101-${main.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
    if (change === 'alternate-green' || change === 'alternate-carry' || change === 'alternate-carry-denied') summaries.push(...summaries.map(s => ({ ...s,
      runId: s.runId.replace(SCENE, ALT).replace(main.slice(0, 12), change === 'alternate-green' ? main.slice(0, 12) : prior.slice(0, 12)), // source: #54762
      summary: { scenarios: s.summary.scenarios.map(row => ({ ...row, scenario: ALT })) } })));
    let other: CellIn | undefined;
    if (!change) {
      const otherId = 'CELL-OTHER';
      other = { id: otherId, title: otherId, status: 'yellow', contract, evidence: '#102' };
      const fact = facts.get(101)!;
      facts.set(102, { ...fact, pr: 102, binding: { ...fact.binding!, declared: [otherId] } });
      summaries.push(...summaries.map(s => ({ ...s, runId: s.runId.replace(/^101-/u, '102-') })));
    }
    let asked = 0, otherAsked = 0, alternateReads = 0, sceneReads = 0;
    const sourceAt = gitSceneSourceAt(repo);
    const ports = { memory, cellReviewContext: { stateRoot: state, repo, main: change === 'scene' ? sceneChanged : change === 'product' ? productChanged : main },
      merged: new Set(facts.keys()), freshFacts: () => facts, readCell: (which: string) => which === id ? cell : other ?? null,
      sign: (which: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => { if (which === id) cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; else if (other) other = { ...other, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      simSourceAt: (head: string, path: string, pr: number) => { sceneReads++; return sourceAt(head, path, pr); }, simSummaries: () => summaries,
      prSimSummaries: () => { alternateReads++; return []; }, doorHoldMs: 0,
      undoMeasurementRefusal: (input: { cell: string; rows: readonly string[] }) => enqueueUndoMeasurement(state, input),
      ...(change === 'alternate-carry' || change === 'alternate-carry-denied' ? { simCarries: () => ({ ok: change === 'alternate-carry' }) } : {}),
      ...(change === 'no-reader' || change === 'complete-no-reader' ? {} : { judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => { if (input.cellId === id) asked++; else otherAsked++; if (change === 'break') throw Error('reader broke off'); const response = await quotingReader(input); if (!response.trusted) return response; return (change && change !== 'alternate-green' && change !== 'alternate-carry' && change !== 'words-positive' && change !== 'error-words' && change !== 'event-only') || input.cellId !== id ? { ...response, requirements: response.requirements.map(q => ({ ...q, fulfilled: false, reason: 'not measured' })) } : response; } }),
    } as unknown as ButlerPorts;
    const tick = () => withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ now: new Date(now), version: '9.9.9', cells: other ? [cell, other] : [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports));
    const first = await tick(); const firstAsked = asked, firstOtherAsked = otherAsked, firstSceneReads = sceneReads; await tick();
    const secondAsked = asked;
    if (change === 'break') { await tick(); await tick(); }
    const sign = memory.cases().find(c => c.kind === 'sign' && c.subject === id);
    const refusal = memory.cases().find(c => c.kind === 'sign-refused' && c.subject === id);
    let goals: Record<string, { goal?: string; done?: string }> = {};
    try { goals = (JSON.parse(readFileSync(join(state, 'loop-agents/fleet-conductor/ledger.json'), 'utf8')) as { goals: typeof goals }).goals; } catch { /* no goal was written */ }
    ctx.recorder.event('undo-row', { name, status: cell.status, asked, firstAsked });
    return { status: cell.status, asked, firstAsked, secondAsked, otherStatus: other?.status, otherAsked, firstOtherAsked, alternateReads, firstSceneReads, sign, refusal, goals, refused: first.signRefused };
  }

  try {
    const priority = await priorityRound(join(root, 'priority'));
    want('new receipts sign before unchanged carried refusals across shards', priority.firstSigned === 0 && JSON.stringify(priority.secondSigned) === JSON.stringify(['N-1']) && priority.staleDeferred, priority);
    const good = await example('good');
    want('all parts by record sign with no reader', good.status === 'green' && good.asked === 0, good);
    want('the other cell is asked in the same round and stays yellow', good.otherStatus === 'yellow' && good.otherAsked > 0, good);
    want('the other answer is reused in the next round', good.otherAsked === good.firstOtherAsked, good);
    want('the counted scene receipt is not read again for its record', good.alternateReads === 0, good);
    const answers = good.sign?.extra?.rowAnswers as Record<string, string> | undefined;
    want('case records each row by record with its time', ['C1', 'E1', 'U1'].every(id => answers?.[id] === `by record ${now}`), good.sign);
    const alt = await example('alternate-green', 'alternate-green');
    want('another recorded scene with counted green receipts answers without a reader', alt.status === 'green' && alt.asked === 0, alt);
    const carried = await example('alternate-carry', 'alternate-carry');
    want('a counted carried receipt for the recorded scene answers without a reader', carried.status === 'green' && carried.asked === 0, carried);
    const words = await example('words-positive', 'words-positive');
    want('red check words without a row id can answer that row', words.status === 'green' && words.asked === 0, words);
    for (const name of ['error-words', 'event-only']) {
      const result = await example(name, name);
      want(`${name} answers by record without a reader`, result.status === 'green' && result.asked === 0, result);
    }
    const unavailable = await example('no-reader', 'no-reader');
    const completeWithoutReader = await example('complete-no-reader', 'complete-no-reader');
    const retry = await example('break', 'break');
    want('broken reader is retried twice then carried on round four', retry.firstAsked === 1 && retry.secondAsked === 2 && retry.asked === 3, retry);
    const unanswered = unavailable.refusal?.extra?.rowAnswers as Record<string, string> | undefined;
    want('an unavailable reader leaves the row explicitly unanswered', unavailable.status === 'yellow' && unanswered?.C1 === 'reader not trusted', unanswered);
    want('an unavailable reader causes no extra scene source read', completeWithoutReader.status === 'green' && unavailable.firstSceneReads === completeWithoutReader.firstSceneReads, { unavailable: unavailable.firstSceneReads, complete: completeWithoutReader.firstSceneReads });
    for (const name of ['missing', 'seal', 'row', 'scene', 'product', 'nonproduct', 'fixture-dir', 'fixture-file', 'test-file', 'words', 'enoent', 'trace', 'error-header', 'dump', 'security', 'money', 'deletion', 'customer', 'sensitive-file', 'security-file', 'alternate', 'alternate-carry-denied']) {
      const result = await example(name, name);
      // A cell about money, a secret, deletion or customers waits for a held proof and DIRECTOR's reading, so no reader is asked before.
      if (['security', 'money', 'deletion', 'customer'].includes(name)) {
        want(`${name} waits for a held proof and stays yellow`, result.status === 'yellow' && result.asked === 0 && result.refused.some((r: { why: string }) => r.why.includes('is signed only by a held scene proof')), result);
        continue;
      }
      want(`${name} asks the reader and stays yellow`, result.status === 'yellow' && result.firstAsked > 0, result);
      if (name === 'missing') want('missing undo automatically makes exactly one fleet measurement goal across repeated ticks', Object.keys(result.goals).length === 1 && Object.values(result.goals)[0]?.goal?.includes('Measure the missing undo records for board cell CELL-MISSING, rows C1') === true && Object.values(result.goals)[0]?.done === 'Sealed undo records for each missing row of CELL-MISSING answer the judge', result.goals);
      want(`${name} case names its reader`, Object.values((result.refusal?.extra?.rowAnswers ?? {}) as Record<string, string>).includes('the reader does not see it measured'), result.refusal);
      want(`${name} asks nothing new on the second round`, result.asked === result.firstAsked, result);
    }
  } catch (error) {
    ctx.recorder.event('judge-round-failed', { error: String(error) });
    failures.push(String(error));
  }
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'Sealed undo records answer the judge row', run },
];
