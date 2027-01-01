import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capsuleWorkspaceRows } from '../../../worker/capsule-snapshot-pool.js';
import { snapshotToolsScene } from '../fleet/subagent-snapshot-tools.js';
import { simWorldScenarios as original } from './subagent-verb-verify-l1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SUBAGENT-VERB-VERIFY-L1',
  title: 'Ordinary L1 verify reviews a shared pinned snapshot',
  async run(ctx) {
    const originalResult = await original[0]!.run(ctx);
    if (!originalResult.ok) return originalResult;
    const root = join(ctx.universeRoot, 'ordinary-verify-extra');
    const result = await snapshotToolsScene(root, 'live', false, true);
    const sha = execFileSync('git', ['-C', join(root, 'repo'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const rows = capsuleWorkspaceRows(join(root, 'state'));
    const receipts = result.receipts;
    ctx.recorder.event('ordinary-verify', { result, receipts, rows });
    if (!result.ok || result.concurrent !== 2 || receipts?.length !== 2 || !receipts.every(r =>
      r?.event === 'review.receipt' && r.verb === 'verify' && r.targetSha === sha && r.isolation === 'L1'
      && r.reviewed === true && r.verdict === 'pass' && Array.isArray(r.findings) && r.findings.length === 0))
      return simWorldFailure('Ordinary verify must produce two pinned review receipts', JSON.stringify({ result, receipts }));
    if (rows.length !== 2 || !rows.every(r => r.snapshot_sha === sha && r.state === 'released')
      || rows.filter(r => r.snapshotHit === false).length !== 1 || rows.filter(r => r.snapshotHit === true).length !== 1
      || new Set(rows.map(r => r.path)).size !== 1
      || readFileSync(join(rows[0]!.path, 'src/a.ts'), 'utf8') !== 'export const a = "needle-42";\n')
      return simWorldFailure('Expected one shared sealed snapshot at the target SHA', JSON.stringify(rows));
    const attackRoot = join(ctx.universeRoot, 'ordinary-write');
    const attack = await snapshotToolsScene(attackRoot, 'live', false, 'write');
    const refused = attack.receipts;
    const attackRows = capsuleWorkspaceRows(join(attackRoot, 'state'));
    ctx.recorder.event('ordinary-write', { attack, refused });
    if (!attack.states || attack.states.some(state => state === 'done') || refused?.length !== 2 || !refused.every(r =>
      r?.event === 'review.receipt' && r.reviewed === false && r.verdict === 'incomplete')
      || attackRows.length !== 2 || !attackRows.every(r => r.state === 'released')
      || readFileSync(join(attackRows[0]!.path, 'src/a.ts'), 'utf8') !== 'export const a = "needle-42";\n')
      return simWorldFailure('Ordinary verify must refuse writes and fail the receipt', JSON.stringify({ attack, refused }));
    return { ok: true };
  },
}];
