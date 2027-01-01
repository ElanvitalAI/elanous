import { runOffice, type OfficeDeps } from '../../land-graph/win-office.js';
import fanoutPolicy from '../../../graphs/policies/office-fanout.yaml';
import { runnerPolicy } from '../../land-graph/win-receipt-runner-policy.js';
import { baseSnapshot, prlVmLock, type CarrierSh, type PrlTarget } from '../../land-graph/win-scenario-prlctl-transport.js';
import { runThreeReversibly, type ReversiblePolicy, type RiskyTask } from '../reversible-computer.js';
import type { OutputRunRef } from '../output-first-card.js';
import type { TryRow } from './try-three.js';

export type ThreeResult = { rows: readonly TryRow[]; picked: number | null; brought: string | null; notBack: readonly string[] };

/** Text for one comparison card; the same card can be updated after rollback. */
export function renderThreeCard(rows: readonly TryRow[], notBack: readonly string[] = []): string {
  const columns = rows.map((row, i) => `${i + 1}. ${row.way}: ${row.ok ? 'Ready' : 'Failed'} — ${row.why} (${Object.entries(row.facts).map(([k, v]) => `${k}: ${v}`).join(', ') || 'no measurements'})`);
  return ['Compare the three ways', columns.join(' | '), ...(notBack.length ? [`Could not restore: ${notBack.join(', ')}`] : [])].join('\n');
}

/** Create owned linked copies using the journaled office provisioner; lock each until after rollback.
 * The caller supplies the work and the card/transfer ports; no real input is enabled here. */
export async function runOfficeThree(task: RiskyTask, ref: OutputRunRef, ways: readonly string[], deps: {
  carrier: string; office: OfficeDeps; sh: CarrierSh; ledgerPath?: string; stateRoot?: string; policy?: ReversiblePolicy;
  signal?: AbortSignal;
  work(target: PrlTarget, way: string, signal?: AbortSignal): Promise<{ ok: boolean; why: string; file: string | null; facts: Record<string, number> }>;
  ask(card: string, rows: readonly TryRow[]): Promise<number | null>;
  bring(target: PrlTarget, file: string): Promise<string>;
  report(card: string, result: ThreeResult): Promise<void>;
}): Promise<ThreeResult> {
  if (ways.length !== 3) throw Error('Exactly three ways are required');
  const office = await runOffice('up', deps.carrier, 3, deps.office);
  const members = office.members.filter(m => m.phase === 'prepared' && m.uuid);
  if (members.length !== 3 || new Set(members.map(m => m.uuid)).size !== 3) throw Error('Three owned copies could not be verified');
  const p = runnerPolicy().prl;
  const locks: Array<() => void> = [];
  try {
    const targets = members.map(member => {
      const vm = member.uuid!;
      const lock = prlVmLock({ vm }, { run: deps.office.run, sh: deps.sh, dir: p.lock_dir, ttlSec: p.lock_ttl_sec });
      if ('reason' in lock) throw Error('A copy is busy or unavailable');
      locks.push(lock.unlock);
      const snapshot = baseSnapshot(deps.office.run, vm, deps.office.policy.snapshot);
      if ('reason' in snapshot) throw Error('A clean copy snapshot could not be verified');
      return { vm, snapshot: snapshot.id };
    });
    return await runThreeReversibly(task, ref, ways, {
      ledgerPath: deps.ledgerPath, stateRoot: deps.stateRoot, policy: deps.policy,
      eligible: selected => selected.host === deps.carrier,
      prlRun: deps.office.run, targets, work: deps.work, bring: deps.bring, signal: deps.signal,
      fits: () => {
        const free = deps.office.freeGb() * 1024;
        const sizes = targets.map(({ vm }) => {
          const r = deps.office.run(['list', '-i', '-j', vm], 10_000);
          if (r.status !== 0 || r.timedOut) return NaN;
          try {
            const data = JSON.parse(r.stdout);
            const size = Array.isArray(data) && data.length === 1 ? data[0]?.Hardware?.memory?.size : null;
            const match = typeof size === 'string' ? /^(\d+)\s*mb$/i.exec(size) : null;
            return match ? Number(match[1]) : NaN;
          } catch { return NaN; }
        });
        if (!Number.isFinite(free) || free < 0 || sizes.some(size => !Number.isSafeInteger(size) || size <= 0)) return 0;
        return Math.max(0, Math.min(fanoutPolicy.maxGuests, Math.floor((free - fanoutPolicy.keepFreeMb) / Math.max(...sizes))));
      },
      ask: rows => deps.ask(renderThreeCard(rows), rows),
      report: result => deps.report(renderThreeCard(result.rows, result.notBack), result),
    });
  } finally {
    for (const unlock of locks.reverse()) unlock();
  }
}
