import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import type { AcpBackendSpec } from './backend-registry.js';
import type { ProviderCatalogDependencies } from './provider-catalog-contract.js';

export const providerCatalogId = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export function createProviderCatalogStore(stateRoot = elanousStateRoot()): Pick<ProviderCatalogDependencies, 'readAdded' | 'save'> {
  const dir = join(stateRoot, 'acp-provider-catalog');
  return {
    readAdded() {
      let files: string[];
      try {
        files = readdirSync(dir).sort();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
      return files.flatMap((file) => {
        const id = file.slice(0, -5);
        if (!file.endsWith('.json') || !providerCatalogId.test(id)) return [];
        try {
          const spec = JSON.parse(readFileSync(join(dir, file), 'utf8')) as AcpBackendSpec;
          if (spec.id !== id || typeof spec.label !== 'string' || !isAbsolute(spec.command)
            || !Array.isArray(spec.args) || !spec.args.every((arg) => typeof arg === 'string')) return [];
          const { command, label, args, npmPackage, npmVersion } = spec;
          return [{ id, command, label, args, npmPackage, npmVersion }];
        } catch {
          return [];
        }
      });
    },
    async save(spec) {
      if (!providerCatalogId.test(spec.id) || !isAbsolute(spec.command)) throw new Error('Invalid ACP provider registration.');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `.${randomUUID()}.tmp`);
      try {
        await writeFile(tmp, JSON.stringify(spec), { mode: 0o600, flag: 'wx' });
        await rename(tmp, join(dir, `${spec.id}.json`));
      } finally {
        await rm(tmp, { force: true });
      }
    },
  };
}
