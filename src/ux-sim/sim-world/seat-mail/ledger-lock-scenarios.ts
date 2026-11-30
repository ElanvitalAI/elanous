// MSG-LEDGER-LOCK-CONTENTION sim scene (CEO 11-30 13:5x «처방 추천대로») — «쓰기 폭주 중 루프 대기열 읽기 성공».
// Live: messages.db in the rollback journal · ~40 connections · 11-30 04Z 827 «database is locked» rows · the COS steward
// lost its OP/COS queue reads from 04:23Z. The scene starts the universe ledger in that old mode, opens it once as a writer
// (the switch), then real Bun writer processes flood it with posts ⊕ receipts while this scene plays the steward loop:
// every tick reads both queues read-only. Seeded: writer count and posts per writer vary by seed. Expected values are
// literals computed from the scene's own numbers — never product constants.
import { Database } from 'bun:sqlite';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore, openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
// Scale model of the live failure (multi-second scans of a 310 MB file vs a 5 s busy wait): the steward holds its read
// snapshot SCAN_MS per queue while writers wait at most WRITER_BUSY_MS. In the rollback journal the writers fail.
const SCAN_MS = 150; // not-policy: sim scene scale model (snapshot hold), not an operating knob
const WRITER_BUSY_MS = 100; // not-policy: sim scene scale model (writer busy wait), not an operating knob
const STORE_MODULE = JSON.stringify(join(import.meta.dir, '..', '..', '..', 'msg', 'msg-store.js'));

/** MLK1 · write flood (N writer processes) while the steward loop reads SIM-OP/SIM-COS — zero failed reads, every post lands. */
const mlk1: SimWorldScenario = {
  id: 'MLK1',
  title: 'write flood from writer processes while the steward loop reads its queues → every read succeeds, every post lands',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'messages.db');
    const writers = 3 + Math.floor(ctx.random() * 4);        // 3..6 writer processes
    const perWriter = 20 + Math.floor(ctx.random() * 21);    // 20..40 posts each
    // The live ledger's old mode: a rollback-journal file with one row in it.
    const seed = new MsgStore(path);
    seed.post({ from: 'SIM-HQ', to: 'SIM-COS', body: 'before the flood' });
    seed.close();
    const raw = new Database(path);
    const before = (raw.query('PRAGMA journal_mode = DELETE').get() as { journal_mode: string }).journal_mode;
    raw.close();
    for (const side of ['-wal', '-shm']) rmSync(`${path}${side}`, { force: true });   // never-WAL on disk, like the live file
    new MsgStore(path).close();   // the next writable open (any seat · any loop) switches the file
    const mode = (() => { const db = new Database(path, { readonly: true }); try { return (db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode; } finally { db.close(); } })();
    const script = (n: number) => `
      import { MsgStore } from ${STORE_MODULE};
      const store = new MsgStore(${JSON.stringify(path)}, { busyTimeoutMs: ${WRITER_BUSY_MS} });
      let failed = 0;
      for (let k = 0; k < ${perWriter}; k++) {
        try {
          const m = store.post({ from: 'SIM-HAND-${n}', to: k % 2 === 0 ? 'SIM-COS' : 'SIM-OP', body: 'flood ${n}-' + k });
          if (k % 3 === 0) store.recordReceipt({ messageId: m.id, recipient: m.to, state: 'delivered', source: 'tui-queue' });
        } catch (e) { failed++; console.error(String(e)); }
      }
      store.close();
      console.log(String(failed));
    `;
    const children = Array.from({ length: writers }, (_, n) => Bun.spawn([process.execPath, '-e', script(n)], {
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe',
    }));
    const exited = Promise.all(children.map(async (child) => ({
      code: await child.exited,
      stdout: (await new Response(child.stdout as ReadableStream).text()).trim(),
      stderr: (await new Response(child.stderr as ReadableStream).text()).trim(),
    })));
    let finished = false;
    void exited.then(() => { finished = true; });
    let ticks = 0;
    const readErrors: string[] = [];
    const deadline = Date.now() + 45_000;
    try {
      while (!finished && Date.now() < deadline) {
        // One steward tick: open read-only, read both queues on one snapshot held for a slow scan, close.
        try {
          const store = openMsgStoreReadOnly(path);
          try {
            store.db.exec('BEGIN');
            try { for (const seat of ['SIM-OP', 'SIM-COS']) { store.list(seat, 0, 200); Bun.sleepSync(SCAN_MS); store.unreadCount(seat); } }
            finally { store.db.exec('COMMIT'); }
          } finally { store.close(); }
          ticks++;
        } catch (e) { readErrors.push(e instanceof Error ? e.message : String(e)); }
        await Bun.sleep(1);
      }
    } finally { if (!finished) for (const child of children) { try { child.kill(); } catch { /* gone */ } } }
    const results = await exited;
    const landed = (() => {
      const db = new Database(path, { readonly: true });
      try { return (db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE sender LIKE 'SIM-HAND-%'").get() as { n: number }).n; } finally { db.close(); }
    })();
    const after = existsSync(path) ? (() => { const s = openMsgStoreReadOnly(path); try { return s.list('SIM-COS', 0, 1)[0]?.body ?? null; } finally { s.close(); } })() : null;
    ctx.recorder.event('mlk1', { writers, perWriter, before, mode, ticks, readErrors: readErrors.slice(0, 3), landed, results: results.map((r) => [r.code, r.stdout]) });
    const writersOk = results.every((r) => r.code === 0 && r.stdout === '0');
    if (before === 'delete' && mode === 'wal' && writersOk && readErrors.length === 0 && ticks > 0 && landed === writers * perWriter && after === 'before the flood') return { ok: true };
    return fail('reads or posts failed under the write flood', JSON.stringify({ before, mode, ticks, readErrors: readErrors.slice(0, 3), landed, want: writers * perWriter, after,
      writers: results.map((r) => ({ code: r.code, stdout: r.stdout, stderr: r.stderr.slice(0, 200) })) }));
  },
};

export const ledgerLockScenarios: readonly SimWorldScenario[] = [mlk1];
