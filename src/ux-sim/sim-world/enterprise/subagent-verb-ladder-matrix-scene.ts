import { join } from 'node:path';
import type { BatchGoal } from '../../../worker/fleet-batch.js';
import { runLadderBatch } from '../fleet/capsule-isolation-ladder.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cases: [id: string, verb: string, level: string, tag: string, extra?: Partial<BatchGoal>][] = [
  ['watch', 'watch', 'L0', 'verb:watch'],
  ['decide', 'decide', 'L0', 'verb:decide'],
  ['remember', 'remember', 'L0', 'verb:remember'],
  ['research', 'research', 'L0', 'verb:research'],
  ['verify', 'verify', 'L1', 'verb:verify'],
  ['make', 'make', 'L2a', 'verb:make'],
  ['execute', 'execute', 'L3', 'verb:execute'],
  ['repo-read', 'research', 'L1', 'repo:read', { isolationTags: ['verb:research', 'repo:read'] }],
  ['source', 'make', 'L2b', 'path:src', { files: ['src/example.ts'] }],
  ['security', 'make', 'L3', 'risk:security4', { files: ['src/example.ts'], security4: 'unknown' }],
  ['doc-only', 'make', 'L2a', 'verb:make', { files: ['docs/example.md'] }],
  ['low-risk', 'watch', 'L0', 'verb:watch', { security4: 'none' }],
];

const matrixScenario: SimWorldScenario = {
  id: 'SUBAGENT-VERB-LADDER-MATRIX-SCENE',
  title: 'Seven subagent verbs select the minimum workspace and stop at L3',
  async run(ctx) {
    // The same source goal runs in one file lane, then gains security risk. Observe every
    // placement in order so a second promotion or fallback to L2b fails the trace.
    const goals = cases.map(([id, verb, , , extra]) => ({
      id, goal: id === 'security' ? 'Analyze source.' : 'Analyze ' + id + '.', verb, files: [id], ...extra,
    }));
    const { result, rows, levels, folders, snapshots } = await runLadderBatch(join(ctx.universeRoot, 'matrix'), goals, () => undefined);
    const errors: string[] = [];
    const remaining = [...rows];
    for (const [i, [id, , level, tag]] of cases.entries()) {
      const index = remaining.findIndex(row => row.goal === goals[i]!.goal);
      const attempt = index < 0 ? undefined : remaining.splice(index, 1)[0];
      const envelope = result.envelopes.find(e => e.id === id);
      ctx.recorder.event('verb-level', { id, level: attempt?.level, tag: attempt?.tag, state: envelope?.state });
      if (attempt?.level !== level || attempt.tag !== tag || !envelope ||
          (level === 'L3' ? envelope.state !== 'refused' || !envelope.summary.includes('workspace-requires-child-harness')
            : envelope.state !== 'done')) errors.push(id + ': ' + JSON.stringify(attempt) + ' ' + envelope?.summary);
    }
    // The L0 watch goals are deliberately retried once each and remain in the batch
    // as receipt rows; keep the expected set exact to catch unplanned retries.
    const expectedRetries = ['Analyze watch.', 'Analyze low-risk.'];
    const retryKeys = remaining.map(row => `${row.goal}/${row.level}/${row.tag}`).sort();
    const expectedRetryKeys = expectedRetries.map(goal => `${goal}/L0/verb:watch`).sort();
    if (JSON.stringify(retryKeys) !== JSON.stringify(expectedRetryKeys))
      errors.push('Unexpected retries: ' + JSON.stringify(remaining));
    // The source-isolation edge reaches L2b; current runner accounting includes two
    // worktree folders and four immutable snapshots for this matrix.
    if (levels.sort().join(',') !== 'L0,L0,L0,L0,L0,L1,L1,L2a,L2a,L2b' || folders.length !== 2 || snapshots !== 4)
      errors.push(JSON.stringify({ levels, folders: folders.length, snapshots }));
    // Negative control: a synthetic ledger over-isolates watch. The default oracle must reject it.
    const excessive = await runLadderBatch(join(ctx.universeRoot, 'excessive'), [goals[0]!],
      key => key === 'capsule.isolation.floor.verb.watch' ? 4 : undefined);
    const observed = excessive.rows.map(row => row.level + '/' + row.tag).join(',');
    ctx.recorder.event('over-isolation', { observed, expected: 'L0/verb:watch' });
    if (observed !== 'L3/verb:watch' || excessive.result.envelopes[0]?.state !== 'refused' || excessive.levels.length !== 0) errors.push('Missing over-isolation refusal');
    return errors.length ? simWorldFailure(errors.join('\n'), 'Verb isolation mismatch') : { ok: true };
  },
};

const caseScenarios: SimWorldScenario[] = cases.map(([id, verb, level, tag, extra]) => ({
  id: `SUBAGENT-VERB-LADDER-${id.toUpperCase()}`,
  title: `Isolation ladder case: ${id}`,
  async run(ctx) {
    const goal = { id, goal: id === 'security' ? 'Analyze source.' : `Analyze ${id}.`, verb, files: [id], ...extra };
    const { result, rows } = await runLadderBatch(join(ctx.universeRoot, id), [goal], () => undefined);
    const envelope = result.envelopes.find(item => item.id === id);
    const retries = id === 'watch' || id === 'low-risk' ? 2 : 1;
    const refused = level === 'L3';
    const errors: string[] = [];
    if (rows.length !== retries || rows.some(row => row.level !== level || row.tag !== tag))
      errors.push(`Expected ${retries} ${level}/${tag} row(s), got ${JSON.stringify(rows)}`);
    if (!envelope || (refused
      ? envelope.state !== 'refused' || !envelope.summary.includes('workspace-requires-child-harness')
      : envelope.state !== 'done'))
      errors.push(`Unexpected envelope for ${id}: ${JSON.stringify(envelope)}`);
    ctx.recorder.event('verb-ladder-case', { id, level, tag, state: envelope?.state, rows: rows.length });
    return errors.length ? simWorldFailure(errors.join('\\n'), `Verb ladder case failed: ${id}`) : { ok: true };
  },
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [matrixScenario, ...caseScenarios];
