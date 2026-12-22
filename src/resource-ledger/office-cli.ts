import type { Command } from 'commander';
import { applyOffice, listOffice, type OfficeCommand, type OfficeRole } from './office-roster.js';
import { resourceLedgerPath } from './resource-ledger.js';

type WriteOptions = { by: string; tag?: string[]; group: string; role: OfficeRole };

/** Path seam is for isolated SimKit universes; production always uses the instance resolver. */
export function registerOfficeCommands(world: Command, path: () => string = resourceLedgerPath,
  output: (text: string) => void = console.log): void {
  const office = world.command('office').description('Office devices and groups in the world ledger');
  const write = (c: Command, build: (id: string, o: WriteOptions) => OfficeCommand) => c
    .requiredOption('--by <writer>', 'local ledger writer identity').option('--json')
    .action((id, o) => {
      const rows = applyOffice(build(id, o), o.by, path());
      output(JSON.stringify({ applied: rows.length, rows }));
    });
  const group = office.command('group').description('Manage office groups');
  write(group.command('add <id>').option('--tag <tags...>', 'location tags'), (id, o) => ({ op: 'add-group', id, tags: o.tag }));
  write(group.command('remove <id>'), id => ({ op: 'remove-group', id }));
  write(office.command('add <id>').requiredOption('--group <id>').requiredOption('--role <role>', 'sub-captain or member')
    .option('--tag <tags...>', 'location tags'), (id, o) => ({ op: 'add-device', id, group: o.group, role: o.role as OfficeRole, tags: o.tag }));
  write(office.command('tag <id>').requiredOption('--tag <tags...>', 'replace location tags'), (id, o) => ({ op: 'tag', id, tags: o.tag! }));
  office.command('list').option('--tag <tag>').option('--group <id>').option('--json')
    .action(o => output(JSON.stringify(listOffice(path(), o))));
  office.command('repair').requiredOption('--by <writer>').option('--json')
    .action(o => { const rows = applyOffice({ op: 'repair' }, o.by, path()); output(JSON.stringify({ applied: rows.length, rows })); });
}
