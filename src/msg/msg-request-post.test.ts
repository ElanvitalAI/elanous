import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from './msg-store.js';

const envelope = { from: 'JUD', to: 'OP', body: 'isolated synthetic request', intent: 'request' as const };
test('persistent request ID: retry after close, payload conflict, distinct keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'request-post-')); const path = join(dir, 'messages.db');
  try {
    let store = new MsgStore(path);
    const first = store.postIdempotent('task:1', envelope); store.close();
    store = new MsgStore(path);
    expect(store.postIdempotent('task:1', envelope).id).toBe(first.id);
    expect(() => store.postIdempotent('task:1', { ...envelope, body: 'changed' })).toThrow('payload conflict');
    expect(store.postIdempotent('task:2', envelope).id).not.toBe(first.id);
    expect((store.db.query('SELECT count(*) AS n FROM msg_messages').get() as {n: number}).n).toBe(2);
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a request-key insert failure rolls back the message', () => {
  const store = new MsgStore(':memory:');
  try {
    store.db.exec("CREATE TRIGGER reject_request BEFORE INSERT ON msg_request_posts BEGIN SELECT RAISE(ABORT, 'injected failure'); END");
    expect(() => store.postIdempotent('rollback:1', envelope)).toThrow('injected failure');
    expect(store.db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 0 });
    store.db.exec('DROP TRIGGER reject_request');
    const posted = store.postIdempotent('rollback:1', envelope);
    expect(posted.id).toBe(1); // First committed message in the empty, rolled-back database.
    expect(store.db.query('SELECT request_id, message_id FROM msg_request_posts').all()).toEqual([{ request_id: 'rollback:1', message_id: posted.id }]);
    expect(store.db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 1 });
  } finally { store.close(); }
});

test('caller crash immediately after commit is recoverable on restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'request-crash-')); const path = join(dir, 'messages.db');
  try {
    const script = join(dir, 'crash.ts');
    writeFileSync(script, `import { MsgStore } from ${JSON.stringify(join(import.meta.dir, 'msg-store.ts'))};\nconst s = new MsgStore(process.argv[2]); s.postIdempotent('crash:1', ${JSON.stringify(envelope)}); process.exit(73);`);
    const child = Bun.spawn([process.execPath, script, path], { stdout: 'pipe', stderr: 'pipe' });
    expect(await child.exited).toBe(73);
    const store = new MsgStore(path);
    try {
      const row = store.postIdempotent('crash:1', envelope);
      expect(row.id).toBe(1); // The crashed child committed the first message in a fresh database.
      expect(row.deduped).toBe(true);
      expect(store.db.query('SELECT request_id, message_id FROM msg_request_posts').all()).toEqual([{ request_id: 'crash:1', message_id: row.id }]);
      expect(store.db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 1 });
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60000);

test('two processes race the same request ID and both return the same committed row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'request-race-')); const path = join(dir, 'messages.db');
  try {
    new MsgStore(path).close();
    const script = join(dir, 'post.ts');
    writeFileSync(script, `import { MsgStore } from ${JSON.stringify(join(import.meta.dir, 'msg-store.ts'))};\nconst s = new MsgStore(process.argv[2]); while (Date.now() < Number(process.argv[3])) await Bun.sleep(1); console.log(s.postIdempotent('race:1', ${JSON.stringify(envelope)}).id); s.close();`);
    const start = String(Date.now() + 1500);
    const run = () => Bun.spawn([process.execPath, script, path, start], { stdout: 'pipe', stderr: 'pipe' });
    const a = run(), b = run();
    const [outA, outB, errA, errB, rcA, rcB] = await Promise.all([new Response(a.stdout).text(), new Response(b.stdout).text(), new Response(a.stderr).text(), new Response(b.stderr).text(), a.exited, b.exited]);
    expect([rcA, rcB, errA, errB]).toEqual([0, 0, '', '']);
    expect(outA.trim()).toBe(outB.trim());
    const db = new Database(path, { readonly: true });
    expect(db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 1 });
    expect(db.query('SELECT count(*) AS n FROM msg_request_posts').get()).toEqual({ n: 1 }); db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60000);
