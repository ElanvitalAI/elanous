// BUS-POST-READS-ONLY-NEW — Posting to the bus reads only what was added instead of the whole stream.
// Exercises shipped busPost, busAck, registerMsgCommands (`msg post`), and DecisionCardService.tick() against fake
// devices in ctx.universeRoot (no real network, no credentials, all resources closed in finally).
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, sign } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { spyOn } from 'bun:test';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import {
  busAck,
  busId,
  busPost,
  ceoDedupeKey,
  contextBusStreamFile,
  readBus,
  readContextBus,
  type BusPostInput,
} from '../../../context-bus/stream.js';
import { AddedLines } from '../../../context-bus/tail.js';
import { DecisionCardService, type CardTransport } from '../../../decisions/decision-cards.js';
import { approvalProofPayload, DecisionLedger } from '../../../decisions/decision-ledger.js';
import { MsgStore } from '../../../msg/msg-store.js';
import {
  crownDigestApprovalRef,
  publishCrownDigest,
  raiseCrownDigestCard,
  type CrownDigestItem,
} from '../../../op-context-bus/crown-digest-approval.js';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'BUS-POST-READS-ONLY-NEW';
const NOW = Date.parse('2026-12-24T03:00:00.000Z');
const DAY = 86_400_000;
const STREAM_TARGET_BYTES = 32 * 1024 * 1024;
const DIGEST_COUNT = 50;
const TICK_BUDGET_MS = 5_000;
const HEALTH_BUDGET_MS = 1_000;

const oldRow = (n: number, space = 'OP') => ({
  id: `b-000000${String(n).padStart(4, '0')}-aaaaaa`,
  at: '2026-12-01T00:00:00.000Z',
  type: 'status',
  from: 'X',
  body: `old ${n}`,
  refs: [],
  space,
});

function countParsedBusLines(run: () => void): number {
  const parse = spyOn(JSON, 'parse');
  try {
    run();
    return parse.mock.calls.filter(([text]) => /^\{"(id|also)":/.test(String(text))).length;
  } finally {
    parse.mockRestore();
  }
}

function seedBus(root: string, rows: Record<string, unknown>[] = []) {
  const file = contextBusStreamFile(root);
  mkdirSync(dirname(file), { recursive: true });
  if (rows.length > 0) writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return {
    root,
    file,
    post: (input: Partial<BusPostInput>, o: { space?: string; now?: number; maxLines?: number } = {}) =>
      busPost(root, { type: 'status', from: 'X', body: 'x', ...input }, { now: NOW, ...o }),
  };
}

function verifyC1OnlyNewLinesParsed(root: string): void {
  const c1Root = join(root, 'c1');
  const b = seedBus(c1Root, Array.from({ length: 2_000 }, (_, i) => oldRow(i)));
  const first = b.post({ body: 'first', key: 'k1' }, { maxLines: 100 });
  assert.equal(first.kind, 'posted');

  const dupParsed = countParsedBusLines(() => {
    for (let i = 0; i < DIGEST_COUNT; i++) {
      assert.equal(b.post({ body: 'first', key: 'k1' }, { maxLines: 100 }).kind, 'duplicate');
    }
  });
  assert.equal(dupParsed, 0, 'duplicate reposts must parse 0 stream lines');

  let secondId = '';
  const postParsed = countParsedBusLines(() => {
    const r = b.post({ body: 'second' }, { maxLines: 100 });
    assert.equal(r.kind, 'posted');
    secondId = r.kind === 'posted' ? r.entry.id : '';
  });
  assert.equal(postParsed, 1, 'a new post must parse only the 1 newly added line');

  const ackParsed = countParsedBusLines(() => {
    busAck(c1Root, secondId, 'OP', { now: NOW });
  });
  assert.equal(ackParsed, 0, 'busAck after a post must parse 0 stream lines');
}

function verifyE1StreamInvariants(root: string): void {
  // 1. Cross-process writes: keys, space isolation, decision conflicts, and ID order.
  const crossRoot = join(root, 'e1-cross');
  const cross = seedBus(crossRoot);
  cross.post({ body: 'warm' });
  const later = busId(NOW + 5_000);
  appendFileSync(
    cross.file,
    `${JSON.stringify({
      id: later,
      at: '2026-12-24T03:00:05.000Z',
      type: 'decision',
      from: 'X',
      body: 'Ship it',
      refs: ['cell:A'],
      space: 'OP',
      dedupeKey: 'k:other',
    })}\n`,
  );
  assert.deepEqual(cross.post({ key: 'other' }), { kind: 'duplicate', id: later });
  assert.equal(cross.post({ key: 'other' }, { space: 'TC' }).kind, 'posted');
  const clash = cross.post({ type: 'decision', body: 'Do not ship', refs: ['cell:A'] });
  assert.equal(clash.kind, 'posted');
  if (clash.kind === 'posted') {
    assert.equal(clash.conflict, later);
    assert.equal(clash.entry.id > later, true);
  }
  const sameWords = cross.post({ type: 'decision', body: '  do NOT  ship', refs: ['cell:A'] });
  assert.equal(sameWords.kind, 'posted');
  if (sameWords.kind === 'posted') {
    assert.equal(sameWords.conflict, later);
  }

  // 2. CEO words from a second surface attach via `also` once.
  const ceoRoot = join(root, 'e1-ceo');
  const ceo = seedBus(ceoRoot);
  const sayCeo = (source: string) => ceo.post({ type: 'ceo-request', from: 'CEO', body: '배포 멈춰', source });
  const firstCeo = sayCeo('telegram');
  assert.equal(firstCeo.kind, 'posted');
  const ceoId = firstCeo.kind === 'posted' ? firstCeo.entry.id : '';
  assert.deepEqual(sayCeo('telegram'), { kind: 'duplicate', id: ceoId });
  assert.deepEqual(sayCeo('web'), { kind: 'also', id: ceoId, source: 'web' });
  assert.deepEqual(sayCeo('web'), { kind: 'duplicate', id: ceoId });
  assert.deepEqual(readBus(ceoRoot)[0]?.alsoFrom, ['web']);

  // 3. Torn final line (missing newline, and partial JSON) never glues onto the next post.
  const tornRoot = join(root, 'e1-torn');
  const torn = seedBus(tornRoot);
  torn.post({ body: 'warm' });
  appendFileSync(torn.file, JSON.stringify({ ...oldRow(1), dedupeKey: 'k:torn' }));
  assert.equal(torn.post({ key: 'torn' }).kind, 'duplicate');
  appendFileSync(torn.file, '{"id":"b-half');
  assert.equal(torn.post({ body: 'after' }).kind, 'posted');
  assert.deepEqual(
    readContextBus(tornRoot).map((i) => i.body),
    ['warm', 'old 1', 'after'],
  );

  // 4. Rollup folds rows seen by every reader and drops folded keys.
  const rollupRoot = join(root, 'e1-rollup');
  const rollup = seedBus(rollupRoot);
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) {
    const r = rollup.post({ body: `day one ${i}`, key: `d${i}` }, { now: NOW - DAY + i });
    if (r.kind === 'posted') ids.push(r.entry.id);
  }
  rollup.post({ body: 'not acked' }, { maxLines: 3 });
  assert.equal(readBus(rollupRoot).length, 7);
  for (const seat of ['OP', 'DIRECTOR', 'CLAUDE-OP']) busAck(rollupRoot, ids[3]!, seat, { now: NOW });
  rollup.post({ body: 'folds' }, { maxLines: 3 });
  assert.deepEqual(
    readBus(rollupRoot).map((i) => (i.type === 'rollup' ? 'rollup' : i.body)),
    ['rollup', 'day one 4', 'day one 5', 'not acked', 'folds'],
  );
  assert.equal(rollup.post({ key: 'd5' }).kind, 'duplicate');
  assert.equal(rollup.post({ key: 'd0' }).kind, 'posted');

  // 5. Replaced file is re-read from the start.
  const replaceRoot = join(root, 'e1-replace');
  const rep = seedBus(replaceRoot, [
    { ...oldRow(1), dedupeKey: 'k:gone' },
    { ...oldRow(2), dedupeKey: 'k:stays' },
  ]);
  assert.equal(rep.post({ key: 'gone' }).kind, 'duplicate');
  writeFileSync(`${rep.file}.tmp`, `${readFileSync(rep.file, 'utf8').split('\n')[1]}\n`);
  renameSync(`${rep.file}.tmp`, rep.file);
  assert.equal(rep.post({ key: 'stays' }).kind, 'duplicate');
  assert.equal(rep.post({ key: 'gone' }).kind, 'posted');
}

async function verifyE1ReadFailureAndRecovery(root: string): Promise<void> {
  // Part A: #53543 — unreadable new lines fail busPost and busAck instead of using a stale index, then recover.
  const failRoot = join(root, 'e1-fail');
  const b = seedBus(failRoot);
  b.post({ body: 'warm' });
  const theirs = {
    id: busId(NOW + 5_000),
    at: '2026-12-24T03:00:05.000Z',
    type: 'ceo-request',
    from: 'CEO',
    body: '배포 멈춰',
    refs: [],
    space: 'OP',
    source: 'telegram',
    dedupeKey: ceoDedupeKey('배포 멈춰'),
  };
  appendFileSync(b.file, `${JSON.stringify(theirs)}\n`);
  const before = readFileSync(b.file, 'utf8');

  const origRead = AddedLines.prototype.read;
  let failing = 0;
  const spy = spyOn(AddedLines.prototype, 'read').mockImplementation(function (this: AddedLines) {
    if (failing > 0) {
      failing--;
      throw new Error('EIO: bus unreadable');
    }
    return origRead.call(this);
  });
  try {
    failing = 4;
    assert.throws(() => b.post({ type: 'ceo-request', from: 'CEO', body: '배포 멈춰', source: 'telegram' }), /EIO/);
    failing = 4;
    assert.throws(() => busAck(failRoot, theirs.id, 'OP', { now: NOW }), /EIO/);
    assert.equal(readFileSync(b.file, 'utf8'), before, 'failed read must write nothing to stream');
    failing = 3; // first try fails, second try under the lock succeeds
    const recovered = b.post({ type: 'ceo-request', from: 'CEO', body: '배포 멈춰', source: 'telegram' });
    assert.deepEqual(recovered, { kind: 'duplicate', id: theirs.id });
  } finally {
    spy.mockRestore();
  }

  // Part B: #53576 — shipped `msg post` to an organ fails whole on bus read error and stores once on retry.
  const msgRoot = join(root, 'e1-msg');
  mkdirSync(join(msgRoot, 'msg'), { recursive: true });
  const dbPath = join(msgRoot, 'msg', 'messages.db');
  const runMsgPost = async (options: string[], body: string) => {
    const cli = new Command();
    const said: string[] = [];
    let rc = 0;
    registerMsgCommands(cli, {
      openStore: () => new MsgStore(dbPath),
      callerSeat: () => 'OP',
      registerLogSink: async () => {},
      readStdin: async () => '',
      saveAckDigest: async () => {},
      wake: async (address, msgId) => ({
        wake: 'none',
        source: 'unresolved',
        address,
        msgId,
        result: 'skipped-test-universe',
      }),
      out: { log: (l) => said.push(l), error: (l) => said.push(l) },
      setExitCode: (c) => { rc = c; },
    });
    await cli.parseAsync(['msg', 'post', '--from', 'OP', '--to', 'GUARDIAN', ...options, '--body', body], {
      from: 'user',
    });
    return { rc, said: said.join('\n') };
  };
  const unreadMails = () => {
    const store = new MsgStore(dbPath);
    try { return store.unreadCount('GUARDIAN'); } finally { store.close(); }
  };
  const busLines = (body: string) => readBus(msgRoot, 'GRD').filter((i) => i.body === body).length;

  assert.equal((await runMsgPost(['--kind', 'info'], 'before')).rc, 0);
  const msgSpy = spyOn(AddedLines.prototype, 'read').mockImplementation(() => {
    throw new Error('EIO: bus unreadable');
  });
  let failedPost: { rc: number; said: string };
  try {
    failedPost = await runMsgPost(['--kind', 'info'], 'Capacity is short.');
  } finally {
    msgSpy.mockRestore();
  }
  assert.equal(failedPost.rc, 2);
  assert.equal(failedPost.said.includes('EIO'), true);
  assert.deepEqual([busLines('Capacity is short.'), unreadMails()], [0, 0]);
  const retried = await runMsgPost(['--kind', 'info'], 'Capacity is short.');
  assert.equal(retried.rc, 0);
  assert.deepEqual([busLines('Capacity is short.'), unreadMails()], [1, 0]);
}

async function verifyU1FiftyApprovedDigestsOver32Mb(root: string, seed: number): Promise<{ tickMs: number; streamBytes: number }> {
  const u1Root = join(root, 'u1');
  const streamFile = contextBusStreamFile(u1Root);
  mkdirSync(dirname(streamFile), { recursive: true });
  mkdirSync(join(u1Root, 'release'), { recursive: true });

  // Build >= 32 MB stream with filler lines + 50 ceo-request originals.
  const pad = 'x'.repeat(1900);
  const chunks: string[] = [];
  let bytes = 0;
  let seq = 0;
  while (bytes < STREAM_TARGET_BYTES) {
    const line = `${JSON.stringify({
      id: `b-000000${String(seq).padStart(5, '0')}-aaaaaa`,
      at: '2026-12-01T00:00:00.000Z',
      type: 'status',
      from: 'X',
      body: `filler ${seq} ${pad}`,
      refs: [],
      space: 'OP',
    })}\n`;
    chunks.push(line);
    bytes += Buffer.byteLength(line);
    seq++;
  }
  const items: CrownDigestItem[] = [];
  for (let i = 0; i < DIGEST_COUNT; i++) {
    const id = busId(NOW + i + 1);
    const sourceText = `대표 원문 ${seed}-${i + 1}`;
    const line = `${JSON.stringify({
      id,
      at: new Date(NOW + i + 1).toISOString(),
      type: 'ceo-request',
      from: 'CEO',
      body: sourceText,
      refs: [],
      space: 'OP',
      source: 'sim',
      dedupeKey: ceoDedupeKey(sourceText),
    })}\n`;
    chunks.push(line);
    bytes += Buffer.byteLength(line);
    items.push({
      sourceId: id,
      sourceText,
      kind: 'decision',
      target: 'TC',
      text: `승인 소화 ${seed}-${i + 1}`,
    });
  }
  writeFileSync(streamFile, chunks.join(''));
  const streamBytes = statSync(streamFile).size;
  assert.equal(streamBytes >= STREAM_TARGET_BYTES, true, `stream must be >= 32 MB (got ${streamBytes})`);

  // Trust root + approved crown digest card.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(
    join(u1Root, 'release', 'trust-root.json'),
    JSON.stringify({ keys: [{ keyId: 'sim', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }] }),
  );
  const card = raiseCrownDigestCard(u1Root, items, 'OP');
  assert.ok(card.raisedAt);
  const ref = crownDigestApprovalRef(items, 'OP');
  const by = { kind: 'human', via: 'telegram', platformUserId: 'sim' } as const;
  const sig = sign(
    null,
    Buffer.from(approvalProofPayload({ ref, cardId: card.id, raisedAt: card.raisedAt, choice: 'a', via: by.via, platformUserId: by.platformUserId })),
    privateKey,
  ).toString('hex');
  appendFileSync(
    join(u1Root, 'decisions', 'decisions.jsonl'),
    `${JSON.stringify({ type: 'decided', id: card.id, choice: 'a', by, proof: { keyId: 'sim', sig } })}\n`,
  );

  // Initial publish so the tick under test exercises reposting all 50 approved digests.
  const firstPublish = publishCrownDigest(u1Root, card.id, items, 'OP');
  assert.equal(firstPublish.filter((r) => r.kind === 'posted').length, DIGEST_COUNT);

  const transport: CardTransport = {
    platform: 'telegram',
    ownerChats: async () => ['sim'],
    send: async () => null,
    edit: async () => {},
    notify: async () => {},
  };
  const cards = new DecisionCardService({
    ledger: new DecisionLedger({ stateDir: u1Root }),
    transport,
    ownerIds: ['sim'],
    now: () => new Date(NOW),
    pendingQuestions: () => ({ ok: true, questions: [] }),
    signer: null,
  });

  // Start a local HTTP health endpoint on a SimKit-allocated port to verify daemon responsiveness.
  const [port] = simkitPorts();
  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  try {
    const sizeBeforeTick = statSync(streamFile).size;
    const tickStart = performance.now();
    const healthStart = performance.now();
    const [_, res] = await Promise.all([
      cards.tick(),
      fetch(`http://127.0.0.1:${port}/health`),
    ]);
    const tickMs = Math.round(performance.now() - tickStart);
    const healthMs = Math.round(performance.now() - healthStart);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
    assert.equal(statSync(streamFile).size, sizeBeforeTick, 'reposting 50 approved digests must append 0 duplicate bytes');
    assert.equal(healthMs < HEALTH_BUDGET_MS, true, `daemon health check took ${healthMs}ms (>= ${HEALTH_BUDGET_MS}ms)`);
    assert.equal(tickMs < TICK_BUDGET_MS, true, `reposting 50 digests over 32MB stream took ${tickMs}ms (>= ${TICK_BUDGET_MS}ms)`);
    return { tickMs, streamBytes };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'Posting to the bus reads only what was added instead of the whole stream',
    async run(ctx) {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const runDir = mkdtempSync(join(ctx.universeRoot, 'run-'));
      try {
        verifyC1OnlyNewLinesParsed(runDir);
        verifyE1StreamInvariants(runDir);
        await verifyE1ReadFailureAndRecovery(runDir);
        const { tickMs, streamBytes } = await verifyU1FiftyApprovedDigestsOver32Mb(runDir, ctx.seed);

        ctx.recorder.event('bus-post-reads-only-new', {
          seed: ctx.seed,
          digests: DIGEST_COUNT,
          streamBytes,
          tickMs,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 4,
          completed: 4,
          hints: 0,
          calls: 0,
          costUsd: 0,
          timeMs: tickMs,
        });
        ctx.recorder.event('done-when', { cell: CELL, pass: true, synthetic: true });
        return { ok: true };
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    },
  },
];
