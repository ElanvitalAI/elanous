import { expect, test } from 'bun:test';
import { Command } from 'commander';
import type { ProviderCatalogResult } from '../acp/provider-catalog-contract.js';
import { registerAcpProviderCatalogCommands } from './acp-provider-catalog-cli.js';

const result: ProviderCatalogResult = {
  registryUnavailable: false,
  providers: [
    { id: 'builtin', name: 'Built-in fixture', kind: 'native', installed: true, added: true },
    { id: 'available', name: 'Available fixture', kind: 'acp', installed: true, added: false },
    { id: 'missing', name: 'Missing fixture', kind: 'acp', installed: false, added: false, packageName: 'fixture-package' },
  ],
};

function cli() {
  const program = new Command();
  const output: string[] = [];
  const errors: string[] = [];
  const added: string[] = [];
  const exitCodes: number[] = [];
  registerAcpProviderCatalogCommands(program.command('acp'), {
    catalog: {
      list: async () => result,
      add: async (id) => {
        if (id !== 'available') throw new Error('Install the provider first.');
        added.push(id);
      },
    },
    write: (line) => output.push(line),
    writeError: (line) => errors.push(line),
    setExitCode: (code) => exitCodes.push(code),
  });
  return {
    run: (...args: string[]) => program.parseAsync(['acp', 'provider-catalog', ...args], { from: 'user' }),
    output, errors, added, exitCodes,
  };
}

test('provider-catalog prints native and ACP rows and installation guidance', async () => {
  const { run, output } = cli();
  await run();
  expect(output).toEqual([
    'Built-in fixture (builtin) · Native · Added',
    'Available fixture (available) · ACP · Ready to add',
    'Missing fixture (missing) · ACP · Install required',
    '  Package: fixture-package',
    'Add a provider with eln acp provider-catalog add <id>.',
  ]);
});

test('provider-catalog add reports success only when the provider was added', async () => {
  const ready = cli();
  await ready.run('add', 'available');
  expect(ready.added).toEqual(['available']);
  expect(ready.output.join()).toContain('eln acp test --backend available');

  const missing = cli();
  await missing.run('add', 'missing');
  expect(missing.added).toEqual([]);
  expect(missing.output).toEqual([]);
  expect(missing.errors).toEqual(['Install the provider first.']);
  expect(missing.exitCodes).toEqual([1]);
});
