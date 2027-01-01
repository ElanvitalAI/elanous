import { Command } from 'commander';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import { askHash, contractHash, jointVerdict, proofHashes, readingVerdict, type CellProof, type SceneResult } from '../../../kit/cell-proof/index.js';
import { verifyCell } from '../../../kit/cell-proof/read.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'READING-IN-PRODUCT', REF = 'judge/KEEP-ITEM', SOURCE = 'src/ux-sim/sim-world/judge/keeper.ts', PRODUCT = 'src/kit/keep-item.ts';
const check = "if (keep('item') !== 'item') throw Error('item lost');", edge = "if (keep('') !== '') throw Error('empty lost');";
const testOnly = "expect(keep('test')).toBe('test');", productOnly = 'export const keep = value => value;';
const run: SimWorldScenario['run'] = async ctx => {
  const repo = mkdtempSync(join(ctx.universeRoot, 'reading-')), git = gitAt(repo);
  const g = (...args: string[]) => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (file: string, body: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), body + '\n'); };
  const commitAll = (subject: string) => { g('add', '.'); g('commit', '-qm', subject); return g('rev-parse', 'HEAD'); };
  g('init', '-q');
  put(PRODUCT, "export const keep = value => '';"); put('src/entry.ts', "export { keep } from './kit/keep-item.js';");
  const parent = commitAll('before');
  put(PRODUCT, productOnly);
  put('src/ux-sim/worlds/packs/judge/keep.yaml', `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}`);
  put(SOURCE, `import { keep } from '../../../kit/keep-item.js';\n${check}`);
  const commit = commitAll('Keep the item (#101)');
  put(SOURCE, `import { keep } from '../../../kit/keep-item.js';\nimport { helper } from './helper.js';\nimport type { Sample } from './sample.test.js';\n${check}\nhelper();`);
  put('src/ux-sim/sim-world/judge/helper.ts', `import { keep } from '../../../kit/keep-item.js';\nexport function helper() {\n${edge}\n}`);
  put('src/ux-sim/sim-world/judge/sample.test.ts', `export type Sample = string;\n${testOnly}`);
  const main = commitAll('main adds the edge'); g('update-ref', 'refs/remotes/origin/main', main);
  put(SOURCE, 'uncommitted text cannot be evidence');
  const method = { kind: 'sim', ref: REF, status: 'exists' } as const;
  const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
    core: [{ id: 'C1', claim: 'Keep the item', security4: 'none', proof: method }], edges: [{ id: 'E1', case: 'Keep an empty item', expect: 'pinned', proof: method }],
    universe: [{ id: 'U1', universe: 'test', event: 'Send the item through keep', proof: method }] };
  const cell = { id: 'KEEP-ITEM', title: 'Keep what arrived', doneCriterion: 'Return the same item', contract };
  const measured = (green: boolean): SceneResult[] => [{ scene: REF, green, crash: false, seconds: 1, line: green ? '' : 'red run lost the item' }];
  const ask = { v: 1, cell: cell.id, contractHash: contractHash(contract), version: 'one', pr: 101, parent, commit, main, scenes: [REF], reverted: [PRODUCT], kept: [] } as const;
  const proof: CellProof = { ...ask, kind: 'proof', askHash: askHash(ask), outcome: 'proved', cause: '', with: measured(true), without: measured(false), onmain: measured(true), seconds: 3, ...proofHashes(repo, main, [REF], [PRODUCT]) };
  const failures: string[] = [];
  const want = (name: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${name} expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const answer = (line = check, seen = true, hole = 'none') => JSON.stringify({ goal: { covers: 'whole', text: '' }, rows: [
    { row: 'C1', seen, line, hole: 'none', text: '' }, { row: 'E1', seen: true, line: edge, hole, text: hole === 'edge' ? 'A second empty item is missing' : '' },
    { row: 'U1', seen: true, line: check, hole: 'none', text: '' }] });
  const example = async (name: string, answers: string[], expected: string, questions = 1) => {
    const prompts: string[] = [];
    const result = await verifyCell(repo, cell, proof, async prompt => {
      const i = prompts.push(prompt);
      return { text: answers[i - 1] ?? '', conversation: `turn-${i}`, brain: `answered-${i}` };
    });
    const readers = result.readers.map(r => ({ ...r, verdict: readingVerdict(r.rows, ['C1', 'E1', 'U1'], r.goal) })), verdict = jointVerdict(readers);
    want(`${name} joint reading`, expected, verdict);
    want(`${name} conversations including retries`, answers.length, prompts.length);
    want(`${name} same question without previous answers`, questions, new Set(prompts).size);
    ctx.recorder.event('reading', { name, verdict, turns: prompts.length });
    return { result, prompt: prompts[0] ?? '' };
  };
  const proofFile = join(ctx.universeRoot, 'reading-proof.json');
  writeFileSync(proofFile, JSON.stringify(proof));
  let cliCalls = 0;
  const runCommand = async (onHq: boolean) => {
    const cli = new Command().exitOverride();
    registerSimCommands(cli, { cellProof: { onHq, repo, cell: () => cell, ask: async () => ({ text: answer(), brain: 'brain', conversation: `cli-${++cliCalls}` }) } });
    const out: string[] = [], err: string[] = [], log = console.log, error = console.error, code = process.exitCode;
    process.exitCode = 0;
    console.log = (...args: unknown[]) => { out.push(args.map(String).join(' ')); };
    console.error = (...args: unknown[]) => { err.push(args.map(String).join(' ')); };
    try { await cli.parseAsync(['sim', 'verify-cell', cell.id, '--proof', proofFile], { from: 'user' }); return { out, err, code: Number(process.exitCode ?? 0) }; }
    finally { console.log = log; console.error = error; process.exitCode = code ?? 0; }
  };
  const cliGood = await runCommand(true);
  want(`eln sim verify-cell exit (stderr: ${cliGood.err.join('; ')})`, 0, cliGood.code);
  want('eln sim verify-cell one reading line', 1, cliGood.out.length);
  want('eln sim verify-cell reading kind', 'reading', JSON.parse(cliGood.out[0] ?? '{}').kind);
  const beforeOffHq = cliCalls, offHq = await runCommand(false);
  want('eln sim verify-cell outside headquarters exit nonzero', true, offHq.code !== 0);
  want('outside headquarters refusal', true, offHq.err.join(' ').includes('headquarters'));
  want('outside headquarters brain calls', beforeOffHq, cliCalls);
  const good = answer(), { result, prompt } = await example('all rows', [good, good], 'enough');
  want('answering brains and conversations', [['answered-1', 'turn-1'], ['answered-2', 'turn-2']], result.readers.map(r => [r.brain, r.conversation]));
  want('proof identity', [1, 'reading', cell.id, ask.contractHash, commit], [result.v, result.kind, result.cell, result.contractHash, result.proofCommit]);
  const stored = recordCellProofs([proof, result], { repo, root: join(ctx.universeRoot, 'reading-store'), now: () => new Date('2026-12-26T00:00:00Z'),
    cell: id => id === cell.id ? cell : undefined, register: () => {}, onBoard: id => id === cell.id });
  want('the sealed door takes the proof and the reading', ['proved', 'enough'], stored.map(r => r.stored ? r.outcome : r.why));
  for (const part of ['E1: Keep an empty item -> pinned', 'Keep what arrived\nReturn the same item', '+' + productOnly, 'red run lost the item', check, edge]) want(`question contains ${part}`, true, prompt.includes(part));
  want('test file stays outside the question', false, prompt.includes(testOnly));
  await example('one edge', [good, answer(check, true, 'edge')], 'edge-hole');
  // An ordinary cell: the gap of one reader goes to another conversation (TWO-READERS-REFUSE-TOGETHER), and only then the reading stops.
  await example('unseen core stops after the second word', [answer('', false), JSON.stringify({ points: [{ point: 1, line: '', hole: 'critical', text: 'no check' }] })], 'critical', 2);
  await example('unsupported twice', [answer('no such check'), answer('no such check'), good], 'no-answer');
  await example('test quote', [good, answer(testOnly), answer(testOnly)], 'no-answer');
  await example('product quote', [answer(productOnly), answer(productOnly), good], 'no-answer');
  await example('malformed then answered', ['bad JSON', good, good], 'enough');
  // Keep the local scene edit off main so both readers can still quote the checks.
  put('src/entry.ts', 'export const gone = true;');
  g('commit', '-qm', 'only the scene still names the file', '--', 'src/entry.ts');
  g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
  await example('no shipped caller', [good, good], 'no-answer');
  put('src/entry.ts', "// import { keep } from './kit/keep-item.js';");
  g('commit', '-qm', 'only a comment names the file', '--', 'src/entry.ts');
  g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
  await example('comment-only caller', [good, good], 'no-answer');
  const pack = 'src/ux-sim/worlds/packs/judge/keep.yaml';
  put(pack, `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}\n  - id: NEIGHBOUR\n    module: src/ux-sim/sim-world/judge/other.ts`);
  g('commit', '-qm', 'neighbour added', '--', pack); g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
  const neighbour = await runCommand(true);
  want('neighbour row does not refuse reading', 0, neighbour.code);
  want('neighbour row was read', 'reading', JSON.parse(neighbour.out[0] ?? '{}').kind);
  put(pack, `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}\n    description: changed row\n  - id: NEIGHBOUR\n    module: src/ux-sim/sim-world/judge/other.ts`);
  g('commit', '-qm', 'own row changed', '--', pack); g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
  const beforeRow = cliCalls, rowChanged = await runCommand(true);
  want('changed own row refuses', true, rowChanged.code !== 0 && rowChanged.err.join(' ').includes('measure it again'));
  want('changed own row does not ask', beforeRow, cliCalls);
  put(pack, `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}\n  - id: NEIGHBOUR\n    module: src/ux-sim/sim-world/judge/other.ts`);
  g('commit', '-qm', 'restore own row', '--', pack); g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
  const missing = { ...proof, sceneFiles: Object.fromEntries(Object.entries(proof.sceneFiles!).filter(([f]) => !f.includes('#'))) };
  writeFileSync(proofFile, JSON.stringify(missing));
  const beforeMissing = cliCalls, missingResult = await runCommand(true);
  want('missing row hash refuses', true, missingResult.code !== 0 && missingResult.err.join(' ').includes('hash was not recorded') && missingResult.err.join(' ').includes('measure it again'));
  want('missing row hash does not ask', beforeMissing, cliCalls);
  writeFileSync(proofFile, JSON.stringify(proof));
  const commentCases = [
    ['block', 'src/entry.ts', `/* import './kit/keep-item.js'; */`],
    ['shell', 'scripts/mention.sh', `# bun ${PRODUCT}`],
    ['extensionless shell', 'bin/hq-failover', `#!/bin/sh\n# bun ${PRODUCT}`],
    ['unknown kind', 'bin/mystery', `  # bun ${PRODUCT}`],
    ['dockerfile', 'scripts/Dockerfile', `# bun ${PRODUCT}`],
    ['html', 'src/mention.html', `<!-- "${PRODUCT}" -->`],
  ] as const;
  for (const [name, file, content] of commentCases) {
    put('src/entry.ts', 'export const gone = true;'); put(file, content);
    g('add', '.'); g('reset', '-q', '--', SOURCE); g('commit', '-qm', name); g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
    const result = await runCommand(true);
    want(`${name} comment CLI reading`, 'no-answer', jointVerdict((JSON.parse(result.out[0] ?? '{}').readers ?? []).map((r: { rows: never[]; goal?: never }) => ({ ...r, verdict: readingVerdict(r.rows, ['C1', 'E1', 'U1'], r.goal) }))));
    put(file, '');
  }
  put('policies/registration.yaml', `module: "${PRODUCT}"`);
  g('add', '.'); g('reset', '-q', '--', SOURCE); g('commit', '-qm', 'policy registration'); g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
  const registered = await runCommand(true);
  want('policy registration CLI reading', 'enough', jointVerdict((JSON.parse(registered.out[0] ?? '{}').readers ?? []).map((r: { rows: never[]; goal?: never }) => ({ ...r, verdict: readingVerdict(r.rows, ['C1', 'E1', 'U1'], r.goal) }))));
  put(SOURCE, `${check} // changed after proof`);
  g('commit', '-qm', 'scene changed', '--', SOURCE);
  g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'HEAD'));
  const beforeChanged = cliCalls, cliChanged = await runCommand(true);
  want('eln sim verify-cell changed scene exit nonzero', true, cliChanged.code !== 0);
  want('eln sim verify-cell changed scene message', true, cliChanged.err.join(' ').includes('the scene changed after the proof: measure it again'));
  want('eln sim verify-cell changed scene brain calls', beforeChanged, cliCalls);
  let calls = 0, error = '';
  try { await verifyCell(repo, cell, proof, async () => { calls++; return { text: good, brain: 'brain', conversation: 'one' }; }); }
  catch (e) { error = e instanceof Error ? e.message : String(e); }
  want('changed scene refusal', 'the scene changed after the proof: measure it again', error);
  want('changed scene brain calls', 0, calls);
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'A proof is read by independent conversations against the scene on main', run },
];
