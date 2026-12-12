/**
 * LEASE-PROVIDER-ADAPTER-AZURE — the live wiring of the vm lease door (provider seam ⊕ eln secret ⊕ GUARDIAN card) and the guardian
 * trigger node (graphs/triggers/guardian-vm-lease.yaml · recipe res-vm-lease-tick): one tick = requested → active · eviction → retry ·
 * expiry/stop → group delete → 잔재 0. The CLI (`eln res lease request|stop|retry|vm-tick`) uses the same deps.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../instance/spawn-elanous';
import { deleteSecret, getSecret, setSecret } from '../nexus/config/secrets/index.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { resRoot } from './burst.js';
import { azureVmCloud } from './vm-lease-azure.js';
import { fakeVmCloudFromEnv } from './vm-lease-fake.js';
import { isVmLive, loadVmLeases, loadVmPolicy, tickVmLeases, type VmLease, type VmTickDeps } from './vm-lease.js';

export function liveVmDeps(log: (l: string) => void = () => {}): VmTickDeps {
  const fake = !!process.env.ELANOUS_VM_CLOUD_FAKE;
  return {
    cloud: fake ? fakeVmCloudFromEnv() : azureVmCloud(),
    policy: loadVmPolicy(),
    secrets: { set: (id, v) => { setSecret(id, v); }, get: (id) => getSecret(id), delete: (id) => { deleteSecret(id); } },
    log,
    card: (l: VmLease, left: string[]) => {
      if (fake) return; // the test universe keeps the leftover in receipts only
      spawnElanousSync(['msg', 'post', '--from', 'RES', '--to', 'GUARDIAN', '--kind', 'coord', '--body',
        `[card · vm lease leftover] ${l.id} ${l.provider}/${l.resourceGroup} — stop left: ${left.join(', ')} · the row stays open until 잔재 0 (eln res lease vm-tick)`],
        { executable: 'eln', encoding: 'utf8', timeout: 60_000 }); // 출처: one msg post
    },
  };
}

export const liveResRoot = (): string => resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());

if (import.meta.main) {
  const root = liveResRoot();
  // the trigger goal (file-mtime) reads this one status file — written on every run, idle or not
  const status = (row: Record<string, unknown>) => { mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'vm-lease-tick.json'), `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`); };
  try {
    // nothing live → no provider call at all (the trigger fires every 15 min)
    if (!loadVmLeases(root).some(isVmLive)) { const out = { outcome: 'ok', moved: [], idle: true }; status(out); console.log(JSON.stringify(out)); }
    else {
      const moved = tickVmLeases(root, liveVmDeps());
      const out = { outcome: 'ok', busy: moved === null, moved: moved ?? [] }; status(out); console.log(JSON.stringify(out));
    }
  } catch (error) {
    const out = { outcome: 'error', error: error instanceof Error ? error.message : String(error) };
    try { status(out); } catch { /* the stdout line still carries the error */ }
    console.log(JSON.stringify(out));
    process.exitCode = 1;
  }
}
