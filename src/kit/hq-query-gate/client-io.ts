import { parentPort } from 'node:worker_threads';
import { queryHub } from './client.js';

parentPort!.on('message', async ({ req, port, done }) => {
  try { port.postMessage(await queryHub(req)); }
  finally { port.close(); Atomics.store(done, 0, 1); Atomics.notify(done, 0); }
});
