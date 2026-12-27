// GUARDIAN-BOARD-DR-REMOTE-READ — the pulse's live input and board, with only remote I/O replaced.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDrLadderPolicy } from '../../../hq/dr-ladder.js';
import { liveBoardInput, loadBoardPolicy, writeBoardSeen } from '../../../kit/res-organs/situation-board-live.js';
import { situationBoard } from '../../../kit/res-organs/situation-board.js';
import type { DrReaders } from '../../../kit/res-organs/situation-board-dr.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const now = Date.parse('2026-12-19T00:00:00Z');
const report = (day: number, ...broken: string[]) => JSON.stringify({ at: `2026-12-${day} 09:00:00 KST`, broken, unmeasured: [] });
const success = (stdout: string) => ({ status: 0, stdout, stderr: '' });
const makeReaders = (target: string): DrReaders => ({
  gcloud: args => success(`    421  2026-12-17T18:00:00Z  ${args[3]}\nTOTAL: 1 objects`),
  ledger: () => [report(17, 'backup'), report(18, 'backup', 'bot-poller'), report(19, 'backup')].join('\n'),
  tailscale: () => success(JSON.stringify({ Peer: {
    old: { DNSName: target + '.example.', Online: false }, current: { HostName: target + '-1', Online: true },
  } })),
});

function scene(run: (
  read: (changes?: Partial<DrReaders>, at?: number) => ReturnType<typeof situationBoard>,
  root: string,
  ctx: { readonly target: string; readonly readers: DrReaders },
) => void) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-dr-'));
  const priorStateRoot = getTestStateRoot();
  try {
    const target = loadDrLadderPolicy().promotion.cloudTarget;
    const readers = makeReaders(target);
    setTestStateRoot(root);
    run((changes = {}, nowMs = now) => {
      const policy = loadBoardPolicy();
      const input = liveBoardInput({ stateRoot: root, resRoot: null, seatState: root, installed: null,
        nowMs, policy, hosts: null, readers: { ...readers, ...changes } });
      return situationBoard(input, policy);
    }, root, { target, readers });
  } finally {
    setTestStateRoot(priorStateRoot ?? null);
    rmSync(root, { recursive: true, force: true });
  }
}

test('30h LATEST and three days of the same BROKEN ring are RED. Contention survives a cold reread', () => scene((read, root) => {
  const b = read();
  expect(b.lines.join('\n')).toContain('Backup RPO RED 1800m old');
  expect(b.lines.join('\n')).toContain('Arbiter liveness RED 0m old · BROKEN backup 3d');
  expect(b.lines.join('\n')).toContain('Standby name RED 0m old · 2 claims');
  expect(b.due.map(r => r.id)).toEqual(expect.arrayContaining(['backup-rpo', 'liveness']));
  expect(b.due.some(r => r.id === 'tailnet-name')).toBe(false);
  writeBoardSeen(root, b.seen, new Date(now).toISOString());
  const again = read({}, now + 3600000);
  expect(again.due.find(r => r.id === 'tailnet-name')?.ageMin).toBe(60);
}));

test('timeout and child exit give reasons, preserve independent evidence and recover on reread', () => scene((read, _root, { readers }) => {
  const calls: number[] = [];
  const b = read({
    gcloud: (_, opts) => { calls.push(opts!.timeoutMs!); return { status: null, stdout: '', stderr: 'ETIMEDOUT' }; },
    ledger: (_, __, timeout) => { calls.push(timeout); throw new Error('timeout'); },
    tailscale: (_, opts) => { calls.push(opts!.timeoutMs!); return readers.tailscale([], opts); },
  });
  expect(calls).toEqual(Array(3).fill(loadBoardPolicy().remoteTimeoutMs));
  const text = b.lines.join('\n');
  expect(text).toContain('Backup RPO unmeasured (gcloud timeout)');
  expect(text).toContain('Arbiter liveness unmeasured (timeout)');
  expect(text).toContain('Standby name RED');
  expect(b.rows.filter(r => r.axis === 'dr').map(r => r.id)).toEqual(['tailnet-name']);
  const exited = read({ tailscale: () => ({ status: 1, stdout: '{}', stderr: 'private' }) });
  expect(exited.lines.join('\n')).toContain('Standby name unmeasured (tailscale exit 1)');
  expect(exited.lines.join('\n')).not.toContain('private');
  expect(exited.lines.join('\n')).toContain('Backup RPO RED');
}));

test('same-day retries, a different ring and a missing day do not prove a continuous fault', () => scene((read, _root, { target }) => {
  for (const reports of [[17, 19, 19], [16, 17, 19], [17, 18, 19]]) {
    const b = read({
      gcloud: args => success(`421 2026-12-18T23:59:00Z ${args[3]}`),
      ledger: () => reports.map(day => report(day, day === 18 ? 'bot-poller' : 'backup')).join('\n'),
      tailscale: () => success(JSON.stringify({ Peer: { one: { HostName: target } } })),
    });
    expect(b.rows.filter(r => r.axis === 'dr')).toEqual([]);
    expect(b.lines.join('\n')).toContain('Backup RPO OK 1m old');
    expect(b.lines.join('\n')).toContain('Standby name OK');
    expect(b.lines.join('\n')).toContain('BROKEN backup 1d');
  }
}));

test('supervisors pack measures remote DR on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'guardian-dr-pack-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  const only = 'GOAL-GUARDIAN-BOARD-DR-REMOTE-READ-PROOF';
  const priorStateRoot = getTestStateRoot();
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => { unhandled.push(error); };
  process.on('unhandledRejection', onUnhandled);
  process.on('uncaughtException', onUnhandled);
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(rows.filter(r => r.verdict !== 'pass').map(r => [r.engine, r.diffFirstLine])).toEqual([]);
    expect(rows.map(r => [r.engine, r.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(getTestStateRoot()).toBe(priorStateRoot);
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    process.off('uncaughtException', onUnhandled);
    setTestStateRoot(priorStateRoot ?? null);
    rmSync(runDir, { recursive: true, force: true });
  }
});
