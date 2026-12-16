import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createMemberStore } from './member-store.js';

const [path, token, ready, go, attempting, committed, eventLog, nowMsArg] = process.argv.slice(2);
if (!path || !token || !ready || !go || !attempting) throw new Error('missing fake deletion probe argument');
const frozenNow = nowMsArg === undefined || nowMsArg === '' ? undefined : Number(nowMsArg);
if (frozenNow !== undefined && !Number.isFinite(frozenNow)) throw new Error('deletion probe clock is not a finite millisecond instant');
const store = createMemberStore(frozenNow === undefined ? { path } : { path, now: () => frozenNow });
try {
  writeFileSync(ready, 'ready');
  const deadline = Date.now() + 3_000;
  while (!existsSync(go) && Date.now() < deadline)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  if (!existsSync(go)) throw new Error('deletion release did not arrive');
  if (eventLog) appendFileSync(eventLog, `delete-attempt\n`);
  writeFileSync(attempting, 'attempting-delete');
  const deleted = store.requestDeletion(token);
  if (deleted) {
    if (eventLog) appendFileSync(eventLog, `delete-committed\n`);
    if (committed) {
      writeFileSync(committed, JSON.stringify({
        committed: true,
        deleted,
        atNs: process.hrtime.bigint().toString(),
      }));
    }
  }
  process.stdout.write(JSON.stringify({ deleted }));
  if (!deleted) process.exitCode = 1;
} finally { store.close(); }
