import { afterEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { registerMsgCommands } from '../cli/msg-cli.js';
import type { HqDeps } from '../hq/hq.js';
import { fileLeaseStore, serializeLease } from '../hq/lease.js';
import { assertMsgPostLedgerWriteAllowed, MsgHqGuardError } from './ledger-write-hq-guard.js';
import { MsgStore } from './msg-store.js';
import { withIsolatedElanousRoot } from '../../test/helpers/with-test-home.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeRoot(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `msg-hq-guard-${label}-`));
  dirs.push(dir);
  return dir;
}

function makeHqDeps(dir: string, localHost: string): { hq: HqDeps; store: ReturnType<typeof fileLeaseStore> } {
  const store = fileLeaseStore(join(dir, 'lease.json'), () => 100);
  const hq: HqDeps = {
    store,
    config: { hostName: localHost, standby: 'hq-standby' },
    hostPath: join(dir, 'missing-host'),
    localPath: join(dir, 'hq', 'local.json'),
    seenPath: join(dir, 'seen-generation'),
    now: () => 100,
    log: (() => {}) as unknown as NonNullable<HqDeps['log']>,
  };
  return { hq, store };
}

function createMsgCli(dbPath: string, hq: HqDeps) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exits: number[] = [];
  let opens = 0;
  const program = new Command();
  registerMsgCommands(program, {
    openStore: () => {
      opens += 1;
      return new MsgStore(dbPath);
    },
    out: { log: (line) => stdout.push(line), error: (line) => stderr.push(line) },
    readStdin: async () => '',
    setExitCode: (code) => exits.push(code),
    registerLogSink: async () => undefined,
    callerSeat: () => null,
    saveAckDigest: async () => {},
    wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
    hq,
  });
  return {
    run: (...args: string[]) => program.parseAsync(['msg', ...args], { from: 'user' }),
    stdout,
    stderr,
    exits,
    get opens() { return opens; },
  };
}

test('real msg post command rejects non-HQ writes without opening or writing local store, and succeeds on HQ', async () => {
  const workerDir = makeRoot('worker');
  const workerDb = join(workerDir, 'msg', 'messages.db');
  const { hq: workerHq, store: workerLease } = makeHqDeps(workerDir, 'worker-1');
  expect(workerLease.cas(null, serializeLease({ holder: 'hq-1', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);

  const nonHqCli = createMsgCli(workerDb, workerHq);
  await nonHqCli.run('post', '--from', 'OP', '--to', 'TC', '--kind', 'info', 'non-hq split-brain attempt', '--json');
  expect(nonHqCli.exits).toEqual([4]);
  expect(nonHqCli.stdout).toEqual([]);
  expect(nonHqCli.stderr.at(-1)).toContain('Ledger writes require headquarters; send the request to headquarters.');
  expect(nonHqCli.opens).toBe(0);
  expect(existsSync(workerDb)).toBe(false);

  // Also ensure an already-initialized local store is not written on non-HQ rejection (including --at one-shot).
  const existingStore = new MsgStore(workerDb);
  existingStore.close();
  await nonHqCli.run('post', '--from', 'OP', '--to', 'TC', '--kind', 'info', '--at', '+10m', 'non-hq scheduled write');
  expect(nonHqCli.exits).toEqual([4, 4]);
  expect(nonHqCli.opens).toBe(0);
  expect(existsSync(join(dirname(workerDb), 'scheduled-one-shot.db'))).toBe(false);
  const checkStore = new MsgStore(workerDb, { readOnly: true });
  try {
    expect(checkStore.list('TC')).toEqual([]);
  } finally {
    checkStore.close();
  }

  // Now run the exact same real msg post path as the HQ lease holder.
  const hqDir = makeRoot('hq');
  const hqDb = join(hqDir, 'msg', 'messages.db');
  const { hq: activeHq, store: activeLease } = makeHqDeps(hqDir, 'hq-1');
  expect(activeLease.cas(null, serializeLease({ holder: 'hq-1', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);

  const hqCli = createMsgCli(hqDb, activeHq);
  await hqCli.run('post', '--from', 'OP', '--to', 'TC', '--kind', 'info', 'hq authoritative post', '--json');
  expect(hqCli.exits).toEqual([]);
  expect(hqCli.stderr).toEqual([]);
  expect(hqCli.opens).toBeGreaterThanOrEqual(1);
  expect(JSON.parse(hqCli.stdout[0]!)).toMatchObject({ id: 1, from: 'OP', to: 'TC', body: 'hq authoritative post' });

  const verifyStore = new MsgStore(hqDb, { readOnly: true });
  try {
    expect(verifyStore.list('TC').map((m) => m.body)).toEqual(['hq authoritative post']);
  } finally {
    verifyStore.close();
  }
});

test('assertMsgPostLedgerWriteAllowed bypasses isolated test roots, enforces HQ on outside roots, and rejects write-freeze', async () => {
  await withIsolatedElanousRoot(async (isolatedRoot) => {
    const outsideRoot = join(dirname(isolatedRoot), `${basename(isolatedRoot)}-outside`);
    dirs.push(outsideRoot);
    mkdirSync(outsideRoot, { recursive: true });

    expect(assertMsgPostLedgerWriteAllowed({ ledgerRoot: isolatedRoot })).toEqual({ allowed: true, mode: 'isolated' });

    const { hq, store } = makeHqDeps(outsideRoot, 'worker-2');
    expect(store.cas(null, serializeLease({ holder: 'hq-1', generation: 5, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    expect(() => assertMsgPostLedgerWriteAllowed({ hq, ledgerRoot: outsideRoot })).toThrow(MsgHqGuardError);

    const freezeRoot = join(outsideRoot, 'frozen');
    const freezeDir = join(freezeRoot, 'hq');
    mkdirSync(freezeDir, { recursive: true });
    writeFileSync(join(freezeDir, 'WRITE-FREEZE'), 'drill\n');
    const { hq: frozenHq, store: frozenStore } = makeHqDeps(freezeRoot, 'hq-1');
    expect(frozenStore.cas(null, serializeLease({ holder: 'hq-1', generation: 5, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    expect(() => assertMsgPostLedgerWriteAllowed({ hq: frozenHq, ledgerRoot: freezeRoot })).toThrow(MsgHqGuardError);
  });
});
