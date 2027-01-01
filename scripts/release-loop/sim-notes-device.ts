import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { GraphRunOptions } from '../../src/graph-runner/runner.js';

type RunBash = NonNullable<NonNullable<GraphRunOptions['deps']>['runBash']>;

// Outside commands are faked; the cutover decision is evaluated by the production node.
export function releaseNotesFake(first: 'ok' | 'fail'): RunBash {
  return async (command, opts) => {
    const node = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string; graphId: string };
    if (node.graphId === 'pod-reuse-prep' && node.nodeId === 'pending') return { exitCode: 0, stdout: JSON.stringify({ outcome: 'legacy', verdict: 'legacy', reason: 'prep-body-pending', receiptPath: '' }), stderr: '' };
    if (command.includes('gate-cutover-switch-node.ts')) {
      const result = spawnSync('/bin/bash', ['-c', command], { cwd: process.cwd(), env: { ...process.env, ...opts.env }, encoding: 'utf8' });
      return { exitCode: result.status ?? 2, stdout: result.stdout, stderr: result.stderr };
    }
    const outcome = node.nodeId === 'notes-check' ? first : node.nodeId === 'desktop-win-sign' ? 'partial' : 'ok';
    return { exitCode: outcome === 'fail' ? 1 : 0, stdout: JSON.stringify({ outcome, verdict: outcome === 'ok' ? 'pass' : outcome, cutoff: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } }), stderr: '' };
  };
}
