import type { Command } from 'commander';
import { stripVTControlCharacters } from 'node:util';
import type { ProviderCatalogResult } from '../acp/provider-catalog-contract.js';

interface ProviderCatalogCliDeps {
  catalog?: {
    list(): Promise<ProviderCatalogResult>;
    add(id: string): Promise<void>;
  };
  write?: (line: string) => void;
  writeError?: (line: string) => void;
  setExitCode?: (code: number) => void;
}

const terminalText = (text: string) => stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}]/gu, ' ');

export function registerAcpProviderCatalogCommands(acp: Command, deps: ProviderCatalogCliDeps = {}): void {
  const catalog = acp.command('provider-catalog').description('Browse and add native and ACP providers');
  const getCatalog = async () => deps.catalog ??
    (await import('../acp/provider-catalog-live.js')).createLiveProviderCatalog();
  const write = deps.write ?? ((line: string) => console.log(line));
  const writeError = deps.writeError ?? ((line: string) => console.error(line));
  const fail = (error: unknown) => {
    writeError(terminalText(error instanceof Error ? error.message : String(error)));
    (deps.setExitCode ?? ((code: number) => { process.exitCode = code; }))(1);
  };

  catalog.option('--json', 'Output the catalog as JSON').action(async (options: { json?: boolean }) => {
    try {
      const result = await (await getCatalog()).list();
      if (options.json) {
        write(JSON.stringify(result));
        return;
      }
      if (result.registryUnavailable) writeError('The ACP Registry is unavailable. Showing local providers.');
      for (const provider of result.providers) {
        const status = provider.installed ? (provider.added ? 'Added' : 'Ready to add') : 'Install required';
        write(terminalText(`${provider.name} (${provider.id}) · ${provider.kind === 'acp' ? 'ACP' : 'Native'} · ${status}`));
        if (!provider.installed) {
          if (provider.packageName) write(terminalText(`  Package: ${provider.packageName}`));
          if (provider.installUrl) write(terminalText(`  Installation: ${provider.installUrl}`));
        }
      }
      if (result.providers.some((provider) => provider.installed && !provider.added)) {
        write('Add a provider with eln acp provider-catalog add <id>.');
      }
    } catch (error) {
      fail(error);
    }
  });

  catalog.command('add <id>').description('Add an installed provider by ID').action(async (id: string) => {
    try {
      await (await getCatalog()).add(id);
      write(terminalText(`Added ${id}. Sign in with the provider, then verify the connection with eln acp test --backend ${id}.`));
    } catch (error) {
      fail(error);
    }
  });
}
