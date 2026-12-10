import { join } from 'node:path';
import type { Command } from 'commander';
import { debug } from '../debug/log.js';
import { assertHeadquartersLedgerWrite } from '../harness/ledger-write-guard.js';
import { effectiveInstanceRoot, releaseLedgerRoot } from '../instance/resolve.js';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { getUserConfig } from '../user-config/reader.js';
import { hqCliWriteAllowed, hqLocalHostName, type HqDeps } from '../hq/hq.js';
import { fileLeaseStore } from '../hq/lease.js';
import { isIsolatedLedgerWriteRoot } from '../hq/ledger-write-target.js';

export interface ReleaseChecklistWriteGuardOptions {
  readonly hq?: HqDeps;
  readonly ledgerRoot?: string;
}

export function mayWriteReleaseChecklist(
  cmd: Command,
  options: ReleaseChecklistWriteGuardOptions = {},
): boolean {
  const command = 'release checklist ' + cmd.name();
  const ledgerRoot = options.ledgerRoot ?? releaseLedgerRoot();
  if (!options.hq && isIsolatedLedgerWriteRoot(ledgerRoot)) {
    try {
      debug.log('hq.fence', 'skipped-isolated', { root: ledgerRoot, command });
    } catch {
      /* fail-soft */
    }
    return true;
  }
  const override = Boolean(cmd.optsWithGlobals().hqOverride);
  const configOverride = getElanousConfigDirOverride();
  const config = configOverride ? getUserConfig() : undefined;
  const deps: HqDeps = options.hq ?? (
    configOverride && !config?.hq?.arbiter
      ? {
          store: fileLeaseStore(join(effectiveInstanceRoot(), 'hq', 'lease.json')),
          seenPath: join(effectiveInstanceRoot(), 'hq', 'seen-generation'),
          localPath: join(effectiveInstanceRoot(), 'hq', 'local.json'),
        }
      : {}
  );
  if (hqCliWriteAllowed(command, override, deps)) return true;
  const host = hqLocalHostName(deps);
  try {
    assertHeadquartersLedgerWrite(host, null);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
  return false;
}
