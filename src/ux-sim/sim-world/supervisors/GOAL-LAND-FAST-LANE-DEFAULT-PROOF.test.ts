import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';

const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
const car = (pr: number, file: string): Car => ({ pr, head: String(pr).padStart(40, '0'),
  files: [file], receipt: 'green', changedLines: 1, priorRefusals: 0 });

// Independent changes narrow a type and change its consumer. Only their union fails.
function diagnostics(tree: string) {
  const options = { noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  const files = new Map([['api.ts', 'type Key = ' + (tree.includes('A') ? 'number' : 'number | string')],
    ['caller.ts', 'const key: Key = ' + (tree.includes('B') ? '"old"' : '0')]]);
  host.getSourceFile = name => files.has(name) ? ts.createSourceFile(name, files.get(name)!, ts.ScriptTarget.Latest) : undefined;
  return ts.createProgram([...files.keys()], options, host).getSemanticDiagnostics().map(d => d.code);
}

async function scene(queue: Car[], move = false, cut = false) {
  const root = mkdtempSync(join(tmpdir(), 'train-fast-'));
  let tip = 'base';
  const trace: string[] = [];
  const ports: TrainPorts = {
    now: Date.now, ledger() {}, main: async () => tip,
    build: async (base, cars) => ({ merged: [...cars], conflicts: [],
      commit: base + cars.map(c => c.pr === 1 ? 'A' : 'B').join('') }),
    fast: {
      cut: () => cut,
      async check(tree) {
        trace.push('fast ' + tree);
        if (move) tip = 'baseA';
        return diagnostics(tree).length ? { verdict: 'red', detail: 'TS2322', signature: 'TS2322' }
          : { verdict: 'green', detail: 'ok' };
      },
      async post(c) { trace.push('post ' + c.pr); throw Error('offline'); },
    },
    async review(c) { trace.push('review ' + c.pr); return { verdict: 'PASS', findings: [], securityFindings: [] }; },
    async check(tree) { trace.push('combined ' + tree); return { verdict: 'green', detail: 'ok' }; },
    async land(c, r) {
      trace.push('land ' + c.pr + ' ' + r.main + ' ' + r.checks);
      tip += c.pr === 1 ? 'A' : 'C';
      return { landed: true, detail: 'ok' };
    },
  };
  try { await runLandTrain(queue, ports, policy, { root }); return trace; }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('current main invalidates a green check even when files are disjoint', async () => {
  expect(diagnostics('baseA')).toEqual([]);
  expect(diagnostics('baseB')).toEqual([]);
  expect(diagnostics('baseAB')).toEqual([2322]);
  expect(await scene([car(2, 'caller.ts')], true)).toEqual(['fast baseB', 'fast baseAB']);
});
test('disjoint cars batch, then serialize on the new main despite review outage', async () => {
  expect(await scene([car(2, 'caller.ts'), car(3, 'other.ts')])).toEqual([
    'fast baseBB', 'land 2 base focused+changed-tsc+fast-ratchets+build-smoke', 'post 2',
    'fast baseCB', 'land 3 baseC focused+changed-tsc+fast-ratchets+build-smoke', 'post 3',
  ]);
});
test('security-4 and destructive migrations require pre-review and combined checks, during a cut too', async () => {
  for (const cut of [false, true]) for (const file of ['src/auth/login.ts', 'db/migrations/001_drop_users.sql']) {
    const trace = await scene([car(1, file)], false, cut);
    expect(trace).toEqual(['review 1', 'combined baseA', 'land 1 base ratchet+tsc+isolation']);
  }
});
test('an ordinary car keeps the fast lane during a cut', async () => {
  expect(await scene([car(1, 'src/ordinary.ts')], false, true)).toEqual([
    'fast baseA', 'land 1 base focused+changed-tsc+fast-ratchets+build-smoke', 'post 1',
  ]);
});
