// 12-30: 43 cells had an honest green scene over a product file that no other product file uses; 11 were signed and no person ever met the work.
// Real: the look over the repository, the kept list, the question, the store's door. Synthetic: the repository and what the readers say.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import { askHash, contractHash, proofHashes, writeProofRecord, type CellProof, type SceneResult } from '../../../kit/cell-proof/index.js';
import { verifyCell } from '../../../kit/cell-proof/read.js';
import { keptAt, unnamedOn } from '../../../kit/cell-proof/unnamed.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'READER-IS-TOLD-NOBODY-USES-IT', REF = 'judge/PLAN-SHOWN', SOURCE = 'src/ux-sim/sim-world/judge/plan-shown.ts', LOOSE = 'src/kit/plan-view.ts', USED = 'src/kit/plan-text.ts';
const CHECK = "if (view('paid') !== 'Plan: paid') throw Error('the plan is not shown');";
const FACT = `this scene drives ${LOOSE}, which no other product file uses`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'The reader is told when a scene drives a product file that nobody uses, and still decides alone', async run(ctx) {
  const repo = mkdtempSync(join(ctx.universeRoot, 'nobody-uses-')), git = gitAt(repo);
  const g = (...args: string[]) => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status === 1 && args[0] === 'grep') return ''; if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (file: string, body: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), `${body}\n`); };
  const land = (subject: string) => { g('add', '.'); g('commit', '-qm', subject); const at = g('rev-parse', 'HEAD'); g('update-ref', 'refs/remotes/origin/main', at); return at; };
  g('init', '-q'); put(USED, "export const text = plan => '';"); put('src/entry.ts', "export { text } from './kit/plan-text.js';"); const parent = land('before');
  put(USED, "export const text = plan => 'Plan: ' + plan;"); put(LOOSE, "import { text } from './plan-text.js';\nexport const view = plan => text(plan);");
  put('src/kit/plan-view.test.ts', "import { view } from './plan-view.js';"); put('docs/plan.md', `The view is in ${LOOSE}`);
  put('src/ux-sim/worlds/packs/judge/plan.yaml', `schema: 1\nworld: judge\nscenarios:\n  - id: PLAN-SHOWN\n    module: ${SOURCE}`); put(SOURCE, `import { view } from '../../../kit/plan-view.js';\n${CHECK}`);
  const commit = land('Show the plan (#101)'), wrong: string[] = [];
  const method = { kind: 'sim', ref: REF, status: 'exists' } as const, runs = (green: boolean): SceneResult[] => [{ scene: REF, green, crash: false, seconds: 1, line: green ? '' : 'the plan is not shown' }];
  const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: 'A person sees the plan', security4: 'none', proof: method }],
    edges: [{ id: 'E1', case: 'There is no plan', expect: 'pinned', proof: method }], universe: [{ id: 'U1', universe: 'test', event: 'Open the plan', proof: method }] };
  const cell = { id: 'PLAN-SHOWN', title: 'Show the plan', doneCriterion: 'A person sees the plan', contract }, keep = join(ctx.universeRoot, 'kept', 'unnamed.json');
  const none = JSON.stringify({ goal: { covers: 'whole', text: '' }, rows: ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: CHECK, hole: 'none', text: '' })) });
  const read = async (name: string) => {
    const main = g('rev-parse', 'HEAD'), root = mkdtempSync(join(ctx.universeRoot, 'store-')), asked: string[] = [];
    const ask = { v: 1, cell: cell.id, contractHash: contractHash(contract), version: 'one', pr: 101, parent, commit, main, scenes: [REF], reverted: [USED], kept: [] } as const;
    const proof: CellProof = { ...ask, kind: 'proof', askHash: askHash(ask), outcome: 'proved', cause: '', with: runs(true), without: runs(false), onmain: runs(true), seconds: 3, at: '2026-12-30T00:00:00.000Z', ...proofHashes(repo, main, [REF], [USED]) };
    writeProofRecord(root, proof);
    const line = await verifyCell(repo, cell, proof, async prompt => { asked.push(prompt); return { text: none, brain: 'reader', conversation: `talk-${asked.length}` }; }, undefined, keep);
    const verdict = recordCellProofs([line], { repo, root, now: () => new Date('2026-12-30T00:02:00.000Z'), cell: () => cell, onBoard: () => false, register: () => {} } as Parameters<typeof recordCellProofs>[1]);
    const seen = { asked: asked.length, told: asked.filter(p => p.includes(FACT)).length, question: asked.every(p => p.includes('does the promise speak of what a person gets in the product?')), verdict: JSON.stringify(verdict) };
    ctx.recorder.event('judge.nobody-uses', { name, ...seen });
    return seen;
  };
  const alone = await read('named by a test and a document only');
  if (!alone.asked || alone.told !== alone.asked || !alone.question) wrong.push(`the reader was told ${alone.told} of ${alone.asked} times`);
  if (!alone.verdict.includes('enough')) wrong.push(`the fact alone changed the answer of the readers: ${alone.verdict.slice(0, 200)}`);

  // One look for a whole commit: another process finds the kept list and searches nothing.
  const main = g('rev-parse', 'HEAD'); let looks = 0; const counted = (...args: string[]) => { looks++; return g(...args); };
  const at = (commit: string) => keptAt(keep, commit);
  if (!existsSync(at(main)) || (JSON.parse(readFileSync(at(main), 'utf8')) as { main: string }).main !== main) wrong.push('the list of this commit was not kept');
  // Readers stand on different commits in turn: each finds the list of its own, and nobody searches twice.
  unnamedOn(counted, parent, keep); const first = looks;
  const again = unnamedOn(counted, main, keep); unnamedOn(counted, parent, keep); unnamedOn(counted, main, keep);
  ctx.recorder.event('judge.one-look-per-commit', { first, more: looks - first });
  if (!first || looks !== first || !again.includes(LOOSE)) wrong.push(`a kept list was not used: ${looks - first} more looks`);
  // A reader that comes while another one looks waits for that answer.
  const seat = `${at(commit)}.lock`; unnamedOn(counted, parent, keep); rmSync(at(commit), { force: true }); const before = looks;
  const list = JSON.stringify({ main: commit, files: [LOOSE] });
  const other = spawn(process.execPath, ['-e', `const fs = require('node:fs'), [seat, at, list] = process.argv.slice(1); fs.writeFileSync(seat, process.pid + '\\n'); setTimeout(() => { fs.writeFileSync(at, list); fs.rmSync(seat); }, 700);`, seat, at(commit), list], { stdio: 'ignore' });
  const gone = new Promise(done => other.once('exit', done)); for (let i = 0; i < 200 && !existsSync(seat); i++) await new Promise(r => setTimeout(r, 10));
  const waited = unnamedOn(counted, commit, keep); await gone;
  ctx.recorder.event('judge.waits-for-the-look', { looks: looks - before, same: JSON.stringify(waited) });
  if (looks !== before || waited.join() !== LOOSE) wrong.push(`a second reader searched while the first one did: ${looks - before} looks`);

  // The product uses it: once by an import, once by a plugin file that names the module.
  put('src/entry.ts', "export { text } from './kit/plan-text.js';\nexport { view } from './kit/plan-view.js';"); land('Connect by an import (#102)');
  const imported = await read('imported by the product'); if (!imported.asked || imported.told) wrong.push('the reader is told «nobody uses it» about an imported file');
  put('src/entry.ts', "export { text } from './kit/plan-text.js';"); put('plugins/plan/plugin.json', JSON.stringify({ module: LOOSE })); land('Connect by a plugin (#103)');
  const plugin = await read('named by a plugin'); if (!plugin.asked || plugin.told) wrong.push('the reader is told «nobody uses it» about a file that a plugin loads');
  return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
} }];
