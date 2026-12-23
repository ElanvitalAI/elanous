// Child fixture: stop at a deterministic boundary around the official enrollment function.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { enrollDevice } from '../../../kit/compute-grant/worker-device.js';

if (import.meta.main) {
  const [root, boundary] = process.argv.slice(2);
  if (!root || !['before', 'after'].includes(boundary!)) throw Error('Invalid crash fixture boundary');
  setTestStateRoot(root);
  const { host, publicKey } = JSON.parse(readFileSync(join(root, 'input.json'), 'utf8')) as { host: string; publicKey: string };
  const store = new GrantStore(join(root, 'compute-grant', 'grants.db'));
  if (boundary === 'after') enrollDevice(store.db, loadGrantPolicy().spot!, host, publicKey);
  process.stdout.write('boundary\n');
  await Bun.stdin.text(); // Parent owns this exact process and kills it before closing stdin.
  store.close();
}
