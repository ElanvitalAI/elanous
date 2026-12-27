import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capsuleWorkspaceRows } from '../../../worker/capsule-snapshot-pool.js';
import { prepareStaticReview } from '../../../worker/subagent-static-review.js';
import { snapshotToolsScene } from '../fleet/subagent-snapshot-tools.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

export async function verifyPromise(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, 'ordinary-verify');
  const result = await snapshotToolsScene(root, 'live', false, true);
  const sha = execFileSync('git', ['-C', join(root, 'repo'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const rows = capsuleWorkspaceRows(join(root, 'state'));
  ctx.recorder.event('ordinary-verify', { states: result.states, receipts: result.receipts, rows });
  if (!result.ok || result.concurrent !== 2 || result.receipts?.length !== 2
    || !result.receipts.every(r => r.event === 'review.receipt' && r.verb === 'verify' && r.targetSha === sha
      && r.isolation === 'L1' && r.reviewed === true && r.verdict === 'pass' && Array.isArray(r.findings) && r.findings.length === 0)
    || !result.receipts.some(r => r.sharedHit === true) || !result.receipts.some(r => r.sharedHit === false))
    return simWorldFailure('ordinary verify must produce two L1 review receipts', JSON.stringify({ states: result.states, receipts: result.receipts }));
  if (rows.length !== 2 || !rows.every(r => r.snapshot_sha === sha && r.state === 'released')
    || new Set(rows.map(r => r.path)).size !== 1 || !rows.some(r => r.snapshotHit === false) || !rows.some(r => r.snapshotHit === true))
    return simWorldFailure('ordinary verify must share one pinned snapshot', JSON.stringify(rows));
  if (!result.requests?.includes('needle-42') || result.requests.includes('needle-99'))
    return simWorldFailure('review must read the committed marker only', 'snapshot read missing or dirty content leaked');
  const deniedRoot = join(ctx.universeRoot, 'ordinary-verify-write');
  const denied = await snapshotToolsScene(deniedRoot, 'live', false, true, true);
  ctx.recorder.event('ordinary-verify-write', { states: denied.states, events: denied.events });
  if (denied.states?.some(s => s === 'done') || denied.receipts?.length !== 2
    || !denied.receipts.every(r => r.reviewed === false && r.verdict === 'incomplete')
    || denied.events?.filter(r => r.event === 'snapshot.refused' && r.code === 'EACCES').length !== 2
    || readFileSync(join(deniedRoot, 'repo', 'src', 'a.ts'), 'utf8') !== 'uncommitted needle-99\n')
    return simWorldFailure('ordinary verify must refuse writes', JSON.stringify({ states: denied.states, receipts: denied.receipts, events: denied.events }));
  const failedReads: Record<string, unknown>[] = [];
  const scope = await prepareStaticReview({ verb: 'verify', targetSha: sha }, {
    async acquire(targetSha) { return { targetSha, readOnly: true as const, sharedHit: true,
      async readGit(_operation, path) { if (path === 'missing') throw new Error('read failed'); return 'source'; },
      async release() {} }; },
  }, row => failedReads.push(row));
  await scope.dispatchTool('SnapshotRead', { operation: 'tree' });
  try { await scope.dispatchTool('SnapshotRead', { operation: 'show', path: 'missing' }); } catch { /* expected */ }
  const incomplete = scope.finish(true, '{"verdict":"pass","findings":[]}');
  await scope.release();
  if (incomplete.ok || JSON.parse(incomplete.text).verdict !== 'incomplete'
    || !failedReads.some(row => row.event === 'snapshot.read_failed'))
    return simWorldFailure('a failed read after a successful read must not pass', incomplete.text);
  return { ok: true as const };
}
