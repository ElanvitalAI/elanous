import assert from 'node:assert/strict';
import { join } from 'node:path';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import { boardEvidence } from '../../../release-loop/board-evidence.js';
import { boardVersion } from '../../../release-loop/board-version.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'FLEET-CANARY-SPOT-DOOR';

/** Read only the operating board evidence. A missing board or independently recorded run is a blocker,
 * never a synthetic substitute for live evidence. */
async function checkStoredLiveEvidence(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<void> {
  try {
    const version = boardVersion();
    const evidenceReader = await boardEvidence(version);
    const evidence = evidenceReader(CELL);
    const liveRunId = process.env.ELANOUS_LIVE_RUN_ID?.trim();
    if (!evidence || !liveRunId) {
      ctx.recorder.event('cell-evidence-blocker', {
        cell: CELL, boardVersion: version,
        reason: !evidence ? 'stored cell evidence unavailable' : 'independently recorded live run ID unavailable',
      });
      return;
    }
    const occurrences = evidence.split(/\r?\n/u).filter((line: string) => line.includes(liveRunId));
    assert.equal(occurrences.length, 1, 'cell evidence must record exactly one independently recorded live run ID');
    assert(!/\bshadow(?:=|\s|$)/iu.test(occurrences[0]!), 'cell evidence must not record a shadow run');
    ctx.recorder.event('cell-evidence-live-run', { cell: CELL, boardVersion: version, liveRunId });
  } catch (error) {
    ctx.recorder.event('cell-evidence-blocker', { cell: CELL, reason: `stored evidence unavailable: ${String(error)}` });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CANARY-SPOT-DOOR',
  title: 'The after-rail canary runs on spot hosts',
  async run(ctx) {
    const rows = await canaryScene(join(ctx.universeRoot, 'spot'), 'spot');
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map(row => row.host)).size, 3);
    assert(rows.every(row => row.spot && row.stage === 'S10' && row.reason === 'ok'));
    assert(rows.every(row => typeof row.sha === 'string' && /^[a-f0-9]{40}$/.test(row.sha) && Number.isSafeInteger(row.pr) && row.pr! > 0));
    assert.deepEqual(rows.map(row => row.goal.split('-')[0]).sort(), ['implement', 'repair', 'repair']);
    // U1: the direct spot placement is rejected before launch, but the same shipped HQ-harvest door
    // still runs all three canaries. `spot` is the matched-head case: no head-mismatch rejection is allowed.
    assert(rows.every(row => row.reason !== 'pr/head-mismatch'));
    assert.equal(rows.filter(row => row.stage === 'S10' && row.reason === 'ok').length, 3);
    ctx.recorder.event('spot-canary', { rows, directPlacement: 'rejected', harvestAtHq: true });
    await checkStoredLiveEvidence(ctx);

    // E1: an unmatching spot head is rejected immediately at the launch door, and its refusal is
    // classified as S3 rather than being mistaken for the later S9 PR/head-mismatch check.
    const rejected = await canaryScene(join(ctx.universeRoot, 'head-mismatch'), 'wrong');
    const rejectedImplement = rejected.find(row => row.goal.startsWith('implement'));
    assert(rejectedImplement);
    assert.deepEqual([rejectedImplement.stage, rejectedImplement.reason, rejectedImplement.owner, rejectedImplement.sha, rejectedImplement.pr],
      ['S3', 'launch/spot-refused', 'TC', null, null]);
    assert.match(rejectedImplement.detail, /head-mismatch/);
    ctx.recorder.event('spot-head-mismatch-rejected', { row: rejectedImplement });

    // fleet-canary.ts checks the harvested implement commit's parent against installSha before publication.
    const drift = await canaryScene(join(ctx.universeRoot, 'drift'), 'drift');
    const implement = drift.find(row => row.goal.startsWith('implement'));
    assert.equal(drift.filter(row => row.goal.startsWith('repair') && row.stage === 'S10' && row.reason === 'ok').length, 2);
    assert(implement);
    assert.deepEqual([implement.stage, implement.reason, implement.owner, implement.sha, implement.pr],
      ['S9', 'pr/head-mismatch', 'OP', null, null]);
    ctx.recorder.event('implement-drift', { row: implement });
    return { ok: true };
  },
}];
