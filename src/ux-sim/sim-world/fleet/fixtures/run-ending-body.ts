// Fake the outside work steps; the real SI graph and the real run-report writer run in this child process.
import { driveSiPipeline } from '../../../../self-implement/stages/si-engine.js';

const root = process.env.ELANOUS_STATE_DIR!;
const result = await driveSiPipeline({
  runId: 'fixture-run', graphStateRoot: root, hasMainSync: () => false,
  reworkStep: async () => 'implement', implementStep: async () => {
    if (process.env.TEST_REPORT_SLOW === '1') await Bun.sleep(2000);
    if (process.env.TEST_REPORT_FAIL === '1') throw new Error('fixture implementation failed');
    return 'gate';
  },
  gateStep: async () => 'review', reviewStep: async () => 'land',
  enterLandPhase: () => ({ mainSyncStep: async () => 'open-pr', regateStep: async () => 'open-pr',
    openPrStep: async () => 'pr-opened', mergeStep: async () => 'merged',
    getLandResult: () => ({ stage: 'pr-opened', outcome: 'completed', node: 'open-pr', ok: true }) }),
  getIterationResult: () => undefined,
});
if (!result.ok) process.exitCode = 1;
