import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pregateScratchPolicy, setOpsValue } from '../../../kit/ops-values/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-PREGATE-RAW-DIR-LEAK-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Pregate publishes evidence, releases scratch and recovers a crashed run without changing child TMPDIR',
  async run({ universeRoot: stateRoot, recorder }) {
    const root = join(stateRoot, 'work');
    const tmp = join(stateRoot, 'child-tmp');
    mkdirSync(tmp, { recursive: true });
    for (const [suffix, value] of [['work_root', root], ['stale_hours', '2']] as const) {
      const result = await setOpsValue({ key: 'host-readiness.yaml#checks.disk.pregate_' + suffix,
        value, by: 'OP', why: id }, { stateRoot });
      if (!result.ok) return simWorldFailure(result.error ?? 'Ledger write failed');
    }
    const policy = pregateScratchPolicy(stateRoot);
    if (policy.root !== root || policy.hours !== 2) return simWorldFailure('Ledger override missing');
    const child = spawnSync('python3', ['-B', join(import.meta.dir, id + '.py'), JSON.stringify(policy)], {
      encoding: 'utf8', env: { ...process.env, HOME: stateRoot, TMPDIR: tmp }, timeout: 20_000,
    });
    recorder.event('pregate-scratch', { exit: child.status, observed: child.stdout.trim() });
    return child.status === 0 && child.stdout.trim() === 'green red timeout cancel crash live foreign TMPDIR'
      ? { ok: true } : simWorldFailure(child.stderr || String(child.error ?? child.status));
  },
}];
