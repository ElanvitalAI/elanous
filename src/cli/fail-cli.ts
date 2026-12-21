import type { Command } from 'commander';

export function registerFailureCommands(program: Command) {
  const fail = program.command('fail').description('Submit and track failures owned by RECOVERY');
  const kit = () => import('../kit/failure-inbox/index.js');
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  fail.command('submit <line>').option('--kind <kind>', 'test|main-red|pr|host|loop|other')
    .option('--head <sha>').option('--ref <ref>').option('--evidence <path-or-command>').option('--by <seat>')
    .action(async (line, options) => print(await (await kit()).submitFailure(line, options)));
  fail.command('ls').action(async () => print((await kit()).failures()));
  fail.command('show <id>').action(async id => {
    const row = (await kit()).failures().find(r => r.id === id);
    if (!row) throw Error('Unknown failure');
    print(row);
  });
  fail.command('close <id>').requiredOption('--evidence <receipt>', 'PR merged #number | test green <receipt> | host ready <receipt>')
    .action(async (id, options) => print(await (await kit()).closeFailure(id, options.evidence)));
  fail.command('sweep').action(async () => (await kit()).sweepFailures());
}
