import { join } from 'node:path';
import { growOnePageApp } from '../../../app-card/grow.js';
import type { AppCard } from '../../../app-card/card.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createObjectStore } from '../../../storage/object-store.js';

const [root, slug, origin] = process.argv.slice(2);
if (!root || !slug || !origin) throw new Error('missing worker arguments');
const appsDir = join(root, 'apps');
const host = loadNexusAppHost(appsDir, undefined, { dir: join(root, 'auth'), databaseDirectory: join(root, 'databases'), key: 'simulation-signing-key-01234567890123456789' }).appHost;
const lifecycle = createAppLifecycleStore(join(root, 'worker-lifecycle.sqlite'));
const simulations = createAppSimulationStore(join(root, 'worker-simulations.sqlite'));
const thumbnails = createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' });
try {
  const result = await growOnePageApp({ app: { id: `page:${slug}` } as AppCard, sentence: 'Store bookings', confirmGrow: true, commitOrigin: origin }, {
    root, appsDir, host, lifecycles: () => lifecycle.snapshots(), lifecycleStore: () => lifecycle, simulations: () => simulations,
    thumbnails, versions: () => createAppVersionStore({ databasePath: join(root, 'worker-versions.sqlite'), lifecycle, simulations, thumbnails }),
  });
  process.stdout.write(result.status);
} catch (error) {
  process.stderr.write(String(error));
  process.exitCode = 1;
} finally {
  host.close(); lifecycle.close(); simulations.close();
}
