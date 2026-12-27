// REPAIR-KEEPS-WHAT-A-TEST-ASKS: a body that changed a line of a pull request's test hears it while it can still put the line back.
// Real: placing, the batch, the subagent driver, the push check in the body's checkout, the hand-over, HQ's own check and push, between four git
// repositories. Synthetic: what the model types, the list of pull requests and the ssh hop (the world of REPAIR-GOALS-GO-TO-SUBAGENTS).
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './repair-goals-go-to-subagents.js';

/** A scene file: the small repositories here have no type check, so a TypeScript file could not be handed over. `MAINS` is a test that main has already. */
const FILE = 'src/ux-sim/case.txt', MAINS = 'src/both.test.ts', ASKS = "test('mine', () => { expect(mine).toBe(1); });\n", LESS = "test('mine', () => { expect(mine).toBeTruthy(); });\n";
const write = (text: string) => `mkdir -p src/ux-sim && cat > ${FILE} <<'X'\n${text}X`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-KEEPS-WHAT-A-TEST-ASKS', title: 'A repair that changed a test line of the pull request puts it back and reaches the branch',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot; setTestStateRoot(join(root, 'test-state'));
    try {
      const own = { 42: { branch: 'fleet/part-42', file: FILE, text: ASKS } }, repaired = 'echo repaired >> src/part.py';
      // told at the start, refused in its own folder, put back, pushed by HQ
      const a = await world(join(root, 'back'), own), [x] = a.placed(), heard: string[] = [];
      const made = await a.body(x, [`${repaired}\n${write(LESS)}`, write(ASKS)], undefined, heard); await a.harvest();
      const back = [/HQ compares them/.test(x?.goals[0]?.goal ?? ''), made.state, heard.length, heard[1]?.includes('repair-test-lost') && heard[1].includes('toBe(1)'), a.show('fleet/part-42', FILE) === ASKS, a.show('fleet/part-42', 'src/part.py')];
      // it never puts the line back: nothing reaches the branch, and the end names the line
      const n = await world(join(root, 'never'), own), was = n.tip('fleet/part-42'), end = await n.body(n.placed()[0], `${repaired}\n${write(LESS)}`); await n.harvest();
      const never = [end.state === 'done', /toBe\(1\)/.test(JSON.stringify(end)), n.tip('fleet/part-42') === was];
      // a new test beside the old one is no loss
      const b = await world(join(root, 'beside'), own), more: string[] = []; await b.body(b.placed()[0], `${repaired}\n${write(ASKS + LESS)}`, undefined, more); await b.harvest();
      const beside = [more.length, b.show('fleet/part-42', FILE) === ASKS + LESS];
      // main changed its own test and the repair merged main: that is main's work, not a loss
      const g = await world(join(root, 'main'), { 42: { branch: 'fleet/part-42', file: 'src/new.py' }, 43: { branch: 'fleet/part-43', file: MAINS, text: ASKS, main: "test('new', () => { expect(now).toBe(2); });\n" } }, ['LAND-REPAIR-42']), once: string[] = [];
      await g.body(g.placed()[0], `git merge -q --no-edit origin/main && ${repaired}`, undefined, once); await g.harvest();
      const main = [once.length, g.show('fleet/part-42', MAINS).includes('toBe(2)'), g.show('fleet/part-42', 'src/part.py')];
      const got = { back, never, beside, main }, want = { back: [true, 'done', 2, true, true, 'one\nrepaired\n'], never: [false, true, true], beside: [1, true], main: [1, true, 'one\nrepaired\n'] };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ got, want, said: [made, end].map(x => JSON.stringify(x).slice(-900)) }).slice(0, 4000));
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
