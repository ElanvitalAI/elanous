// SUBAGENT-VERB-VERIFY-L1 — reuse the fleet fixture's real batch, git repo and captured model requests.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { isolationCatalog, type CapsuleWorkspace } from '../../../worker/capsule-isolation.js';
import { capsuleWorkspaceRows } from '../../../worker/capsule-snapshot-pool.js';
import { snapshotToolsScene } from '../fleet/subagent-snapshot-tools.js';
import { verifyPromise } from './promise-kept-subagent-verify-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-VERB-VERIFY-L1',
  title: 'L1 static verify shares a read-only review snapshot',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review');
    const review = await snapshotToolsScene(root, 'live');
    ctx.recorder.event('review', review);
    if (!review.ok || review.concurrent !== 2 || !isDeepStrictEqual(review.summaries, [
      'Review: src/a.ts exports needle-42.', 'Review: src/a.ts exports needle-42.',
    ]))
      return simWorldFailure('Concurrent reviews failed', JSON.stringify(review));

    const state = join(root, 'state');
    const workspaces: CapsuleWorkspace[] = readFileSync(join(state, 'capsule-workspace.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const sha = execFileSync('git', ['-C', join(root, 'repo'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const rows = capsuleWorkspaceRows(state);
    for (const { snapshot_sha, snapshotHit, verb, state } of rows)
      ctx.recorder.event('snapshot', { snapshot_sha, snapshotHit, verb, state });
    if (workspaces.length !== 2 || !workspaces.every(w => w.level === 'L1' && w.tag === 'verb:verify')
      || rows.length !== 2 || !rows.every(r => r.verb === 'acquire' && r.snapshot_sha === sha && r.state === 'released')
      || !rows.some(r => r.snapshotHit === false) || !rows.some(r => r.snapshotHit === true))
      return simWorldFailure('Expected one cold build and one L1 hit', JSON.stringify({ workspaces, rows }));

    const tree = rows[0]!.path;
    const catalog = isolationCatalog({ definition: { name: 'review', tools: [], systemPrompt: '' }, tools: [] }, workspaces[0]!, tree);
    const refusal = await catalog.dispatchTool?.('Write', { file_path: 'src/a.ts', content: 'changed' });
    ctx.recorder.event('write-attempt', { refusal });
    if (!isDeepStrictEqual(refusal, { code: 'workspace-tool-refused', level: 'L1', tool: 'Write' })
      || readFileSync(join(tree, 'src/a.ts'), 'utf8') !== 'export const a = "needle-42";\n')
      return simWorldFailure('Expected L1 write refusal', JSON.stringify({ refusal }));
    const ordinary = await snapshotToolsScene(join(ctx.universeRoot, 'ordinary-original'), 'live', false, true);
    const receipts = ordinary.receipts;
    ctx.recorder.event('ordinary-review', { ordinary, receipts });
    if (!ordinary.ok || receipts?.length !== 2 || !receipts.every(receipt => receipt?.event === 'review.receipt'
      && receipt.verb === 'verify' && receipt.isolation === 'L1' && receipt.reviewed === true && receipt.verdict === 'pass'))
      return simWorldFailure('Ordinary L1 verify must produce review receipts', JSON.stringify({ ordinary, receipts }));
    return verifyPromise(ctx);
  },
}];
