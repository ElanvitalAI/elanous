// STALL-DOOR-CROSS-PROCESS-3 — read the same unacknowledged request across the policy deadline.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requestStop, type StopLedgerRow } from '../../../agent/stop-request.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { getTestStateRoot, nexusRootDir, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadStallDoorPolicy } from '../../../worker/stall-door.js';
import type { SimWorldScenario } from '../types.js';

export async function readStopDeadline(configDir: string) {
  const policy = loadStallDoorPolicy();
  if (!policy) throw new Error('missing stall-door policy');
  const previousRoot = getTestStateRoot();
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setTestStateRoot(null);
  setElanousConfigDir(configDir, 'flag');
  try {
    const nexus = nexusRootDir();
    mkdirSync(nexus, { recursive: true });
    const startedAt = Date.now();
    const deadline = startedAt + policy.sweepEverySec * 1000;
    const store = new WorkerRegistryStore(join(nexus, 'worker-registry.sqlite'), () => new Date(startedAt));
    try {
      const request = { who: 'sim:requester', target: 'worker:remote', requester: 'owner', reason: 'stop remote worker' };
      store.registerWorker({ id: 'remote', kind: 'script', owner: request.requester });
      if (store.enqueueRemoteStop('remote', request.who, request.reason)?.state !== 'pending') {
        throw new Error('remote stop was not queued');
      }
      const ledgerPath = join(configDir, 'stop.jsonl');
      const before = await requestStop(request, undefined, { ledgerPath, now: () => new Date(deadline - 1) });
      const atDeadline = { ledgerPath, now: () => new Date(deadline) };
      const at = await requestStop(request, undefined, atDeadline);
      const mismatch = await requestStop({ ...request, requester: 'other' }, undefined, atDeadline);
      const missing = await requestStop({ ...request, target: 'worker:missing' }, undefined, atDeadline);
      const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as StopLedgerRow);
      return { before, at, mismatch, missing, rows };
    } finally { store.close(); }
  } finally {
    if (previousConfig === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousConfig, previousSource);
    setTestStateRoot(previousRoot ?? null);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOP-DOOR-TIMEOUT',
  title: 'An unacknowledged stop times out',
  async run(ctx) {
    const { before, at, rows } = await readStopDeadline(join(ctx.universeRoot, 'stop-door-timeout'));
    const observed = { before: before.outcome.reason, at: at.outcome.refused, ledger: rows[1]?.refused };
    ctx.recorder.event('stop-door-timeout', observed);
    return observed.before === 'pending' && observed.at === 'timeout' && observed.ledger === 'timeout'
      ? { ok: true }
      : { ok: false, reason: 'expected pending before the deadline and timeout at the deadline', diff: JSON.stringify(observed) };
  },
}];
