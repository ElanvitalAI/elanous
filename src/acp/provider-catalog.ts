import { ACP_BACKEND_ALIASES, type AcpBackendSpec } from './backend-registry.js';
import type { ProviderCatalogDependencies, ProviderCatalogEntry, ProviderCatalogResult } from './provider-catalog-contract.js';

import { providerCatalogId } from './provider-catalog-store.js';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value).protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

function parseRegistry(data: unknown) {
  const agents = object(data).agents;
  if (!Array.isArray(agents)) throw new Error('Invalid ACP registry response.');
  return agents.flatMap((raw: unknown) => {
    const { id, name, website, repository, distribution } = object(raw);
    if (typeof id !== 'string' || !providerCatalogId.test(id) || Object.hasOwn(ACP_BACKEND_ALIASES, id)
      || typeof name !== 'string' || !name.trim()) return [];
    const formats = object(distribution);
    const npm = object(formats.npx);
    const python = object(formats.uvx);
    const packageName = typeof npm.package === 'string' ? npm.package : undefined;
    const pythonPackage = typeof python.package === 'string' ? python.package : undefined;
    const py = pythonPackage?.match(/^([a-zA-Z0-9][a-zA-Z0-9._-]*)(?:(?:==|@)[a-zA-Z0-9.+-]+)?$/);
    const pkg = packageName?.match(/^((?:@[a-z0-9._-]+\/)?([a-z0-9][a-z0-9._-]*))(?:@([a-zA-Z0-9.+-]+))?$/);
    const os = process.platform === 'win32' ? 'windows' : process.platform;
    const platform = `${os}-${{ arm64: 'aarch64', x64: 'x86_64' }[process.arch as 'arm64' | 'x64']}`;
    const binary = object(object(formats.binary)[platform]);
    const binaryName = typeof binary.cmd === 'string' ? binary.cmd.split(/[\\/]/).at(-1) ?? '' : '';
    const hasBinary = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(binaryName);
    const args = (hasBinary ? binary.args : pkg ? npm.args : python.args) ?? [];
    const command = hasBinary ? binaryName : pkg?.[2] ?? py?.[1];
    const spec: AcpBackendSpec | undefined = command && Array.isArray(args)
      && args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))
      ? { id, label: name, command, args, npmPackage: pkg?.[1] ?? '', npmVersion: pkg?.[3] ?? '' }
      : undefined;
    const installUrl = httpsUrl(website) ?? httpsUrl(repository) ?? httpsUrl(binary.archive);
    return [{ id, name, spec, installUrl, packageName: pkg ? packageName : py ? pythonPackage : undefined }];
  });
}

export function createProviderCatalog(deps: ProviderCatalogDependencies) {
  async function readRegistry() {
    try {
      return parseRegistry(await deps.registry());
    } catch {
      return null;
    }
  }

  function localEntry(spec: AcpBackendSpec, added: boolean): ProviderCatalogEntry {
    return {
      id: spec.id, name: spec.label, kind: spec.transport === 'codex-app-server' ? 'native' : 'acp',
      installed: !spec.unsupportedReason && !!deps.resolveExecutable(spec), added,
      ...(spec.npmPackage ? { packageName: spec.npmPackage } : {}),
    };
  }

  return {
    async list(): Promise<ProviderCatalogResult> {
      const registry = await readRegistry();
      const providers = new Map<string, ProviderCatalogEntry>();
      const saved = deps.readAdded();
      const added = new Set(saved.map((spec) => spec.id));
      for (const spec of [...deps.builtins, ...saved]) {
        if (!providers.has(spec.id)) providers.set(spec.id, localEntry(spec, added.has(spec.id)));
      }
      for (const entry of registry ?? []) {
        const { id, name, spec, installUrl, packageName } = entry;
        if (providers.has(id)) continue;
        providers.set(id, {
          id, name, kind: 'acp', added: false, installed: !!spec && !!deps.resolveExecutable(spec),
          ...(installUrl ? { installUrl } : {}),
          ...(packageName ? { packageName } : {}),
        });
      }
      return { providers: [...providers.values()], registryUnavailable: registry === null };
    },

    async add(id: string): Promise<void> {
      if (!providerCatalogId.test(id)) throw new Error('Invalid provider ID.');
      if (deps.readAdded().some((spec) => spec.id === id)) return;
      let spec = deps.builtins.find((candidate) => candidate.id === id);
      if (!spec) {
        const registry = await readRegistry();
        if (!registry) throw new Error('The ACP registry is unavailable. Try again.');
        const entry = registry.find((candidate) => candidate.id === id);
        if (!entry) throw new Error('Unknown provider.');
        spec = entry.spec;
      }
      if (spec?.unsupportedReason) throw new Error('This provider is unsupported.');
      const command = spec && deps.resolveExecutable(spec);
      if (!spec || !command) throw new Error('Install the provider on the daemon host first.');
      await deps.save({ ...spec, command });
    },
  };
}
