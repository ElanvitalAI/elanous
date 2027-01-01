import type { Command } from 'commander';

export function registerFailureCommands(program: Command) {
  const fail = program.command('fail').description('Submit and track failures owned by RECOVERY');
  const kit = () => import('../kit/failure-inbox/index.js');
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  fail.command('submit <line>').option('--kind <kind>', 'test|main-red|pr|host|loop|other')
    .option('--handoff <scope>', 'cell-supply|hand-assignment|resource-lease')
    .option('--signature <key>', 'Stable failure key within a host, loop or other reference')
    .option('--head <sha>').option('--ref <ref>').option('--evidence <path-or-command>').option('--by <seat>')
    .option('--irreversible', 'Resolution requires an irreversible action; allow CEO escalation after OP')
    .action(async (line, options) => print(await (await kit()).submitFailure(line, options)));
  fail.command('ls').description('Every failure; an open repeated one also says its captain run, elan, cause, repair goal and the goals that wait behind it')
    .option('--cases', 'Only the open cases for the repair captain')
    .action(async options => {
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const rows = (await import('../kit/failure-inbox/captain.js')).withCaseView(elanousStateRoot(), (await kit()).failures());
      print(options.cases ? rows.flatMap(r => 'case' in r ? [{ id: r.id, line: r.line, count: r.count, ...r.case }] : []) : rows);
    });
  fail.command('reminders').description('Open reminders (a missed deadline, a number below its target) with their owner; they start no repair')
    .action(async () => print((await import('../kit/failure-inbox/reminders.js')).reminders((await kit()).failures())));
  fail.command('show <id>').action(async id => {
    const row = (await kit()).failures().find(r => r.id === id);
    if (!row) throw Error('Unknown failure');
    print(row);
  });
  fail.command('close <id>').requiredOption('--evidence <receipt>', 'PR merged #number | test green <receipt> | host ready <receipt> | pr-closed #N | superseded-by <row|#PR> | merged-into <row> | subject-gone | test-gone <main commit> | test-never <main commit> | obsolete-backfill')
    .option('--reason <text>', 'Why an unrelated merged PR ended this failure')
    .action(async (id, options) => print(await (await kit()).closeFailure(id, options.evidence, undefined, undefined, { reason: options.reason })));
  fail.command('close-bulk <ids...>').requiredOption('--evidence <receipt>', 'test green <receipt> | pr-closed #N | superseded-by <row|#PR> | merged-into <row> | subject-gone | test-gone <main commit> | test-never <main commit> | obsolete-backfill')
    .option('--dry-run', 'List eligibility without closing (default)')
    .option('--apply', 'Reverify and close each eligible row')
    .action(async (ids, options) => print(await (await kit()).bulkCloseFailures(ids, options.evidence, !options.apply || !!options.dryRun)));
  fail.command('sweep').action(async () => print(await (await kit()).sweepFailures()));
  fail.command('reopen-sweep <sweep>').description('Take back every record that one sweep ended because its matter was over; the sweep is the time in its line')
    .action(async sweep => print((await kit()).reopenSweep(sweep)));
  fail.command('backlog-sweep').requiredOption('--version <version>', 'Release board to reconcile')
    .description('Record a verdict for each FU-RECOVERY cell and close proven legacy resolutions')
    .action(async options => print((await import('../kit/failure-inbox/backlog.js')).sweepRecoveryBacklog(options.version)));
}
