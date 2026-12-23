import { runOffice, type OfficeDeps } from '../../land-graph/win-office.js';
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
  work(target: PrlTarget, way: string): Promise<{ ok: boolean; why: string; file: string | null; facts: Record<string, number> }>;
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
      prlRun: deps.office.run, targets, work: deps.work, bring: deps.bring,
      ask: rows => deps.ask(renderThreeCard(rows), rows),
      report: result => deps.report(renderThreeCard(result.rows, result.notBack), result),
    });
  } finally {
    for (const unlock of locks.reverse()) unlock();
  }
}
