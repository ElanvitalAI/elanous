// RUNSHELL-MSG-OTHER-SEAT-READ (#39782 FU):
// - Reading another operator seat's mailbox (`eln msg list --to <otherSeat>`) runs without a signed grant
//   (same operator, outside the 4 irreversible hold classes) and records 1 audit row (`source: 'cross-seat-read'`).
// - Reading own seat's mailbox emits 0 `cross-seat-read` rows.
// - Reading a member / other-user mailbox (`member:*`, `user:*`, `tenant:*`, email) is HELD for a signed grant.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './runshell-test-issuer.js';
import { setAuditSinkForTesting, type AuditEvent } from './audit-log.js';
import { detectCrossSeatMailRead, isMemberMailAddress, relaxHold } from './relax-hold.js';
import type { SpawnFunction } from './spawn-gateway.js';

const { runShell } = await import('./runtime.js');
const { spawnGateway } = await import('./spawn-gateway.js');

let savedTrack: string | undefined;
let savedSeat: string | undefined;
let tempDir: string;
let fakeEln: string;
let events: AuditEvent[];

beforeEach(() => {
  savedTrack = process.env.ELANOUS_TRACK;
  savedSeat = process.env.ELANOUS_SEAT;
  delete process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_SEAT;
  tempDir = mkdtempSync(join(tmpdir(), 'runshell-cross-seat-read-'));
  fakeEln = join(tempDir, 'eln');
  writeFileSync(fakeEln, '#!/bin/sh\necho "[]"\n', 'utf8');
  chmodSync(fakeEln, 0o755);
  events = [];
  setAuditSinkForTesting((ev) => events.push(ev));
});

afterEach(() => {
  setAuditSinkForTesting(null);
  if (savedTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = savedTrack;
  if (savedSeat === undefined) delete process.env.ELANOUS_SEAT; else process.env.ELANOUS_SEAT = savedSeat;
  rmSync(tempDir, { recursive: true, force: true });
});

describe('RUNSHELL-MSG-OTHER-SEAT-READ: cross-seat read audit + member-mail hold', () => {
  test('other operator seat mail read runs without grant and records 1 audit row with source=cross-seat-read', async () => {
    process.env.ELANOUS_TRACK = 'HAND-AGY-4';

    const result = await runShell({
      command: [fakeEln, 'msg', 'list', '--to', 'OP', '--json'],
      cwd: tempDir,
      sandbox: 'off',
    });

    expect(result.outcome).toBe('exit');
    expect(result.exitCode).toBe(0);

    const crossSeatRows = events.filter(
      (ev): ev is Extract<AuditEvent, { type: 'approval' }> =>
        ev.type === 'approval' && ev.source === 'cross-seat-read',
    );
    expect(crossSeatRows).toHaveLength(1);
    expect(crossSeatRows[0]).toMatchObject({
      type: 'approval',
      decision: 'allow-once',
      source: 'cross-seat-read',
      callerSeat: 'HAND-AGY-4',
      targetSeat: 'OP',
    });
  });

  test('own seat mail read passes without grant and emits 0 cross-seat-read audit rows', async () => {
    process.env.ELANOUS_TRACK = 'OP';

    const result = await runShell({
      command: [fakeEln, 'msg', 'list', '--to', 'OP', '--json'],
      cwd: tempDir,
      sandbox: 'off',
    });

    expect(result.outcome).toBe('exit');
    expect(result.exitCode).toBe(0);
    const crossSeatRows = events.filter(
      (ev) => ev.type === 'approval' && ev.source === 'cross-seat-read',
    );
    expect(crossSeatRows).toHaveLength(0);
  });

  test('detectCrossSeatMailRead handles shell-wrapped commands and --to=<seat> form', () => {
    expect(
      detectCrossSeatMailRead(['/bin/sh', '-c', 'eln msg list --to=TC --json'], 'HAND-AGY-4'),
    ).toEqual({ callerSeat: 'HAND-AGY-4', targetSeat: 'TC' });
    expect(
      detectCrossSeatMailRead(['bun', 'bin/elanous.mjs', 'msg', 'thread', '--to', 'DSP'], 'OP'),
    ).toEqual({ callerSeat: 'OP', targetSeat: 'DSP' });
    expect(
      detectCrossSeatMailRead(['eln', 'msg', 'list', '--to', 'op'], 'OP'),
    ).toBeNull();
    expect(
      detectCrossSeatMailRead(['eln', 'msg', 'list', '--to', 'member:alice'], 'OP'),
    ).toBeNull();
  });

  test('edge: member / other-user mailbox read is HELD by relaxHold and rejected by spawnGateway + runShell', async () => {
    process.env.ELANOUS_TRACK = 'OP';

    for (const target of ['member:alice', 'user:u-42', 'tenant:acme/bob', 'customer:c-1', 'alice@example.com']) {
      expect(isMemberMailAddress(target)).toBe(true);
      const hold = relaxHold(['/usr/local/bin/eln', 'msg', 'list', '--to', target, '--json'], tempDir);
      expect(hold?.class).toBe('member-mail');

      let spawned = false;
      const spawnFn = (() => { spawned = true; return {} as never; }) as unknown as SpawnFunction;
      expect(() =>
        spawnGateway('/usr/local/bin/eln', ['msg', 'list', '--to', target, '--json'], { cwd: tempDir }, spawnFn),
      ).toThrow('RunShell approval required');
      expect(spawned).toBe(false);
    }

    // Shell-wrapped member mail read is also held.
    expect(relaxHold(['/bin/sh', '-c', 'eln msg list --to=member:bob --json'], tempDir)?.class).toBe('member-mail');

    // End-to-end runShell without signed grant denies member mailbox read.
    const deniedResult = await runShell({
      command: [fakeEln, 'msg', 'list', '--to', 'member:alice', '--json'],
      cwd: tempDir,
      sandbox: 'off',
    });
    expect(deniedResult.outcome).toBe('denied');
  });

  test('operator seat addresses are not misclassified as member mailboxes', () => {
    for (const seat of ['OP', 'TC', 'MK', 'HAND-AGY-4', 'DSP', 'pane:wJ:p4', 'group:hands', 'TC/p4']) {
      expect(isMemberMailAddress(seat)).toBe(false);
      expect(relaxHold(['/usr/local/bin/eln', 'msg', 'list', '--to', seat, '--json'], tempDir)).toBeNull();
    }
  });
});
