import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerFedLedgerCommands, registerWorldPhaseCommands } from './fed-ledger-commands.js';

test('ledger registration delegates to independent feature modules without eager handlers', async () => {
  const scanner = new Bun.Transpiler({ loader: 'ts' });
  const imports = async (name: string) => {
    const source = await Bun.file(new URL(name.replace(/\.js$/, '.ts'), import.meta.url)).text();
    const edges = scanner.scanImports(source);
    console.log(name, source.trimEnd().split('\n').length, edges.map(e => e.path));
    return edges.filter(e => e.kind !== 'dynamic-import').map(e => e.path).sort();
  };
  const features = await imports('./fed-ledger-commands.js');
  expect(features).toEqual(['./fed-health-commands.js', './fed-terrain-commands.js', './world-phase-commands.js']);
  for (const feature of features) expect(await imports(feature)).toEqual([]);
});

test('both phase mounts and the fed help order stay compatible', () => {
  const fed = new Command('fed');
  registerFedLedgerCommands(fed);
  const standalone = new Command('world-phase');
  registerWorldPhaseCommands(standalone);
  const child = (name: string) => fed.commands.find(c => c.name() === name)!;
  expect(fed.commands.map(c => c.name())).toEqual(['record', 'kpi', 'terrain', 'board', 'show', 'phase', 'backfill', 'health']);
  expect(child('kpi').options.map(o => o.flags)).toContain('--section <section>');
  expect(child('health').commands.map(c => c.name())).toEqual(['tail', 'post', 'telegram']);
  expect(child('terrain').options.map(o => o.flags)).toEqual(['--json', '--write', '--static']);
  for (const phase of [child('phase'), standalone]) {
    expect(phase.commands.map(c => [c.name(), c.options.map(o => o.flags)])).toEqual([
      ['set', ['--default', '--source <who>', '--ref <ref>']],
      ['show', ['--json']],
    ]);
  }
});
