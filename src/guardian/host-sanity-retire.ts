// A host retirement has its own process so synchronous provider work cannot stop the sanity report.
import { fencedRetirement, retireSpot } from './host-sanity.js';
import { startedHere } from '../version/node-script.js';

if (startedHere(import.meta)) {
  const [dir, key, host, provider, instance] = process.argv.slice(2);
  if (!dir || !key || !host || !provider || !instance) throw Error('Incomplete retirement request');
  await fencedRetirement(dir, key, host, provider, instance, retireSpot);
}
