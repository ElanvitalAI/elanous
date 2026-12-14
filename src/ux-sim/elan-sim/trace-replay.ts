// Read-only replay of a redacted, bounded operational trace through the federation detectors.
import { readFileSync } from 'node:fs';
import { detectAll, type Alarm, type OwnerTick, type TraceRow } from './detectors.js';
import { loadElanSimPolicy } from './policy.js';

const fields = (value: unknown, keys: readonly string[], where: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => !keys.includes(key)) || keys.some(key => !(key in value))) {
    throw new Error(`${where}: expected only ${keys.join(', ')}`);
  }
  return value as Record<string, unknown>;
};
const id = (value: unknown, where: string): string => {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9._:-]{0,79}$/u.test(value) ||
    /(?:secret|password|token|credential|api[_-]?key|private[_-]?key|sk[_-](?:live|test|proj)|ghp_|github_pat_|AKIA[0-9A-Z]{16})/iu.test(value)) {
    throw new Error(`${where}: redacted identifier required (no secret or free text)`);
  }
  return value;
};
const instant = (value: unknown, where: string): number => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) ||
    !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(`${where}: UTC ISO timestamp required`);
  return Date.parse(value);
};

/** File schema: {schema:"elan-sim-trace@1", windowEnd, mail:[{at,from,to,verb,subject}],
 * ledger:[{at,owner,breached,actions}]}. No bodies, evidence text or unknown fields can enter the detector. */
export function replayElanTraceFile(file: string): Alarm[] {
  const raw = readFileSync(file, 'utf8');
  const doc = fields(JSON.parse(raw), ['schema', 'windowEnd', 'mail', 'ledger'], 'trace');
  if (doc.schema !== 'elan-sim-trace@1') throw new Error('trace: schema elan-sim-trace@1 required');
  const end = instant(doc.windowEnd, 'windowEnd');
  if (!Array.isArray(doc.mail) || !Array.isArray(doc.ledger)) throw new Error('trace: mail and ledger arrays required');
  const tick = (at: unknown, where: string): number => {
    const time = instant(at, where);
    if (time < end - 24 * 60 * 60_000 || time > end) throw new Error(`${where}: outside the 24-hour trace window`);
    return time;
  };
  const trace: TraceRow[] = doc.mail.map((row, i) => {
    const r = fields(row, ['at', 'from', 'to', 'verb', 'subject'], `mail[${i}]`);
    return { t: tick(r.at, `mail[${i}].at`), from: id(r.from, `mail[${i}].from`), to: id(r.to, `mail[${i}].to`),
      verb: id(r.verb, `mail[${i}].verb`), subject: id(r.subject, `mail[${i}].subject`) };
  });
  const ticks: OwnerTick[] = doc.ledger.map((row, i) => {
    const r = fields(row, ['at', 'owner', 'breached', 'actions'], `ledger[${i}]`);
    if (typeof r.breached !== 'boolean' || typeof r.actions !== 'number' || !Number.isSafeInteger(r.actions) || r.actions < 0) throw new Error(`ledger[${i}]: breached boolean and nonnegative actions required`);
    return { t: tick(r.at, `ledger[${i}].at`), owner: id(r.owner, `ledger[${i}].owner`), breached: r.breached, actions: r.actions as number };
  });
  // Sort by timestamp and stable identifiers so file row order cannot alter a result.
  trace.sort((a, b) => a.t - b.t || a.subject.localeCompare(b.subject) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  ticks.sort((a, b) => a.t - b.t || a.owner.localeCompare(b.owner));
  return detectAll(trace, ticks, loadElanSimPolicy().detectors);
}
