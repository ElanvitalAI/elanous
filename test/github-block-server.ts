// The thread that stands in for GitHub while tests run (see github-block.ts). A thread of its own answers even while a test sits in spawnSync.
declare const self: { onmessage: ((e: { data: { socket: string; hits: SharedArrayBuffer; log: string } }) => void) | null; postMessage(m: unknown): void };
import { appendFileSync } from 'node:fs';

self.onmessage = ({ data }) => {
  const hits = new Int32Array(data.hits);
  Bun.serve({
    unix: data.socket,
    fetch(req) {
      appendFileSync(data.log, `${req.method} ${new URL(req.url).pathname}\n`);
      Atomics.add(hits, 0, 1);
      return Response.json({ message: 'a test called GitHub (test/github-block.ts)' }, { status: 403 });
    },
  });
  Atomics.store(hits, 1, 1); Atomics.notify(hits, 1);
};
