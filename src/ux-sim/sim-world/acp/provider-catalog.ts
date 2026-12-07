import { join } from 'node:path';
import type { AcpBackendSpec } from '../../../acp/backend-registry.js';
import { createProviderCatalogStore } from '../../../acp/provider-catalog-store.js';
import { createProviderCatalog } from '../../../acp/provider-catalog.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'ACP-PROVIDER-CATALOG';
const native: AcpBackendSpec = {
  id: 'native-fixture',
  label: 'Native fixture',
  command: 'native-fixture',
  args: [],
  transport: 'codex-app-server',
  npmPackage: '',
  npmVersion: '',
};
const registryAgent = {
  id: 'registry-fixture',
  name: 'Registry fixture',
  website: 'https://example.com/install',
  distribution: { npx: { package: 'registry-fixture@1.0.0', args: ['--acp'] } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Open + Provider, follow install guidance, and keep the added ACP provider during a registry outage',
  async run({ recorder, universeRoot }) {
    const installedPath = join(universeRoot, registryAgent.id);
    let installed = false;
    let online = true;
    const openCatalog = () => createProviderCatalog({
      ...createProviderCatalogStore(universeRoot),
      builtins: [native],
      registry: async () => {
        if (!online) throw new Error('Synthetic registry outage');
        return { agents: [registryAgent] };
      },
      resolveExecutable: spec => spec.id === native.id || (installed && spec.id === registryAgent.id)
        ? join(universeRoot, spec.id) : undefined,
    });

    recorder.step('click-add-provider');
    const catalog = openCatalog();
    const initial = await catalog.list();
    recorder.event('provider-catalog.opened', {
      providers: initial.providers.map(({ id, kind, installed, added }) => ({ id, kind, installed, added })),
    });
    const nativeRow = initial.providers.find(row => row.id === native.id);
    const registryRow = initial.providers.find(row => row.id === registryAgent.id);
    const unified = !initial.registryUnavailable && nativeRow?.kind === 'native' &&
      nativeRow.installed && registryRow?.kind === 'acp' && !registryRow.installed && !registryRow.added;
    const guidance = registryRow?.installUrl === registryAgent.website &&
      registryRow.packageName === registryAgent.distribution.npx.package;

    recorder.step('attempt-add-before-install');
    let refused = false;
    try {
      await catalog.add(registryAgent.id);
    } catch (error) {
      refused = error instanceof Error && /install/i.test(error.message);
    }
    const store = createProviderCatalogStore(universeRoot);
    const savedBeforeInstall = store.readAdded().length;
    const guarded = refused && savedBeforeInstall === 0;
    recorder.event('provider-catalog.install-required', { id: registryAgent.id, guidance, refused, savedBeforeInstall });

    recorder.step('install-and-retry');
    installed = true;
    const refreshed = await catalog.list();
    const available = refreshed.providers.some(row => row.id === registryAgent.id && row.installed && !row.added);
    await catalog.add(registryAgent.id);
    const spec = store.readAdded().find(spec => spec.id === registryAgent.id);
    const registered = spec?.command === installedPath && spec.args.length === 1 && spec.args[0] === '--acp';
    recorder.event('provider-catalog.added', { id: registryAgent.id, available, registered });

    recorder.step('reopen-offline');
    online = false;
    const reopened = await openCatalog().list();
    const survivesOutage = reopened.registryUnavailable &&
      reopened.providers.some(row => row.id === registryAgent.id && row.added && row.installed);
    recorder.event('provider-catalog.reopened', { registryUnavailable: reopened.registryUnavailable, survivesOutage });

    const checks = { unified, guidance, guarded, available, registered, survivesOutage };
    const pass = Object.values(checks).every(Boolean);
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, ...checks });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}];
