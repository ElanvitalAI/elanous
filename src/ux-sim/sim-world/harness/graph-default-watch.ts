import { assessGraphDefaultWatch, type GraphDefaultWatchEvidence } from './graph-default-watch-evidence.js';
import type { SimWorldScenario } from '../types.js';

const publishedAt = Date.parse('2026-12-07T06:00:00+09:00');
const first = publishedAt + 60_000;
const through = first + 24 * 60 * 60_000;
const sha = 'a'.repeat(40);
const version = '0.4.7';

export const syntheticWatch: GraphDefaultWatchEvidence = {
  install: {
    sha, version,
    publication: { sha, version, at: publishedAt, source: 'synthetic:publication' }, installSource: 'synthetic:install',
  },
  runs: [
    { id: 'ta-1', source: 'synthetic:ta-1', stream: 'ta', startedAt: first, installSha: sha, version, engine: 'graph', mode: 'live', result: 'success' },
    { id: 'dev-1', source: 'synthetic:dev-1', stream: 'self-dev', startedAt: first + 1, installSha: sha, version, engine: 'graph', mode: 'live', result: 'success' },
  ],
  inventories: {
    ta: { from: publishedAt, through, runIds: ['ta-1'], source: 'synthetic:ta-inventory' },
    'self-dev': { from: publishedAt, through, runIds: ['dev-1'], source: 'synthetic:dev-inventory' },
  },
  failures: [],
  independent: {
    sha, installSource: 'synthetic:install', source: 'synthetic:judge',
    runSources: { 'ta-1': 'synthetic:ta-1', 'dev-1': 'synthetic:dev-1' },
  },
};

const [taRun, devRun] = syntheticWatch.runs;
const failedWatch: GraphDefaultWatchEvidence = {
  ...syntheticWatch,
  runs: [{ ...taRun, result: 'failure' }, devRun],
};
const verification = { ...taRun, id: 'ta-verify', startedAt: through, source: 'synthetic:ta-verify' };
const repair = {
  failedRunId: taRun.id,
  cause: 'Synthetic gate regression',
  resolution: { kind: 'repair', repairSource: 'synthetic:repair', verification },
} as const;

const watchCases = [
  { name: 'matching receipts', evidence: syntheticWatch, expected: { ok: true, total: 2, success: 2, failure: 0, nonGraph: 0, unresolved: 0 } },
  { name: 'unhandled failure', evidence: failedWatch, expected: { ok: false, failure: 1, unresolved: 1 } },
  {
    name: 'repaired and verified at the window boundary',
    evidence: { ...failedWatch, runs: [...failedWatch.runs, verification], failures: [repair] },
    expected: { ok: true, total: 2, success: 1, failure: 1, unresolved: 0 },
  },
  {
    name: 'approved revert',
    evidence: {
      ...failedWatch,
      failures: [{
        failedRunId: taRun.id, cause: 'Synthetic gate regression',
        resolution: { kind: 'revert', prSource: 'synthetic:revert-pr', approvalSource: 'synthetic:approval' },
      }],
    },
    expected: { ok: true, failure: 1, unresolved: 0 },
  },
  {
    name: 'shadow verification leaves the failure unresolved',
    evidence: {
      ...failedWatch, failures: [{ ...repair, resolution: { ...repair.resolution, verification: { ...verification, mode: 'shadow' } } }],
    },
    expected: { ok: false, failure: 1, unresolved: 1 },
  },
  {
    name: 'legacy engine selection',
    evidence: { ...syntheticWatch, runs: [{ ...taRun, engine: 'legacy' }, devRun] },
    expected: { ok: false, nonGraph: 1 },
  },
  {
    name: 'unapproved revert',
    evidence: {
      ...failedWatch,
      failures: [{
        failedRunId: taRun.id, cause: 'Synthetic gate regression',
        resolution: { kind: 'revert', prSource: 'synthetic:revert-pr', approvalSource: '' },
      }],
    },
    expected: { ok: false, failure: 1, unresolved: 1 },
  },
  {
    name: 'different installed SHA',
    evidence: { ...syntheticWatch, runs: [taRun, { ...devRun, installSha: 'b'.repeat(40) }] },
    expected: { ok: false },
  },
  {
    name: 'pending result',
    evidence: { ...syntheticWatch, runs: [taRun, { ...devRun, result: 'pending' }] },
    expected: { ok: false, pending: 1 },
  },
  {
    name: 'incomplete self-dev inventory',
    evidence: {
      ...syntheticWatch,
      inventories: { ...syntheticWatch.inventories, 'self-dev': { ...syntheticWatch.inventories['self-dev'], through: through - 1 } },
    },
    expected: { ok: false },
  },
  {
    name: 'independent verdict cites a different run receipt',
    evidence: { ...syntheticWatch, independent: { ...syntheticWatch.independent, runSources: { ...syntheticWatch.independent.runSources, 'ta-1': 'synthetic:other-run' } } },
    expected: { ok: false },
  },
] satisfies ReadonlyArray<{ name: string; evidence: GraphDefaultWatchEvidence; expected: Partial<ReturnType<typeof assessGraphDefaultWatch>> }>;

// Done when: the 06:00 KST installation, first TA and self-dev runs, and independent
// verdict reference matching receipts, with no non-graph selections or unhandled failures.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARNESS-GRAPH-DEFAULT-WATCH',
  title: 'Reconcile the first 24 hours of graph-default run receipts',
  engines: ['graph'],
  async run({ recorder }) {
    for (const { name, evidence, expected } of watchCases) {
      recorder.event('graph-default-watch.synthetic-evidence', { name, evidence });
      const assessment = assessGraphDefaultWatch(evidence);
      recorder.event('graph-default-watch.assessment', { name, assessment, expected });
      if (Object.entries(expected).some(([key, value]) => assessment[key as keyof typeof assessment] !== value)) {
        return { ok: false, diff: `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(assessment)}` };
      }
    }
    return { ok: true };
  },
}];
