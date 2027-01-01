// TWO-TIER-CLOCK-REFLEX-THINK-1: build an isolated supervisors policy device and prove legacy-pack behavior.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { admitLaneLaunch, loadRunTimeoutPolicy, parseRunTimeoutPolicy, type SlotHolder } from '../../../loops/trigger-launch.js';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';
import { guarded, guardedWords } from '../../../worker/wrap-author.js';

const LEGACY_PACK = 'version: 1\nrun_timeout: { default_sec: 300, lag_warn_sec: 120, defer_sec: 30 }\nrun_concurrency:\n  hq_max: 2\n';
const DEVICE_ID = 'TWO-TIER-CLOCK-POLICY';

export const simWorldDevices: readonly SimWorldDeviceDef[] = [{
  id: DEVICE_ID,
  title: 'isolated supervisors legacy policy pack',
  create(ctx) {
    const dir = join(ctx.universeRoot, 'supervisors-policy');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'trigger-registry.yaml');
    writeFileSync(file, LEGACY_PACK);
    return { file };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BUILD-SIM-DEVICE',
  title: 'Build the supervisors sim device and validate legacy packs',
  devices: [DEVICE_ID],
  async run(ctx) {
    const head = 'a'.repeat(40);
    const job = { schema: 1, key: 'pregate-timeout', kind: 'pregate-light', by: 'test', params: { pr: '42', head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'host-a' };
    const payload = { head, focused: ['src/a.test.ts'], steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 124 }], focusedRaw: '1 pass', changedTscRaw: '', failure: 'changed-tsc' };
    const result = runPregateLightJob(job, { stateRoot: ctx.universeRoot, seatState: ctx.universeRoot, timeoutMs: 1000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    if (!('why' in result) || !result.why?.includes('infra pregate-unmeasured')) return { ok: false, diff: 'changed-tsc exit 124 must be an infra outcome' };
    const { file } = ctx.device<{ file: string }>(DEVICE_ID);
    const words = guardedWords('Delete a customer and DELETE the customer; deleting is not guarded.');
    if (JSON.stringify(words) !== JSON.stringify(['delete', 'customer']) || !guarded('Delete a customer') || guarded('deleting is not guarded')) {
      return { ok: false, diff: `shared guard word explanation disagrees: ${JSON.stringify(words)}` };
    }
    const legacy = loadRunTimeoutPolicy(file);
    if (legacy.hqMax !== 2 || legacy.defaultSec !== 300 || legacy.reflex !== undefined) {
      return { ok: false, diff: `legacy device policy mismatch: ${JSON.stringify(legacy)}` };
    }
    const holders: SlotHolder[] = [{ graphId: randomUUID(), live: true }, { graphId: randomUUID(), live: true }];
    const legacyAdmission = admitLaneLaunch(legacy, 'sensor', 'reflex', holders);
    if (legacyAdmission.ok || !legacyAdmission.why.includes('run_concurrency.hq_max=2 reached')) {
      return { ok: false, diff: `legacy pack must use one pool: ${JSON.stringify(legacyAdmission)}` };
    }

    const twoTier = parseRunTimeoutPolicy(LEGACY_PACK + '  reflex_lane: { max: 1, run_timeout_sec: 60 }\n');
    const reflexAdmission = admitLaneLaunch(twoTier, 'sensor', 'reflex', holders);
    if (twoTier.reflex?.max !== 1 || twoTier.reflex.runTimeoutSec !== 60 || !reflexAdmission.ok) {
      return { ok: false, diff: `two-tier device policy mismatch: ${JSON.stringify({ twoTier, reflexAdmission })}` };
    }
    const malformed = [
      ['reflex_lane: []', 'reflex_lane must be a map'],
      ['reflex_lane: { max: 0, run_timeout_sec: 60 }', 'reflex_lane.max must be a positive integer'],
      ['reflex_lane: { max: 1, run_timeout_sec: 0 }', 'reflex_lane.run_timeout_sec must be a positive integer'],
    ] as const;
    const malformedErrors: string[] = [];
    for (const [block, expected] of malformed) {
      let error = '';
      try { parseRunTimeoutPolicy(LEGACY_PACK + `  ${block}\n`); }
      catch (e) { error = e instanceof Error ? e.message : String(e); }
      malformedErrors.push(error);
      if (!error.includes(expected)) return { ok: false, diff: `malformed block ${block}: expected ${expected}, got ${error || 'accepted'}` };
    }
    if (legacy.hqMax !== 2 || legacy.defaultSec !== 300 || legacy.reflex !== undefined || malformedErrors.length !== 3 || !malformedErrors[0]?.includes('reflex_lane must be a map') || !malformedErrors[1]?.includes('reflex_lane.max must be a positive integer') || !malformedErrors[2]?.includes('reflex_lane.run_timeout_sec must be a positive integer'))
      return { ok: false, diff: `constructed device or malformed rejections disagree: ${JSON.stringify({ legacy, malformedErrors })}` };
    ctx.recorder.event('supervisors.build-sim-device', { legacyHqMax: 2, legacyPool: 'one', reflexMax: 1, reflexTimeoutSec: 60, malformedRejected: 3 });
    return { ok: true };
  },
}];
