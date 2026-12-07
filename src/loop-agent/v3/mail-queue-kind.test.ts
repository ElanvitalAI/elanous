import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { MsgStore, type MessageEnvelope } from '../../msg/msg-store.js';
import { liveMailQueueDeps, triageItem } from './mail-queue-kind.js';

test('importing the kind and reading its pack leave runtime dependencies unloaded', () => {
  const probe = Bun.spawnSync({
    cmd: [process.execPath, '-e', `
      import { deepStrictEqual, ok } from 'node:assert/strict';
      const paths = [
        '../memory.js',
        '../policy-context.js',
        '../../kit/incident/read-failure.js',
        '../../kit/decision-routing/mail-delegate.js',
        '../../kit/loop-threads/index.js',
        '../../msg/msg-store.js',
      ].map(path => require.resolve(path));
      const loaded = () => paths.filter(path => require.cache[path]);
      deepStrictEqual(loaded(), [], 'fresh process');
      const kind = await import('./mail-queue-kind.ts');
      ok(kind.readShippedPack().recipients.length > 0);
      deepStrictEqual(loaded(), [], 'after importing the kind and reading the pack');
    `],
    cwd: import.meta.dir,
    stderr: 'pipe',
  });
  expect(probe.stderr.toString()).toBe('');
  expect(probe.exitCode).toBe(0);
});

test('the live queue preserves the ledger row, unread depth, and structured triage', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mail-queue-kind-'));
  try {
    const card = { id: 'steward-mail', address: 'COS' };
    const storePath = join(stateRoot, 'messages.db');
    const sender = 'TEST-SENDER';
    const recipient = 'TEST-RECIPIENT';
    const ladder = buildFederationLadder({ spaces: [{ coordinator: recipient, seats: [sender] }] });
    const deps = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder });
    const mail = { from: sender, to: recipient, kind: 'ack', intent: 'info', refs: ['test:receipt'], body: 'Received' } satisfies MessageEnvelope;
    const posted = (() => {
      const store = new MsgStore(storePath);
      try { return store.post(mail); } finally { store.close(); }
    })();

    const rows = deps.queue(recipient, new Date(posted.createdAt));
    expect(rows).toEqual([{ ...mail, id: posted.id, at: posted.createdAt, reason: 'ack', hand: null }]);
    expect(deps.depth(recipient)).toBe(1);
    const item = rows?.[0];
    if (!item) throw new Error('Expected the posted ledger row');
    expect(triageItem(item, deps.pack())).toEqual({ cls: 'close', rule: 'close:ack', why: 'ack' });
    expect(deps.readError?.()).toBeNull();
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('unreadable queue and depth return null and retain the original store error once per read', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mail-queue-kind-'));
  try {
    const deps = liveMailQueueDeps(
      { stateRoot, card: { id: 'steward-mail', address: 'COS' } },
      { storePath: join(stateRoot, 'missing.db') },
    );
    expect(deps.queue('TEST-RECIPIENT', new Date())).toBeNull();
    expect(deps.readError?.()).toMatch(/^message ledger unavailable for read-only SSE service @ src\/msg\/msg-store\.ts:\d+$/u);
    expect(deps.readError?.()).toBeNull();
    expect(deps.depth('TEST-RECIPIENT')).toBeNull();
    expect(deps.readError?.()).toMatch(/^message ledger unavailable for read-only SSE service @ src\/msg\/msg-store\.ts:\d+$/u);
    expect(deps.readError?.()).toBeNull();
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
