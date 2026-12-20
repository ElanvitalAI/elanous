// REMOTE-SEAT-MAIL-HQ sim (0.4.4 P0 · 12-03 gcp3 UX pilot FAIL) — a remote hand keeps HQ as its one mail ledger.
//   S1 a mail posted on HQ reaches the remote hand's TUI queue within seconds (HQ seat bell → nexus stream → watcher) — no poll
//      tick is fired (the watcher's timer is injected and never runs)
//   S2 the hand's receipts land on HQ's ledger · its MsgPost reply lands on HQ · the remote host's own ledger gets 0 rows
//   S3 HQ down (stream server stopped · ssh refused) → the reply waits in the outbox · the banner says «HQ mail offline» ·
//      nothing is written to the remote ledger
//   S4 HQ back → the stream reconnects · the outbox replays (the reply is on HQ · outbox 0 · banner gone)
// Real: HQ ledger (MsgStore in a temp dir) and its seat bell · the stream server over a real Bun.serve socket · the ssh door
// (runHqToolDoor) behind callHqTool · the TUI queue and seat-mail watcher · the REPL MsgPost door. Fake: only the ssh hop.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { seatBellDir } from '../../msg/seat-bell.js';
import { createNextTuiQueue } from '../../tui/core/queue.js';
import { createSeatMailArrivalWatcher } from '../../tui/seat-mail-arrival.js';
import { createLedgerReceiptWriter, readSeatMailMessagesForSeat } from '../../tui/seat-message-receipts.js';
import { dispatchReplMessageTool } from '../../repl/ops-msg-bridge.js';
import { callHqTool, formatHqDoorAnswer, type HqDoorRun } from './hq-ledger.js';
import { runHqToolDoor } from './hq-tool-door.js';
import { createHqMailClient, fileOutbox } from './hq-mail-client.js';
import { createHqMailStreamServer, createSharedBellHub } from './hq-mail-stream.js';
import type { HqMailPolicy } from './hq-mail-policy.js';

const roots: string[] = [];
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* best effort */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, limitMs: number): Promise<number | null> {
  const started = Date.now();
  while (!check()) { if (Date.now() - started > limitMs) return null; await sleep(10); }
  return Date.now() - started;
}

// Fast numbers for the sim (the live ones are hq-mail.yaml's).
const SIM_POLICY: HqMailPolicy = {
  holderTtlSeconds: 1, holderAskMinMs: 50,
  keepaliveMs: 200, silenceMs: 1_000, bellDebounceMs: 20, reconnectInitialMs: 50, reconnectMaxMs: 200,
  connectTimeoutMs: 1_000, offlineReadMs: 150, writeBatchMs: 20, outboxMaxItems: 100, trappedReplayMaxAgeMs: 3_600_000,
};

test('S1–S4: HQ mail reaches a remote hand in seconds · its replies land on HQ · HQ down → outbox ⊕ banner → replay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-mail-sim-'));
  roots.push(root);
  const seat = 'HAND-33';
  // HQ: its ledger and bell.
  mkdirSync(join(root, 'hq', 'msg'), { recursive: true });
  const hqPath = join(root, 'hq', 'msg', 'messages.db');
  const hq = new MsgStore(hqPath);
  cleanups.push(() => hq.close());
  // The remote host's own ledger (the bug wrote here).
  mkdirSync(join(root, 'remote', 'msg'), { recursive: true });
  const remotePath = join(root, 'remote', 'msg', 'messages.db');
  const remote = new MsgStore(remotePath);
  cleanups.push(() => remote.close());

  // HQ nexus stream over a real socket.
  const hub = createSharedBellHub(seatBellDir(hqPath));
  const streamServer = createHqMailStreamServer({
    read: (s) => readSeatMailMessagesForSeat(s, 0, { msgPath: hqPath }),
    watchBell: (s, onRing) => hub.subscribe(s, onRing),
    policy: () => SIM_POLICY,
  });
  let server: ReturnType<typeof Bun.serve> | null = null;
  const serve = () => Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => streamServer.handle(req) });
  server = serve();
  cleanups.push(() => server?.stop(true));
  let base: string | null = `http://127.0.0.1:${server.port}`;

  // The ssh hop: the HQ door in process under the wrapper's env · down = ssh refused (exit 255, connect phase).
  let hqUp = true;
  const hqRuntimes = [{ id: 'msg_post', spec: {} as never, async run(req: { from: string; to: string; body: string }) { return { message: hq.post({ from: req.from, to: req.to, body: req.body }) }; } }];
  const hop: HqDoorRun = async (argv) => {
    if (!hqUp) return { status: 255, stdout: '', stderr: 'ssh: connect to host gcp1 port 22: Connection refused' };
    const i = argv.indexOf('hq-tool');
    const runtime = argv[i + 1]!;
    const b64 = argv[argv.indexOf('--args-b64') + 1]!;
    const rid = argv.includes('--request-id') ? argv[argv.indexOf('--request-id') + 1] : undefined;
    const { answer, exit } = await runHqToolDoor(runtime, { argsB64: b64, surface: 'tui', ...(rid ? { requestId: rid } : {}) }, {
      env: { ELANOUS_REMOTE_HOST: 'gcp3', ELANOUS_TRACK: seat },
      runtimes: () => hqRuntimes,
      requestsDir: join(root, 'hq', 'requests'),
      seatMail: { read: (s, after) => readSeatMailMessagesForSeat(s, after, { msgPath: hqPath }), writer: () => createLedgerReceiptWriter(hqPath) },
    });
    return { status: exit, stdout: formatHqDoorAnswer(answer), stderr: '' };
  };
  const hqEln = `/sim/seats/${seat}/.hq-bin/eln`;
  const door = (id: string, args: unknown) => callHqTool(hqEln, id, args, { surface: 'tui' }, { run: hop, log: () => {} });

  // The remote TUI: HQ mail client ⊕ the real watcher ⊕ the real queue.
  const client = createHqMailClient({
    seat, door, resolveBase: async () => base, policy: () => SIM_POLICY,
    outbox: fileOutbox(join(root, 'remote', 'outbox', `${seat}.jsonl`)),
  });
  client.start();
  cleanups.push(() => client.stop());
  const queue = createNextTuiQueue({ log: () => {} });
  const cwd = join(root, 'remote', 'seats', seat);
  mkdirSync(cwd, { recursive: true });
  const watcher = createSeatMailArrivalWatcher(cwd, queue, {
    messages: { read: (_c, after) => client.read(after), receipts: client.receipts },
    bell: { dir: join(root, 'remote', 'bell'), seat, watch: (_d, onEvent, _e, files) => ({ close: client.onInbox(() => onEvent(files[0] ?? null)) }) },
    timer: { set: () => 1, clear: () => {} }, // the poll tick never fires: delivery is the bell (stream) alone
    log: () => {}, onReadError: () => {},
  });
  watcher.start();
  cleanups.push(() => watcher.stop());
  expect(await until(() => client.status().link === 'online', 3_000)).not.toBeNull();

  // S1 — OP posts on HQ; the hand's queue has it within seconds. The first delivery loads the notice path's modules (cold
  // start · seconds on a loaded host), so a warm-up mail goes first and the bound is measured on the second.
  const mailIds = () => (queue.logicalItems ?? queue.items).filter((it) => it.source === 'seat-mail').map((it) => it.msgId);
  const warm = hq.post({ from: 'COS', to: seat, body: 'warm-up' });
  expect(await until(() => mailIds().includes(warm.id), 15_000)).not.toBeNull();
  const assign = hq.post({ from: 'OP', to: seat, body: 'HAND-33: cell DESKTOP-MY-APP-RUN 맡아 주세요' });
  const ms = await until(() => mailIds().includes(assign.id), 3_000);
  expect(ms).not.toBeNull();
  expect(ms!).toBeLessThan(3_000);

  // S2 — the delivered receipt is on HQ; the reply lands on HQ; the remote ledger stays empty.
  const receiptOnHq = () => (hq.db.query('SELECT state FROM msg_receipts WHERE message_id = ? AND recipient = ?').all(assign.id, seat) as Array<{ state: string }>).map((r) => r.state);
  expect(await until(() => receiptOnHq().includes('delivered'), 3_000)).not.toBeNull();
  const hqDeps = { hqEln: () => hqEln, call: (_h: string, id: string, a: unknown) => door(id, a), queue: () => client };
  const reply = await dispatchReplMessageTool('MsgPost', { from: seat, to: 'OP', body: '받았습니다 — 진행 중' }, { hq: hqDeps });
  expect((reply as { message?: { id: number } }).message?.id).toBeGreaterThan(assign.id);
  expect(hq.list('OP', 0, 50).map((m) => m.body)).toContain('받았습니다 — 진행 중');
  expect(remote.latestId()).toBe(0);

  // S3 — HQ down: stream stopped, ssh refused. The next reply is queued, the banner says so, the remote ledger stays empty.
  hqUp = false;
  server.stop(true);
  base = null;
  const offline = await dispatchReplMessageTool('MsgPost', { from: seat, to: 'OP', body: 'HQ 끊김 중 보낸 답' }, { hq: hqDeps });
  expect(offline.queued).toBe(true);
  expect(await until(() => client.status().link === 'offline', 3_000)).not.toBeNull();
  expect(client.bannerLine()).toContain('HQ mail offline');
  expect(client.status().queuedPosts).toBe(1);
  expect(hq.list('OP', 0, 50).map((m) => m.body)).not.toContain('HQ 끊김 중 보낸 답');
  expect(remote.latestId()).toBe(0);

  // S4 — HQ back: stream reconnects, the outbox replays, the banner goes.
  server = serve();
  base = `http://127.0.0.1:${server.port}`;
  hqUp = true;
  expect(await until(() => hq.list('OP', 0, 50).some((m) => m.body === 'HQ 끊김 중 보낸 답'), 5_000)).not.toBeNull();
  expect(await until(() => client.status().queued === 0 && client.bannerLine() === null, 5_000)).not.toBeNull();
  // A mail posted after the return still arrives through the stream.
  const after = hq.post({ from: 'TC', to: seat, body: 'HQ 복귀 뒤 우편' });
  expect(await until(() => mailIds().includes(after.id), 3_000)).not.toBeNull();
  expect(remote.latestId()).toBe(0);
}, 45_000);
