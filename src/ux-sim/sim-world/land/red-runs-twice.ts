// RED-RUNS-TWICE. S: the landing check of a PR is red. C: on 12-25 four of seven reds passed twice when the same tree ran again; each PR had gone back for a repair.
// Q: is it the PR or the test? A: the files of a new red run once more on the merged tree: red again = the PR's, passed = the test is unsteady, and it is named.
// Observation: `unsteady` on the receipt, the known-test reports. Decision: the check program. Recovery: known-tests makes one goal of a test that keeps coming back.
// Real: the check program, bun, the receipt reader. Given: a small repository; a counter file makes a test fail only the first time.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cheapResult, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './receipt-carry-reads.js';

const T = 'src/new.test.ts', RULE = 'scripts/ratchets/form.test.ts';
/** Fails on the first `times` runs of the file, wherever it runs. */
const failsFirst = (count: string, times: number, name = 'answers') => `import {test,expect} from 'bun:test'; import {existsSync,readFileSync,writeFileSync} from 'node:fs';
const n = existsSync('${count}') ? Number(readFileSync('${count}','utf8')) : 0; writeFileSync('${count}', String(n + 1));
test('${name}', () => { expect(n).toBeGreaterThanOrEqual(${times}); }); test('steady', () => {});`;

function run(root: string, files: (count: string) => Record<string, string>, o: { onMain?: (count: string) => Record<string, string>; tests?: string[]; redTest?: string } = {}) {
  const w = world(root), count = join(root, 'count'), main = o.onMain ? w.commit(o.onMain(count), w.base) : w.base, head = w.commit(files(count), main);
  w.git('checkout', '-qf', '--detach', head); w.git('update-ref', 'refs/remotes/origin/main', main);
  const { CLAUDECODE: _c, AGENT: _a, REPL_ID: _r, ...env } = process.env;
  const policy = { tests: o.tests ?? [], timeoutSec: 60, perTestTimeoutSec: 60 }; // source: one small test file
  const r = Bun.spawnSync(['bun', '-e', cheapScript({ head, main }, policy, false, o.redTest ?? null)], { cwd: w.repo, env });
  const got = cheapResult({ params: { head, main }, host: 'sim' } as unknown as Job, r.exitCode, r.stdout.toString(), r.stderr.toString());
  assert.ok('receipt' in got && got.receipt, r.stderr.toString().slice(-600));
  const { verdict, failures, unsteady } = got.receipt as { verdict: string; failures: string[]; unsteady?: string[] };
  return [verdict, failures, unsteady ?? []];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-RUNS-TWICE', title: 'A red that passes on the same tree a moment later is the test\'s own; a red that stays stops the PR',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'twice'), at = (name: string) => { const d = join(root, name); mkdirSync(d, { recursive: true }); return d; };
    const got = {
      once: run(at('once'), c => ({ [T]: failsFirst(c, 1) })),
      stays: run(at('stays'), c => ({ [T]: failsFirst(c, 99) })),
      oneOfTwo: run(at('two'), c => ({ [T]: failsFirst(c, 1), 'src/bad.test.ts': failsFirst(c + '2', 99, 'broken') })),
      noLoad: run(at('load'), () => ({ [T]: "import './not-there.js';" })),
      rule: run(at('rule'), c => ({ [RULE]: failsFirst(c, 1) }), { tests: ['scripts/ratchets/*.test.ts'] }),
      repair: run(at('repair'), c => ({ [T]: failsFirst(c, 1) + '\n' }), { onMain: c => ({ [T]: failsFirst(c, 1) }), redTest: `${T} > answers` }),
    };
    ctx.recorder.event('land.red-runs-twice', { got });
    assert.deepEqual(got, {
      once: ['GREEN', [], [`${T} > answers`]], stays: ['RED', [`${T} > answers`], []],
      oneOfTwo: ['RED', ['src/bad.test.ts > broken'], [`${T} > answers`]], noLoad: ['RED', [`${T} > did not load`], []],
      rule: ['RED', [`${RULE} > answers`], []], repair: ['RED', [`${T} > answers`], []],
    });
    return { ok: true };
  },
}];
