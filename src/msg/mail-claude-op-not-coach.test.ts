// MAIL-CLAUDE-OP-NOT-COACH (0.4.3 P0 · TC):
// CLAUDE-OP -> OP coord (and work request/decision/goal) mail without --crown-directive must stay full mailbox rows
// (never demoted to 30-min one-line coach-note); only kind=coach (or unverified/kindless tool coach injections) demote
// to coach-note with an explicit sender receipt "coach-note 로 전달됨".
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { MsgStore } from './msg-store.js';
import { registerMsgCommands } from '../cli/msg-cli.js';
import { pendingDiverted } from './diverted-mail.js';
import { gatePost, storeGateDeps } from './post-gate.js';
import { postDestination } from './post-discipline.js';
import { resetMailImportanceCacheForTest } from '../kit/mail-importance/index.js';

const dirs: string[] = [];
let prevState: string | undefined;

beforeAll(() => {
  prevState = process.env.ELANOUS_STATE_DIR;
  const d = mkdtempSync(join(tmpdir(), 'claude-op-not-coach-state-'));
  dirs.push(d);
  process.env.ELANOUS_STATE_DIR = d;
  resetMailImportanceCacheForTest();
});

afterAll(() => {
  if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = prevState;
});

afterEach(() => {
  for (const d of dirs.splice(1)) rmSync(d, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'claude-op-not-coach-'));
  dirs.push(dir);
  const path = join(dir, 'messages.db');
  const stdout: string[] = [];
  const stderr: string[] = [];
  const program = new Command();
  registerMsgCommands(program, {
    openStore: () => new MsgStore(path),
    out: { log: (line) => stdout.push(line), error: (line) => stderr.push(line) },
    readStdin: async () => '',
    setExitCode: () => {},
    registerLogSink: async () => undefined,
    wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
    callerSeat: () => null,
    saveAckDigest: async () => {},
  });
  return {
    run: async (...args: string[]) => { await program.parseAsync(['msg', ...args], { from: 'user' }); },
    store: () => new MsgStore(path),
    stdout,
    stderr,
    divertedRoot: join(dir, 'diverted'),
  };
}

describe('MAIL-CLAUDE-OP-NOT-COACH', () => {
  test('postDestination keeps CLAUDE-OP coord/request/decision/goal in mailbox and diverts only coach/kindless', () => {
    expect(postDestination({ from: 'CLAUDE-OP', to: 'OP', kind: 'coord', needsReply: false })).toBe('mailbox');
    expect(postDestination({ from: 'CLAUDE-OP', to: 'OP', kind: 'request', needsReply: false })).toBe('mailbox');
    expect(postDestination({ from: 'CLAUDE-OP', to: 'OP', kind: 'decision', needsReply: false })).toBe('mailbox');
    expect(postDestination({ from: 'CLAUDE-OP', to: 'OP', kind: 'goal', needsReply: false })).toBe('mailbox');
    expect(postDestination({ from: 'CLAUDE-OP', to: 'OP', kind: 'coach', needsReply: false })).toBe('coach-note');
    expect(postDestination({ from: 'CLAUDE-OP', to: 'OP', needsReply: false })).toBe('coach-note');
  });

  test('CLI: CLAUDE-OP --kind coord without --crown-directive lands verbatim in OP mailbox (not coach-note)', async () => {
    const f = fixture();
    const fullBody = '배정 요청: 0.4.3 P0 표 경로 /tmp/triage-table.md 확인 후 DSP 배정 바랍니다.';
    await f.run('post', fullBody, '--from', 'CLAUDE-OP', '--to', 'OP', '--kind', 'coord', '--json');
    const posted = JSON.parse(f.stdout.at(-1)!) as { id: number; from: string; to: string; kind: string; body: string; refs?: string[] };
    expect(posted.from).toBe('CLAUDE-OP');
    expect(posted.to).toBe('OP');
    expect(posted.kind).toBe('coord');
    expect(posted.body).toBe(fullBody);
    expect(posted.refs).toContain('lane:proxy');
    expect(pendingDiverted('coach-note', 'OP', f.divertedRoot)).toEqual([]);
    const store = f.store();
    try {
      const inbox = store.list('OP');
      expect(inbox).toHaveLength(1);
      expect(inbox[0]!.body).toBe(fullBody);
      expect(inbox[0]!.kind).toBe('coord');
    } finally {
      store.close();
    }
  });

  test('CLI: CLAUDE-OP --kind coach still diverts to coach-note and shows sender receipt "coach-note 로 전달됨"', async () => {
    const f = fixture();
    await f.run('post', 'consider smaller batch sizes next cycle', '--from', 'CLAUDE-OP', '--to', 'OP', '--kind', 'coach', '--json');
    const out = JSON.parse(f.stdout.at(-1)!) as { diverted: string; receipt: string; line: string; kind: string };
    expect(out.diverted).toBe('coach-note');
    expect(out.kind).toBe('coach');
    expect(out.receipt).toBe('coach-note 로 전달됨');
    expect(out.line).toContain('coach-note 로 전달됨');
    expect(pendingDiverted('coach-note', 'OP', f.divertedRoot).map((e) => e.body)).toEqual([
      'consider smaller batch sizes next cycle',
    ]);
    const store = f.store();
    try {
      expect(store.list('OP')).toEqual([]);
    } finally {
      store.close();
    }
  });

  test('gatePost: coord work request rides immediate proxy lane even without crownDirective or needsReply', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-op-gate-'));
    dirs.push(dir);
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const deps = storeGateDeps(store, join(dir, 'diverted'));
      const res = gatePost({
        envelope: { from: 'CLAUDE-OP', to: 'OP', kind: 'coord', body: 'assign CELL-X to HAND-AGY-1 · table /evidence/t.md' },
        entrance: 'cli',
      }, deps);
      expect(res.action).toBe('post');
      if (res.action === 'post') {
        expect(res.urgent).toBe(true);
        expect(res.envelope.kind).toBe('coord');
        expect(res.envelope.refs).toContain('lane:proxy');
      }
      const coachRes = gatePost({
        envelope: { from: 'CLAUDE-OP', to: 'OP', kind: 'coach', body: 'style tip' },
        entrance: 'cli',
      }, deps);
      expect(coachRes.action).toBe('divert');
      if (coachRes.action === 'divert') {
        expect(coachRes.ledger).toBe('coach-note');
        expect(coachRes.line).toContain('coach-note 로 전달됨');
      }
    } finally {
      store.close();
    }
  });
});
