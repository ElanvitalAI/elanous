// A version without this entry cannot accidentally take over intake on rollback.
import { resolve } from 'node:path';
import { needsCliWatchdog, runCliWatchdog } from '../../cli/cli-shutdown.js';

if (!process.send) throw new Error('land train worker requires supervisor IPC');
if (needsCliWatchdog(process.argv.slice(2))) {
  await runCliWatchdog({ relayIpc: true });
} else {
  process.env.ELANOUS_LAND_TRAIN_WORKER = '1';
  const cli = resolve(import.meta.dir, '../../../bin/elanous.mjs');
  process.argv[1] = cli;
  await import(cli);
}
