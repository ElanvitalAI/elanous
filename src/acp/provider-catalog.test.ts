import { expect, test } from 'bun:test';
import type { AcpBackendSpec } from './backend-registry.js';
import { createProviderCatalog } from './provider-catalog.js';

test('lists native and registry providers together and adds only an installed provider', async () => {
  const added: AcpBackendSpec[] = [];
  const catalog = createProviderCatalog({
    builtins: [{
      id: 'native-fixture', label: 'Native fixture', command: 'native-fixture', args: [],
      transport: 'codex-app-server', npmPackage: '', npmVersion: '',
    }],
    registry: async () => ({ agents: [
      { id: 'external-fixture', name: 'External fixture', distribution: {
        npx: { package: 'external-fixture@1.2.3', args: ['--acp'] },
      } },
      { id: 'missing-fixture', name: 'Missing fixture', website: 'https://example.com/install' },
    ] }),
    resolveExecutable: (spec) => spec.command === 'missing-fixture' ? undefined : `/fixture/${spec.command}`,
    readAdded: () => added,
    save: async (spec) => { added.push(spec); },
  });
  expect((await catalog.list()).providers).toEqual([
    expect.objectContaining({ id: 'native-fixture', kind: 'native', installed: true, added: false }),
    expect.objectContaining({ id: 'external-fixture', kind: 'acp', installed: true, added: false }),
    expect.objectContaining({ id: 'missing-fixture', installed: false, installUrl: 'https://example.com/install' }),
  ]);
  await expect(catalog.add('missing-fixture')).rejects.toThrow('Install');
  await catalog.add('external-fixture');
  expect(added).toEqual([expect.objectContaining({ command: '/fixture/external-fixture', args: ['--acp'] })]);
  await catalog.add('native-fixture');
  expect((await catalog.list()).providers.map((provider) => provider.added)).toEqual([true, true, false]);
});
