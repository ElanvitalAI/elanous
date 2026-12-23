// The cheap-check lane must enforce its mirror precondition even during canary bootstrap.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessBlocks } from '../../../kit/host-readiness/index.js';
import { rollout } from '../../../kit/host-readiness/rollout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-MIRROR-READY-BEFORE-PICK', title: 'Cheap checks require a measured mirror during canary bootstrap',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const device = join(ctx.universeRoot, 'mirror-device.json');
    writeFileSync(device, JSON.stringify({ mirror: false }));
    const gate = rollout(loadReadinessPolicy(), loadReadinessContract(), null, [], Date.now());
    const check = () => {
      const mirror = JSON.parse(readFileSync(device, 'utf8')).mirror;
      return readinessBlocks({ host: 'fake-gate', readiness: { verdict: 'ready', at: new Date().toISOString(), failed: [], passed: mirror ? ['base', 'gate_mirror', 'pty_spawn', 'data_disk'] : ['base', 'pty_spawn', 'data_disk'] } }, 'cheap-check', gate.policy, null, gate.contract);
    };
    const before = check();
    writeFileSync(device, JSON.stringify({ mirror: true }));
    const after = check();
    ctx.recorder.event('cheap-check.mirror', { before, after });
    return before?.includes('gate_mirror') && after === null ? { ok: true } : simWorldFailure(`before=${before}; after=${after}`);
  },
}];
