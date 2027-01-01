import type { Command } from 'commander';
import { cloneAge, measuredSize, readCloneCensus, sweepCandidate } from '../land-graph/clone-marks.js';
import { prlRun, type PrlRun } from '../land-graph/win-scenario-prlctl-transport.js';

/** A census is read-only. Values not independently measured are never inferred from a name. */
export function listWinClones(run: PrlRun, now = Date.now()) {
  return readCloneCensus(run).map(row => ({
    name: row.name,
    uuid: row.uuid,
    owner: row.mark?.owner ?? 'not known',
    age: row.mark ? cloneAge(row.mark.createdAt, now) : 'not known',
    diskUsage: measuredSize(row),
  }));
}

function statusIsOff(run: PrlRun, uuid: string): boolean {
  const result = run(['status', uuid], 30_000);
  if (result.status !== 0 || result.timedOut) return false;
  return result.stdout.trim().split(/\s+/).at(-1) === 'stopped';
}

export function sweepWinClones(run: PrlRun, yes: boolean, now = Date.now()) {
  const first = readCloneCensus(run);
  const shown = first.map(row => ({
    name: row.name, uuid: row.uuid, owner: row.mark?.owner ?? 'not known',
    age: row.mark ? cloneAge(row.mark.createdAt, now) : 'not known', diskUsage: measuredSize(row),
  }));
  if (!yes) return { listed: shown, removed: [], skipped: first.map(row => ({ name: row.name, reason: 'confirmation required' })) };
  const removed: string[] = [], skipped: { name: string; reason: string }[] = [];
  for (const row of first) {
    if (!row.mark || !sweepCandidate(row, now)) continue;
    const latest = readCloneCensus(run).find(candidate => candidate.uuid === row.uuid);
    if (!latest || !latest.mark || JSON.stringify(latest.mark) !== JSON.stringify(row.mark)) {
      skipped.push({ name: row.name, reason: 'mark changed or disappeared after listing' }); continue;
    }
    if (!statusIsOff(run, row.uuid)) { skipped.push({ name: row.name, reason: 'VM is not off' }); continue; }
    const result = run(['delete', row.uuid], 30_000);
    if (result.status === 0 && !result.timedOut) removed.push(row.name);
    else skipped.push({ name: row.name, reason: 'delete was not confirmed' });
  }
  return { listed: shown, removed, skipped };
}

export function registerWinClonesCommand(win: Command, run: PrlRun = prlRun('local')) {
  win.command('clones').description('List Parallels VMs without changing them')
    .option('--sweep', 'remove expired, unowned marked clones only')
    .option('--yes', 'confirm the requested sweep')
    .action((opts: { sweep?: boolean; yes?: boolean }) => {
      const result = opts.sweep ? sweepWinClones(run, opts.yes === true) : { listed: listWinClones(run), removed: [], skipped: [] };
      console.log(JSON.stringify(opts.sweep ? result : result.listed));
      if (opts.sweep && result.skipped.some(row => row.reason === 'delete was not confirmed')) process.exitCode = 1;
    });
}
