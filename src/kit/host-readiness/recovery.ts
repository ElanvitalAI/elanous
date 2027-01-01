// READINESS-RECOVERY-CHAIN-SLOW — one batch per applied health tick, before returning to GUARDIAN.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { remeasureHost } from '../job-overrun/node.js';
import { unmeasuredHosts, writeJsonAtomic } from '../job-overrun/live.js';
import { stageSlotsNodeTick } from '../stage-slots/node.js';
import { liveReadinessGate, loadReadinessPolicy, readinessRemedy } from './index.js';
import { liveServerAddresses } from './server-address.js';
import { originTipEpoch, liveWriteRows, rowFor, sweepHostSync, sweepTargets } from './live.js';

export interface RecoveryPorts {
  ssh: NonNullable<Parameters<typeof sweepHostSync>[2]>;
  snapshot: NonNullable<Parameters<typeof remeasureHost>[3]>;
  stage: typeof stageSlotsNodeTick;
}

function attempt(fn: () => string): string {
  try { return fn(); } catch (e) { return `failed: ${String(e).slice(0, 200)}`; }
}

export function recoverWorkers(root: string, hosts: string[], now: Date, ledgerPath?: string, ports?: RecoveryPorts): string[] {
  if (ledgerPath && !ports) throw new Error('isolated ledger requires recovery ports');
  const policy = loadReadinessPolicy();
  const dir = join(root, 'host-readiness');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'recovery.json');
  const release = acquireLockSync(join(dir, '.recovery.lock'), { breakDeadHolder: true });
  try {
    let last: Record<string, number> = {};
    try { last = JSON.parse(readFileSync(path, 'utf8')); } catch { /* first run or unreadable: measure */ }
    const lines: string[] = [];
    let evaluated = false;
    const facts = resourceFacts({ ledgerPath, fresh: true });
    const tipEpoch = originTipEpoch(policy);
    const addresses = ledgerPath ? undefined : liveServerAddresses();
    const gate = liveReadinessGate();
    const role = gate.contract ? { hqVersion: null, maxPatchLag: gate.contract.maxPatchLag, mirrorMaxMainAgeS: gate.contract.mirrorMaxMainAgeS } : undefined;
    // A fresh reaper hold removes pregate room even if the previous recovery just succeeded.
    const held = unmeasuredHosts(root, now.getTime());
    for (const h of sweepTargets(facts.hosts.filter(f => hosts.includes(f.host)))) {
      const host = h.host;
      const age = now.getTime() - (last[host] ?? -Infinity);
      if (!held.has(host) && age >= 0 && age < policy.sweep.recoveryDebounceS * 1000) {
        lines.push(`${host} debounced`);
        continue;
      }
      const readiness = attempt(() => {
        const result = sweepHostSync({ policy, tipEpoch, addresses, done: gate.done, role, now: () => new Date() }, h, ports?.ssh);
        const row = rowFor(result, h, policy);
        if (row) {
          const measured = h.registryHealthRevision === undefined ? row : { ...row, probeHealthRevision: h.registryHealthRevision };
          if (!liveWriteRows([{ host, row: measured }], ledgerPath)) return 'write refused';
        }
        return result.outcome;
      });
      const reaper = attempt(() => remeasureHost(root, host, ledgerPath, ports?.snapshot));
      // SPOT-FIXED-READINESS-DIFF: a host that stayed not-ready carries its kind's remedy (spot-vm replace · fixed-vm/host repair)
      const rem = readiness === 'ready' ? null : readinessRemedy(h, gate.done, gate.contract ?? null);
      lines.push(`${host} readiness=${readiness} reaper=${reaper}${rem ? ` remedy=${rem.remedy}(${rem.kind}${rem.via ? ` via ${rem.via}` : ''})` : ''}`);
      last[host] = now.getTime();
      evaluated = true;
    }
    if (evaluated) {
      // Invalidate the pre-sweep facts before the allocator reads eligibility.
      resourceFacts({ ledgerPath, fresh: true });
      lines.push(`stage-slots=${attempt(() => String((ports?.stage ?? stageSlotsNodeTick)('live', undefined, { stateRoot: root, ...(ledgerPath ? { ledgerPath } : {}), now: now.getTime() }).outcome))}`);
      writeJsonAtomic(path, last);
    }
    appendFileSync(join(dir, 'sweep.jsonl'), JSON.stringify({ at: now.toISOString(), recovery: lines }) + '\n');
    return lines;
  } finally { release(); }
}
