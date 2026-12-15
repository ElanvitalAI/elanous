// Read-only operator check. Never run host retirement as part of pane startup.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import policy from '../../graphs/policies/occam-stale-procs-retire.yaml';
import { retirementGaps, type RetirementEvent } from './herdr-prune-stale.js';

export const retirementPolicy = policy as {
  pids: number[]; sweepPid: number; receipt: string; plist: string;
  auditor: string; bus: string; auditorMaxAgeMin: number; busMaxAgeMin: number;
};

function probePid(pid: number): 'present' | 'absent' | 'unknown' {
  try {
    process.kill(pid, 0); // existence probe only
    return 'present';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'absent' : 'unknown';
  }
}

export function checkRetirement(configDir: string, probe = probePid, now = Date.now()) {
  const p = retirementPolicy;
  const targetPids = [...p.pids, p.sweepPid];
  if (!p.pids.length || targetPids.some(pid => !Number.isSafeInteger(pid) || pid <= 0)
      || new Set(targetPids).size !== targetPids.length) throw new Error('Invalid OCCAM PID roster');
  const events: RetirementEvent[] = targetPids.map(pid => ({ kind: 'pid-probe', pid, state: probe(pid) }));
  const read = (path: string) => {
    try { return JSON.parse(readFileSync(join(configDir, path), 'utf8')); }
    catch { return null; }
  };
  const host = hostname();
  const receipt = read(p.receipt);
  if (receipt?.host === host && receipt.unit === 'decision-watch') {
    events.push({ kind: 'bootout', unit: receipt.unit, rc: receipt.bootoutRc });
    try {
      const bytes = readFileSync(join(configDir, p.plist));
      if (bytes.length && createHash('sha256').update(bytes).digest('hex') === receipt.sha256) {
        events.push({ kind: 'archive', unit: receipt.unit, rc: receipt.archiveRc });
      }
    } catch { /* a missing or unreadable archive stays pending */ }
  }
  const fresh = (at: unknown, minutes: number) => {
    const age = typeof at === 'string' ? now - Date.parse(at) : NaN;
    return age >= 0 && age <= minutes * 60_000;
  };
  const audit = read(p.auditor);
  const bus = read(p.bus);
  events.push(
    { kind: 'health', unit: 'auditor', healthy: fresh(audit?.at, p.auditorMaxAgeMin)
      && audit.graph === 'supervisor-auditor-agent' && audit.kpiOk === true && !audit.partial
      && !audit.error && Array.isArray(audit.failed) && audit.failed.length === 0 },
    { kind: 'health', unit: 'decision-bus', healthy: fresh(bus?.at, p.busMaxAgeMin)
      && bus.dryRun === false && bus.ledger?.failed === 0 && bus.docs?.failed === 0 },
  );
  return { host, events, gaps: retirementGaps({ targetPids, events }) };
}

if (import.meta.main) {
  const [flag, root] = process.argv.slice(2);
  if (flag !== '--config-dir' || !root) throw new Error('Expected --config-dir <stateRoot>');
  const result = checkRetirement(root);
  console.log(JSON.stringify(result));
  if (result.gaps.length) process.exitCode = 1;
}
