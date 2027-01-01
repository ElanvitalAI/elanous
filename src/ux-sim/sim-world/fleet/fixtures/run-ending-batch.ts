// The simulated OS fleet launches a real graph child, independently of this real batch process.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../../../../worker/fleet-batch.js';
import { RUN_REPORT_ID_ENV, RUN_REPORT_ROOT_ENV } from '../../../../worker/run-report-outbox.js';

const root = process.env.ELANOUS_STATE_DIR!;
let childDone: Promise<number> | null = null;
let collects = 0;
const fleet: RunFleetBatchInput['fleet'] = {
  async spawn(request) {
    const id = request.params?.endingReportId;
    if (typeof id !== 'string') throw new Error('missing ending id');
    const child = spawn(process.execPath, [fileURLToPath(new URL('./run-ending-body.ts', import.meta.url))], {
      detached: true, stdio: 'ignore', env: { ...process.env, TEST_REPORT_SLOW: '1', [RUN_REPORT_ID_ENV]: id, [RUN_REPORT_ROOT_ENV]: root },
    });
    childDone = new Promise(resolve => child.once('close', code => resolve(code ?? 1)));
    return { ok: true, workerId: 'child', driver: 'child-harness', selection: null };
  },
  async collect(id) {
    if (++collects === 1) return { workerId: id, state: 'working', final: false, result: null, cleanup: null, tail: null };
    const code = await childDone!;
    return { workerId: id, state: code === 0 ? 'done' : 'failed', final: true,
      result: { ok: code === 0, summary: code === 0 ? 'done' : 'failed' }, cleanup: { salvaged: [], removed: [], left: [] }, tail: null };
  },
  async stop() { return { ok: false, refused: 'unexpected stop' }; },
};
await runFleetBatch({ goals: [{ id: 'cut', goal: 'one goal' }], kind: 'child-harness', fleet, params: { workdir: { stateRoot: root } },
  host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 }, policy: loadFleetBatchPolicy(), sleep: async () => {} });
