// The synthetic worker runs the real fleet batch CLI and driver. Only its brain and
// the child process boundary are substituted; runCapsule walks the real orchestrator.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { spyOn } from 'bun:test';
import * as supply from '../../../kit/brain-supply/index.js';
import * as batch from '../../../worker/fleet-batch.js';
import * as identity from '../../../worker/fleet-hq.js';
import * as child from '../../../worker/fleet-child-harness.js';

spyOn(supply, 'brainReceiptFor').mockResolvedValue({ ok: true, receipt: {
  id: 'sim-receipt', brain: { model: 'sim-brain' }, env: {}, expiresAt: '', attempts: [],
} } as never);
spyOn(identity, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: 'hq', remote: () => false });
spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'ready', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 49152 });
// The scene's folder, handed up by the stub that starts this batch (capsule-e2e-chain: SIM_HOME=… exec …). Said here, before any body
// starts: without it the worker would stop at its first line and the scene would only see «no arrival».
const sceneHome = process.env.SIM_HOME;
if (!sceneHome) throw Error('hq-seen-batch-preload: SIM_HOME missing — the scene did not name its folder');
const create = child.createChildHarnessFleetDriver;
spyOn(child, 'createChildHarnessFleetDriver').mockImplementation(() => {
  let goal: { id: string; goal: string };
  const driver = create({ ...child.realChildHarnessHost, start(argv, cwd, env) {
    const entry = join(import.meta.dir, 'capsule-e2e-worker.ts');
    const code = `import {runCapsule} from ${JSON.stringify(entry)}; try { console.log(JSON.stringify(await runCapsule(...JSON.parse(process.env.INPUT)))) } catch(e) { console.log(JSON.stringify({stage:'error',detail:String(e)})) }`;
    return spawn(process.execPath, ['-e', code], { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
      ...env, NODE_ENV: 'test', FAULT: 'hq-seen', SIM_HOME: sceneHome, ELANOUS_TSC_SLOT_DIR: join(sceneHome, 'slots'), INPUT: JSON.stringify([argv, goal]),
    } });
  } }, { afterDone: null, rulesGatePolicy: null, salvagePushPolicy: null, spotCheckpointPolicy: null });
  const start = driver.spawn.bind(driver);
  driver.spawn = (input, ...args) => {
    goal = { id: String(input.params?.goalId), goal: input.goal ?? '' };
    return start({ ...input, params: { ...input.params, runtime: 'graph-ship' } }, ...args);
  };
  return driver;
});
