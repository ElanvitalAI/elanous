// CONDUCTOR-LENDS-A-CHUNK — the node script of `fleet-conductor-lend`. It is not a command of graph-nodes.ts: the desktop app shares that file,
// and a bundler takes everything a file can import, so the grid would ship in every customer's app (12-24 · DESKTOP-CARRIES-NO-GRID).
import { existsSync, readFileSync } from 'node:fs';
import { startedHere } from '../../version/node-script.js';
import { liveDeps } from './graph-nodes.js';
import { lendLoop } from './lend-chunk.js';
import { liveLend } from './lend-chunk-live.js';

if (startedHere(import.meta)) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Parameters<typeof liveDeps>[0] : {};
    if (process.argv[2] !== 'lend') throw new Error(`unknown command: ${process.argv[2] ?? ''}`);
    console.log(JSON.stringify(await lendLoop(() => liveDeps(ctx), liveLend(() => liveDeps(ctx)))));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
})();
