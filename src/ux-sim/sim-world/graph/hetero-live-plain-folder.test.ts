import { expect, test } from 'bun:test';
import { checkPlainFolderEvidence, type PlainFolderEvidenceEvent } from './hetero-live-plain-folder.js';

test('the PR records the subsequent live plain-folder run and ends with a map note', () => {
  const simulated = { kind: 'simulation.passed' } as const;
  const live = {
    kind: 'graph.started', graph: 'graphs/examples/hetero-union-m0.yaml',
    runId: 'fixture-run-7', goal: 'Write two lines in greeting.md.', mode: 'live', git: false,
  } as const;
  const completed = { kind: 'graph.completed', runId: 'fixture-run-7', status: 'done' } as const;
  const recorded = {
    kind: 'pr.recorded', body: 'Live run ID: `fixture-run-7`\n\n지도 갱신 메모: §4 Record the plain-folder run.',
  } as const;
  const evidence: readonly PlainFolderEvidenceEvent[] = [simulated, live, completed, recorded];
  expect(checkPlainFolderEvidence(evidence)).toEqual({ ok: true, runId: 'fixture-run-7' });
  expect(checkPlainFolderEvidence([live, simulated, completed, recorded]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, { ...live, mode: 'simulated' }, completed, recorded]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, { ...live, mode: 'dry-run' }, completed, recorded]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, { ...live, git: true }, completed, recorded]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, live, { ...completed, status: 'failed' }, recorded]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, live, { ...completed, runId: 'other-run' }, recorded]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, { ...live, graph: 'graphs/work/run-research.yaml' }, completed, recorded]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, live, completed, { ...recorded, body: recorded.body.replace('fixture-run-7', 'fixture-run-70') }]).ok).toBe(false);
  expect(checkPlainFolderEvidence([simulated, live, completed, { ...recorded, body: recorded.body + '\nTrailing text' }]).ok).toBe(false);
});
