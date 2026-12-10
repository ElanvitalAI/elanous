// LAND-FACTS-MAIN-COMMIT (12-10 10:2x KST live: land-facts 449 queued · launched → failed «infra invalid-commit» on every host
// — spot-aws-12100907-* · spot-odpo · minim5 — since #44382: runLandFactsJob handed the literal ref 'HEAD' to runOnRemote,
// which accepts an exact 40-hex sha only). The worker now runs on the submit's main sha (params.main).
import { expect, test } from 'bun:test';
import { runLandFactsJob } from './live.js';
import { runOnRemote } from '../../self-implement/gate-remote.js';
import type { Job } from './index.js';

const MAIN = 'a'.repeat(40);
const job = (main: string): Job => ({
  schema: 1, key: 'land-facts-x', kind: 'land-facts', by: 'land-graph-facts', status: 'running', attempt: 1, host: 'msb1',
  params: { pr: '1', head: 'b'.repeat(40), fp: 'fp', main, p0: '0', exclude_hq: '1', exclude_fleet: '0', exclude_roles: 'hq' },
  submittedAt: '', queuedAt: '', updatedAt: '',
} as unknown as Job);

test('the land-facts run is asked on the submit\'s main sha (never the literal HEAD)', () => {
  const asked: Array<string | undefined> = [];
  runLandFactsJob(job(MAIN), '/tmp', (commit) => { asked.push(commit); return { kind: 'infra', reason: 'probe' } as never; });
  expect(asked).toEqual([MAIN]);
});

test('no recorded main sha → the remote run resolves its own checkout (undefined) · the old literal HEAD is what gate-remote refuses', () => {
  const asked: Array<string | undefined> = [];
  runLandFactsJob(job('none'), '/tmp', (commit) => { asked.push(commit); return { kind: 'infra', reason: 'probe' } as never; });
  expect(asked).toEqual([undefined]);
  // the regression pin: runOnRemote refuses a ref name before touching the host
  expect(runOnRemote({ repo: '/tmp', host: 'msb1', mirror: 'm', commit: 'HEAD', argv: ['true'] } as never)).toEqual({ kind: 'infra', reason: 'invalid-commit' });
});
