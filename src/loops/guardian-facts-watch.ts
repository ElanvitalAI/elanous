import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { raise, readIncidents, resolve } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { factsSlaMin, hqNetworkStatePath } from '../kit/resource-facts/availability.js';

// The writer cannot alert while it is starved. Watch successful writes from the HQ scheduler.
export function watchFacts(root: string, now: Date, registeredAt: string,
  io = liveIncidentIo(root, msgStoreMail('GUARDIAN'))) {
  if (!io) throw Error('Incident policy unavailable');
  const key = 'guardian-facts-stall', by = 'GUARDIAN', sla = factsSlaMin(root);
  let last = registeredAt;
  try {
    const row = JSON.parse(readFileSync(join(dirname(hqNetworkStatePath(root)), 'facts-freshness.json'), 'utf8'));
    last = row.lastWrite ?? row.started ?? registeredAt;
  } catch { /* A missing receipt gets only the initial registration grace period. */ }
  const open = readIncidents(io).some(i => i.key === key && i.state !== 'resolved');
  const age = +now - Date.parse(last);
  if (!(age >= 0 && age < sla * 60000)) {
    if (!open) raise(io, { key, by, owner: 'RUN-DOCTOR', severity: 'P1',
      detail: `Guardian facts missed the ${sla} minute write deadline. Last write or registration ${last}. Inspect the pulse runner and network hold.` }, now);
  } else if (open) resolve(io, key, { by, why: 'Guardian facts writes resumed' }, now);
}
