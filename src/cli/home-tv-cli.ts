import type { Command } from 'commander';
import { addTelevision, turnOnTelevisions, type TvDependencies } from '../home/tv.js';

/** Register TV actions against the supplied local device environment. */
export function registerHomeTvCommands(home: Command, deps: TvDependencies | undefined, print: (line: string) => void = console.log): void {
  const requireDeps = (): TvDependencies => {
    if (!deps) throw new Error('Television device support is not available.');
    return deps;
  };
  const tv = home.command('tv').description('Local televisions');
  tv.command('add <name>').requiredOption('--address <address>', 'Television address')
    .action(async (name: string, options: { address: string }) => {
      const added = await addTelevision(name, options.address, requireDeps());
      print(`${added.name}: 추가됨`);
    });
  tv.command('on').action(async () => {
    const results = await turnOnTelevisions(requireDeps());
    if (results.length === 0) print('등록된 화면이 없습니다.');
    for (const result of results) print(`${result.name}: ${result.status === 'on' ? '켜짐' : '응답 없음'}`);
  });
}
