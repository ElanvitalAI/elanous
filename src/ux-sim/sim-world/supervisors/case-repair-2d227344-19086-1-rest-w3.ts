import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { withTypeCheckSlot } from '../../simkit/type-check-slot.js';
import { simWorldScenarios as priorScenes } from '../gate/type-check-slot-lifecycle.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-2D227344-19086-1-REST-W3',
  title: 'A type-check runs after its gate holder is killed',
  async run(ctx) {
    const prior = await priorScenes[0]!.run(ctx);
    if (!prior.ok) return simWorldFailure('existing slot lifecycle regressed', JSON.stringify(prior));
    const dir = join(ctx.universeRoot, 'killed-holder');
    const live = resolve(import.meta.dir, '../../../kit/tsc-radius/live.ts');
    const slot = resolve(import.meta.dir, '../../simkit/type-check-slot.ts');
    const worker = `import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(live)};
import { withTypeCheckSlot } from ${JSON.stringify(slot)};
const policy = { ...loadTscRadiusPolicy().slots, dir: ${JSON.stringify(dir)} };
const ports = fileSlotPorts(policy, () => {}, true);
ports.memory = () => ({ totalGb: 64, availableGb: 64 });
ports.cores = () => 16;
// Keep the synthetic type-check alive until the parent kills it.
await withTypeCheckSlot(async () => { setInterval(() => {}, 1000); console.log('held'); await new Promise(() => {}); }, { owner: 'killed', waitMs: 0, policy, ports });`;
    // A separate session permits the real survivor probe to distinguish this holder from the scene runner.
    const child = spawn(process.execPath, ['-e', worker], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => { output += String(data); });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
      child.on('error', reject); child.on('exit', (code, signal) => resolve({ code, signal }));
    });
    try {
      const base = loadTscRadiusPolicy().slots;
      // source: graphs/policies/tsc-radius-slots.yaml — readiness bounded by the lock deadline.
      const deadline = Date.now() + base.lockStaleSec * 1000;
      // Wait for the child to acquire the real reservation before testing contention.
      // source: graphs/policies/tsc-radius-slots.yaml — short synthetic polling interval.
      while (!output.includes('held') && child.exitCode === null && Date.now() < deadline) await Bun.sleep(10);
      if (!output.includes('held')) return simWorldFailure('holder did not acquire slot', output);
      // source: graphs/policies/tsc-radius-slots.yaml — shortened synthetic polling budget.
      const policy = { ...base, dir, pollSec: 0.01 };
      const ports = { ...fileSlotPorts(policy, () => {}, true), memory: () => ({ totalGb: 64, availableGb: 64 }), cores: () => 16 };
      const opts = { owner: 'successor', waitMs: 0, policy, ports };
      const denied = await withTypeCheckSlot(async () => 'must-not-run', opts);
      if (denied.status !== 'not-measured' || denied.reason !== 'not measured: no room for a type check')
        return simWorldFailure('live type-check holder must remain exclusive', JSON.stringify(denied));
      child.kill('SIGKILL');
      const stopped = await exited;
      if (stopped.signal !== 'SIGKILL') return simWorldFailure('holder was not abruptly terminated', JSON.stringify(stopped));
      // source: graphs/policies/tsc-radius-slots.yaml — allow the real survivor probe to retry on a busy host.
      const result = await withTypeCheckSlot(async () => 'type-check-ran', { ...opts, waitMs: 1000 });
      const remaining = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      ctx.recorder.event('killed-gate-holder', { stopped, result, remaining });
      if (result.status !== 'measured' || result.value !== 'type-check-ran')
        return simWorldFailure('subsequent type-check did not run', JSON.stringify(result));
      if (!Array.isArray(remaining) || remaining.length !== 0)
        return simWorldFailure('slot ledger was not cleared', JSON.stringify(remaining));
      return { ok: true };
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
    }
  },
}];
