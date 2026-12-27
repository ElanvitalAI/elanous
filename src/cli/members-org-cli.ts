// Public-build stand-in for src/cli/members-org-cli.ts (release/public-export.yaml `replace:`). These commands administer the
// member database on the member server. Here they change nothing and say so.
import type { Command } from 'commander';

export function registerMembersOrgCommands(program: Command): void {
  if (program.commands.some((command) => command.name() === 'members')) return;
  program.command('members').description('Administration of the member server (not part of this package).')
    .argument('[words...]').allowUnknownOption().action(() => {
      console.error('The member server is not part of this package, so members and company spaces cannot be administered from it.');
      process.exitCode = 1;
    });
}
