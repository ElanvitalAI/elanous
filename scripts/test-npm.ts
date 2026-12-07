import { runDeterministicTests } from './test-deterministic.js';

const args = process.argv.slice(2);
const [flag, pattern] = args;
const argv = args.map((arg) => arg.replace(/^--grep(?==|$)/u, '--test-name-pattern'));

// Board scene IDs also name their test files. Avoid importing the whole suite
// (including tests with top-level fixtures) for a single named SimKit scene.
if (args.length === 2 && flag === '--grep' && pattern && /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/u.test(pattern)) {
  const scenes = new Bun.Glob(`src/ux-sim/sim-world/**/${pattern.toLowerCase()}.sim.test.ts`);
  argv.push(...scenes.scanSync());
}

process.exit(await runDeterministicTests({ argv }));
