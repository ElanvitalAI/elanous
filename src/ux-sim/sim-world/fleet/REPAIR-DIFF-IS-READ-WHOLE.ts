// REPAIR-DIFF-IS-READ-WHOLE — the landing-rule read stays small when main has a huge unrelated name list.
import assert from 'node:assert/strict';
import { ruleRewritten } from '../../../kit/fleet-conductor/light-repair.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type GitResult = { status: number | null; stdout: string; stderr?: string; error?: { code?: string } };
type GitRead = (args: string[]) => GitResult;

const LANDING_PATHS = [
  'graphs/policies/land-train.yaml',
  'graphs/policies/land-review-hold.yaml',
  'graphs/policies/judging.yaml',
  'graphs/policies/judge-standards.yaml',
  'src/land-graph/train/proof-only.ts',
  'src/land-graph/train/proof-only.test.ts',
  'src/land-graph/train/system-share.ts',
  'src/land-graph/train/system-share.test.ts',
  'src/kit/fleet-conductor/guarded-repair.ts',
  'src/kit/receipt-identity/guarded-mark.ts',
];
const names = (values: readonly string[]) => `${values.join('\0')}\0`;
const hugeUnrelatedNameList = names(Array.from({ length: 70_000 }, (_, i) => `docs/generated/${i.toString().padStart(5, '0')}-a-file-with-a-long-name.txt`));
const hugeListWithRule = names(['graphs/policies/land-train.yaml', ...Array.from({ length: 70_000 }, (_, i) => `docs/generated/${i.toString().padStart(5, '0')}-a-file-with-a-long-name.txt`)]);

function readWhole(seed: number): { shipped: boolean; bytesAvoided: number; calls: string[][] } {
  const calls: string[][] = [];
  let unscopedBytesRead = 0;
  const git: GitRead = (args) => {
    calls.push(args);
    if (args[0] !== 'diff') return { status: 0, stdout: 'merge-base\n' };
    const pathspecs = args.slice(args.indexOf('--') + 1);
    if (!pathspecs.length) {
      unscopedBytesRead += hugeListWithRule.length;
      return { status: 0, stdout: hugeListWithRule };
    }
    assert.deepEqual(pathspecs, LANDING_PATHS);
    return { status: 0, stdout: names(['README with spaces.md', '한글-이름.txt']) };
  };
  const result = ruleRewritten(git, 'main', `repair-${seed}`, `head-${seed}`);
  assert.equal(result, null, 'the repair with only unrelated names must be shippable');
  assert.ok(unscopedBytesRead === 0, 'the path-limited read must avoid the >2 MB unrelated name list');
  assert.ok(calls.some(args => args[0] === 'diff' && args.includes('--')));
  return { shipped: true, bytesAvoided: hugeUnrelatedNameList.length, calls };
}

function changedLandingRule(): string {
  let step = 0;
  const git: GitRead = (args) => {
    if (args[0] === 'merge-base') return { status: 0, stdout: 'base\n' };
    step++;
    return step === 1
      ? { status: 0, stdout: names(['graphs/policies/land-train.yaml', '이름 with spaces.txt']) }
      : step === 2
        ? { status: 0, stdout: names(['README with spaces.md']) }
        : { status: 0, stdout: names(['graphs/policies/land-train.yaml']) };
  };
  return ruleRewritten(git, 'main', 'old-head', 'new-head') ?? '';
}

function readFailure(code: string, detail: string): string {
  const git: GitRead = () => ({ status: null, stdout: '', stderr: detail, error: { code } });
  return ruleRewritten(git, 'main', 'old-head', 'new-head') ?? '';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-DIFF-IS-READ-WHOLE',
  title: 'A long merge file-name list does not hide the landing-rule read',
  async run(ctx: SimWorldScenarioContext) {
    const first = readWhole(ctx.seed);
    const second = readWhole(ctx.seed + 1);
    assert.equal(first.shipped && second.shipped, true);
    assert.ok(first.bytesAvoided > 2 * 1024 * 1024);
    assert.match(changedLandingRule(), /a rule of landing/);
    assert.match(readFailure('ENOBUFS', 'stdout maxBuffer exceeded'), /cut by size/);
    assert.match(readFailure('ETIMEDOUT', 'git timed out'), /cut by time/);
    assert.match(readFailure('E2BIG', 'fatal: bad revision'), /fatal: bad revision/);
    return { ok: true, seed: ctx.seed, reads: first.calls.length + second.calls.length };
  },
}];
