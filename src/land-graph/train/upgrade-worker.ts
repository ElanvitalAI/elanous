// A version without this entry cannot accidentally take over intake on rollback.
import { resolve } from 'node:path';

if (!process.send) throw new Error('land train worker requires supervisor IPC');
process.env.ELANOUS_LAND_TRAIN_WORKER = '1';
const cli = resolve(import.meta.dir, '../../../bin/elanous.mjs');
process.argv[1] = cli;
await import(cli);
