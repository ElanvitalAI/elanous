import { expect, test } from 'bun:test';
import ts from 'typescript';
import { proveReviewCarry } from '../../../cli/review-carry.js';
import { landOverlap, mainOverlap } from '../../../kit/land-overlap/index.js';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { loadRepairPolicy, repairPr } from '../../../kit/smart-merge/repair-lane.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { classifyTrainPregateCarry } from '../../../../scripts/release-loop/gate-train-receipts.js';

const api = 'src/api.ts', caller = 'src/caller.ts';
const mutable = 'export type Row = { value: number }';
const frozen = 'export type Row = { readonly value: number }';
const writer = "import type { Row } from './api.js'; export function set(x: Row) { x.value = 1 }";
const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());

function errors(a: string, b: string) {
  const options = { types: [], noLib: true };
  const host = ts.createCompilerHost(options);
  host.getCurrentDirectory = () => '/';
  host.directoryExists = () => true;
  host.fileExists = p => p === '/' + api;
  host.getSourceFile = p => ts.createSourceFile(p, p.endsWith(api) ? a : b, ts.ScriptTarget.Latest);
  return ts.createProgram(['/' + api, '/' + caller], options, host).getSemanticDiagnostics().map(d => d.code);
}

async function tick(docs: boolean) {
  const w = new GitWorld({ [api]: mutable, [caller]: 'export {}' });
  try {
    const file = docs ? 'docs/guide.md' : caller;
    const head = w.onBranch('topic', { [file]: docs ? 'guide' : writer }, 'topic', 'main');
    const other = w.onBranch('peer', { [api]: frozen }, 'peer', 'main');
    w.l(['fetch', 'origin']);
    const car = (pr: number, head: string, path: string): Car =>
      ({ pr, head, repo: w.land, files: [path], receipt: 'green', changedLines: 1, priorRefusals: 0 });
    const trace: string[] = [];
    const checks: string[] = [];
    let tip = w.l(['rev-parse', 'origin/main']);
    const ports: TrainPorts = {
      now: Date.now, ledger() {}, main: async () => tip,
      freshness: {
        async inspect(c) { trace.push('refresh ' + c.pr); return { base: tip, behind: 0, ageH: 0, conflict: false }; },
        async pretsc() { throw Error('unexpected stale car'); }, divert() {},
      },
      async verifyReceipt(c) { trace.push('receipt ' + c.pr); return { reviewRequired: false }; },
      async build(base, cars) { return { merged: [...cars], conflicts: [], commit: base + cars.map(c => c.pr).join('') }; },
      fast: {
        cut: () => false,
        async check(commit, main, cars) {
          checks.push(commit);
          trace.push('check ' + cars.map(c => c.pr).join(','));
          const codes = errors(main === other || cars.some(c => c.pr === 1) ? frozen : mutable,
            !docs && cars.some(c => c.pr === 2) ? writer : 'export {}');
          if (codes.length) { trace.push('TS' + codes.join(',')); return { verdict: 'red', detail: 'src/caller.ts TS2540' }; }
          return { verdict: 'green', detail: 'ok' };
        },
        async post(c) { trace.push('post ' + c.pr); return 'queued'; },
      },
      async check() { throw Error('unexpected heavy check'); },
      async land(c, r) { trace.push('land ' + c.pr + ' ' + r.checks); tip = c.head; return { landed: true, detail: 'ok' }; },
    };
    const peer = car(1, other, api), own = car(2, head, file);
    if (!docs) {
      await runLandTrain([peer, own], ports, policy, { root: w.root });
      expect(trace).toContain('check 1');
      expect(trace).not.toContain('check 1,2');
      expect(trace).toContain('TS2540');
      expect(trace.some(x => x.startsWith('land 2'))).toBeFalse();
    }
    w.onMain({ [api]: frozen });
    w.l(['fetch', 'origin']);
    const impact = mainOverlap(w.landRun, head, 'origin/main');
    expect(impact?.paths).toEqual([]);
    expect(impact?.types).toEqual(docs ? [] : [caller]);
    expect(impact?.verdict).toBe(docs ? 'disjoint' : 'overlapping');
    const repaired = repairPr({ repo: w.land, pr: 2, head, branch: 'topic', lockDir: w.lockDir },
      { ...loadRepairPolicy()!, generators: [], fix: [] }, { exec: () => ({ ok: true, out: '' }), focused: () => ({ ok: true, why: '' }) });
    expect(repaired.receipt?.kept).toBe(docs);
    const next = repaired.newHead!;
    expect(carryReceipt({ repo: w.land, stateRoot: w.root, pr: 2, kind: 'win', oldHead: head, newHead: next }).verdict)
      .toBe(docs ? 'carry' : 'rerun');
    expect(proveReviewCarry(w.land, head, next).ok).toBe(docs);
    expect(classifyTrainPregateCarry({ repo: w.land, main: 'origin/main', receiptHead: head, head: next, focused: [] }).kind)
      .toBe(docs ? 'same' : 'regate');
    if (docs) {
      tip = w.l(['rev-parse', 'origin/main']);
      const checkedTip = tip;
      await runLandTrain([{ ...own, head: next }], ports, policy, { root: w.root });
      expect(checks).toEqual([checkedTip + '2']);
      expect(trace.slice(0, 3)).toEqual(['refresh 2', 'receipt 2', 'check 2']);
      expect(trace.slice(-2)).toEqual(['land 2 focused+changed-tsc+fast-ratchets+build-smoke', 'post 2']);
    }
  } finally { w.dispose(); }
}

test('readonly provider and new writer serialize, then changed-tsc catches the combination', () => tick(false), 30000);
test('docs keep reviewed evidence through refresh and run four fresh checks before land', () => tick(true), 30000);
test('different inputs to one ratchet stay solo', () => {
  expect(landOverlap({ files: ['graphs/policies/a.yaml'] }, { files: ['graphs/loop-agents/b/c.yaml'] }))
    .toMatchObject({ paths: [], ratchets: ['agent-lint-refused'], verdict: 'touching' });
});
