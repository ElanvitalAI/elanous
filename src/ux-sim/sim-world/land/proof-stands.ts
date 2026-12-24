// PROOF-STANDS: the table a proof must pass before it is carried to another commit (GREEN-COMMAND-1224 §6, R1-R12). The repositories are synthetic; the
// door is real. Each row changes one thing after the proof was measured. A row the rule of its kind has to decide says «again» as long as there is no rule.
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { proofStands, type ProofAnswer, type ProofAsk, type ProofRules } from '../../../kit/receipt-carry/proof.js';
import type { SimWorldScenario } from '../types.js';

const GATE = 'src/gate.ts', CALLED = 'src/limit.ts', FAR = 'src/far.ts', POLICY = 'graphs/policies/gate.yaml', NOTE = 'docs/note.md';
const SCENE = 'src/ux-sim/sim-world/land/gate.ts', HELPER = 'src/ux-sim/sim-world/land/steps.ts', PACK = 'src/ux-sim/worlds/packs/land/gate.yaml';
const gate = (over: { guard?: string; helper?: string; far?: string; early?: string } = {}): string => [
  "import { limit } from './limit.js';", `function size(n: number) { ${over.helper ?? 'return n + 1;'} }`,
  'export function open(n: number) {', ...(over.early ? [over.early] : []), over.guard ?? '  if (size(n) > limit()) return false;', '  return true;', '}',
  '', '// far away', '', '', '', `export function other() { ${over.far ?? 'return 1;'} }`, ''].join('\n');
const FILES: Record<string, string> = {
  [GATE]: gate(), [CALLED]: 'export const limit = () => 5;\n', [FAR]: 'export const far = 1;\n', [POLICY]: 'limit: 5\n', [NOTE]: 'one\n',
  [SCENE]: "import { step } from './steps.js';\nexport const simWorldScenarios = [{ id: 'GATE', run: step }];\n", [HELPER]: 'export const step = () => true;\n',
  [PACK]: `schema: 1\nworld: land\nscenarios:\n  - id: GATE\n    module: ${SCENE}\n  - id: NEIGHBOUR\n    module: ${SCENE}\n`,
};
const PATCH = `diff --git a/${GATE} b/${GATE}\n--- a/${GATE}\n+++ b/${GATE}\n@@ -4 +3,0 @@\n-  if (size(n) > limit()) return false;\n`;

export function world(root: string, name: string) {
  const repo = join(root, name); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]): string => { const r = Bun.spawnSync(['git', ...args], { cwd: repo }); assert.equal(r.exitCode, 0, `${args.join(' ')} ${r.stderr}`); return r.stdout.toString().trim(); };
  const commit = (files: Record<string, string>): string => {
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
    git('add', '-A'); git('commit', '-qm', 'step', '--allow-empty'); return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
  const measuredAt = commit(FILES);
  const ask = (now: string, more: Partial<ProofAsk> = {}, rules?: ProofRules): ProofAnswer => proofStands({
    git: gitAt(repo), measuredAt, now, scene: 'land/GATE', kind: 'undo', parts: [{ id: 'P1', patch: PATCH }, { id: 'P2', patch: PATCH }], ...more }, rules);
  return { repo, git, commit, measuredAt, ask, move: (from: string, to: string) => renameSync(join(repo, from), join(repo, to)), drop: (path: string) => rmSync(join(repo, path)) };
}
type World = ReturnType<typeof world>;

/** What a row does to main after the measurement, and the answer it needs. */
export const ROWS: Record<string, { change(w: World): string; more?: Partial<ProofAsk>; rules?: ProofRules; want: ProofAnswer['verdict'] }> = {
  'R0 the same commit': { change: w => w.measuredAt, want: 'stands' },
  'R0 only a document changed': { change: w => w.commit({ [NOTE]: 'two\n' }), want: 'stands' },
  'R1 a far place of the same file': { change: w => w.commit({ [GATE]: gate({ far: 'return 2;' }) }), want: 'all-again' }, // the rule may say «stands»
  'R2 the function around the line': { change: w => w.commit({ [GATE]: gate({ guard: '  if (size(n) >= limit()) return false;' }) }), want: 'all-again' },
  'R3 a function it calls in the file': { change: w => w.commit({ [GATE]: gate({ helper: 'return n;' }) }), want: 'all-again' },
  'R4 a function it calls in another file': { change: w => w.commit({ [CALLED]: 'export const limit = () => 500;\n' }), want: 'all-again' },
  'R5 the line is there twice': { change: w => w.commit({ [GATE]: `${gate()}${gate().split('\n').slice(2).join('\n').replace('open(', 'open2(').replace('other(', 'other2(')}` }), want: 'all-again' },
  'R6 an earlier return hides the line': { change: w => w.commit({ [GATE]: gate({ early: '  if (n < 9) return true;' }) }), want: 'all-again' },
  'R7 a policy value': { change: w => w.commit({ [POLICY]: 'limit: 500\n' }), want: 'all-again' },
  'R8 a helper of the scene': { change: w => w.commit({ [HELPER]: 'export const step = () => 1 === 1;\n' }), rules: { undo: () => ({ ok: true, why: 'a rule that likes everything' }) }, want: 'all-again' },
  'R8 the settings of the scene': { change: w => w.commit({ [PACK]: FILES[PACK]!.replace('GATE\n', 'GATE\n    seeds: 3\n') }), rules: { undo: () => ({ ok: true, why: 'yes' }) }, want: 'all-again' },
  'R8 a neighbour in the pack': { change: w => w.commit({ [PACK]: FILES[PACK]!.replace('NEIGHBOUR', 'OTHER') }), rules: { undo: () => ({ ok: true, why: 'yes' }) }, want: 'stands' },
  'R9 the scene moved to another file': { change: w => { w.move(SCENE, SCENE.replace('gate.ts', 'gate2.ts')); return w.commit({ [PACK]: FILES[PACK]!.replaceAll('land/gate.ts', 'land/gate2.ts') }); }, rules: { undo: () => ({ ok: true, why: 'yes' }) }, want: 'all-again' },
  'R9 the product file has another name': { change: w => { w.move(GATE, 'src/gate-two.ts'); return w.commit({}); }, want: 'all-again' },
  'R10 the repair went and came back': { change: w => { w.commit({ [GATE]: gate({ guard: '' }) }); return w.commit({ [GATE]: gate() }); }, want: 'all-again' },
  'R10 the scene went and came back': { change: w => { w.commit({ [HELPER]: 'export const step = () => false;\n' }); return w.commit({ [HELPER]: FILES[HELPER]! }); }, rules: { undo: () => ({ ok: true, why: 'yes' }) }, want: 'all-again' },
  'R12 git gives no answer': { change: w => w.commit({ [FAR]: 'export const far = 2;\n' }), more: { git: () => ({ status: null, stdout: '', stderr: 'timeout', timedOut: true }) }, rules: { undo: () => ({ ok: true, why: 'yes' }) }, want: 'unread' },
  'R12 the measured commit is not here': { change: w => w.measuredAt, more: { measuredAt: 'f'.repeat(40) }, rules: { undo: () => ({ ok: true, why: 'yes' }) }, want: 'unread' },
  'R12 the rule itself fails': { change: w => w.commit({ [FAR]: 'export const far = 2;\n' }), rules: { undo: () => { throw Error('cannot parse'); } }, want: 'unread' },
  'no part is named': { change: w => w.commit({ [FAR]: 'export const far = 2;\n' }), more: { parts: [] }, want: 'unread' },
  'one part of two fell': { change: w => w.commit({ [FAR]: 'export const far = 2;\n' }), rules: { undo: (_a, p) => ({ ok: p.id === 'P1', why: 'its function changed' }) }, want: 'part-again' },
  'money is measured every time': { change: w => w.measuredAt, more: { neverCarry: 'money' }, want: 'all-again' },
  'a scene run without its rule': { change: w => w.commit({ [CALLED]: 'export const limit = () => 6;\n' }), more: { kind: 'scene-run', parts: undefined, productFiles: [GATE] }, want: 'all-again' },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROOF-STANDS', title: 'A proof is carried to another commit only when nothing it was measured on moved, and what git cannot say stands for nothing',
  async run(ctx) {
    const wrong: string[] = []; let n = 0;
    for (const [name, row] of Object.entries(ROWS)) {
      const w = world(ctx.universeRoot, `r${n++}`), now = row.change(w), got = w.ask(now, row.more, row.rules);
      ctx.recorder.event('proof.stands', { name, verdict: got.verdict, why: got.why });
      if (got.verdict !== row.want || got.askedAt !== now || !got.why) wrong.push(`${name}: expected ${row.want}, got ${got.verdict} (${got.why})`);
    }
    // R11: two small steps, each like the one before, and a third. The rule is asked about the first text, never the last one it let through.
    const w = world(ctx.universeRoot, 'r11'), seen: (string | null)[] = [];
    const rules: ProofRules = { undo: (_a, _p, view) => { seen.push(view.text('measured', GATE)); return { ok: true, why: 'close enough' }; } };
    for (const v of ['return 2;', 'return 3;', 'return 4;']) w.ask(w.commit({ [GATE]: gate({ far: v }) }), { parts: [{ id: 'P1', patch: PATCH }] }, rules);
    if (seen.length !== 3 || seen.some(t => t !== FILES[GATE])) wrong.push('R11: the rule was shown a text the proof was not measured on');
    return wrong.length ? { ok: false, reason: 'A proof was carried that should not be, or the other way round', diff: wrong.join('\n') } : { ok: true };
  },
}];
