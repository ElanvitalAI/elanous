import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PtyControlTarget } from '../pty-shell/registry.js';
import {
  loadSeatStopGuardPolicy,
  readSeatStopAudits,
  resetSeatStopGuardForTesting,
  setSeatForceConfirmHandler,
  setSeatStopAuditSink,
  setSeatStopHandler,
  setSeatStopNotifier,
  type SeatForceConfirmRequest,
  type SeatStopAuditRecord,
  type SeatStopNotice,
} from './seat-stop-port.js';

const previousStateDir = process.env.ELANOUS_STATE_DIR;
const stateDir = mkdtempSync(join(tmpdir(), 'ctl-sender-spoof-test-'));
process.env.ELANOUS_STATE_DIR = stateDir;

// Load pty-manifest before pty-control-ipc so seat-control-cli never sees PTY_CONTROL_STALE_MS in TDZ.
const { ptyManifestDbPath, upsertPtyManifest } = await import('../pty-shell/pty-manifest.js');
const {
  processPtyControlRequests,
  requestRemotePtyControl,
  resetPtyControlIpcForTesting,
} = await import('../pty-shell/pty-control-ipc.js');
const { getPtyControlTarget, registerPtyControlTarget, resetForTesting } = await import('../pty-shell/registry.js');

function fakeTarget(id: string): PtyControlTarget {
  const target: PtyControlTarget = {
    id,
    isAlive: () => true,
    accessMode: 'auto',
    transitionPolicy: 'open',
    setAccessMode(mode) { target.accessMode = mode; return true; },
    canWrite: (actor) => target.accessMode === 'write' && actor === 'human',
    write: () => false,
    resize: () => {},
    kill: () => {},
  };
  return target;
}

beforeEach(() => {
  resetPtyControlIpcForTesting();
  resetSeatStopGuardForTesting();
  resetForTesting();
});

afterAll(() => {
  resetPtyControlIpcForTesting();
  resetSeatStopGuardForTesting();
  resetForTesting();
  if (previousStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = previousStateDir;
  rmSync(stateDir, { recursive: true, force: true });
});

describe('CTL-SENDER-SPOOF-SAME-UID mitigations', () => {
  test('spoofed same-uid sender (mismatched cwd or raw SQLite row) records audit and notifies target seat and OP', async () => {
    const id = `tui:${process.pid}`;
    const unregister = registerPtyControlTarget(fakeTarget(id));
    upsertPtyManifest({ id, kind: 'tui', cmd: 'eln', seat: 'SEAT-ALPHA', workdir: '/seats/SEAT-ALPHA', startedAt: Date.now(), now: Date.now() });

    const audits: SeatStopAuditRecord[] = [];
    const notices: SeatStopNotice[] = [];
    const unbindStop = setSeatStopHandler(async () => 'waiting');
    const unbindAudit = setSeatStopAuditSink((record) => { audits.push(record); });
    const unbindNotice = setSeatStopNotifier((notice) => { notices.push(notice); });

    try {
      // Case A: same-uid process running in SEAT-BETA folder claims sender=OP via IPC.
      const pending = requestRemotePtyControl(id, 'seat-stop', {
        mode: 'quit',
        sender: 'OP',
        requesterPid: process.pid,
        requesterCwd: '/seats/SEAT-BETA',
      });
      await Bun.sleep(60);
      await processPtyControlRequests(getPtyControlTarget, () => false);
      expect(await pending).toEqual({ status: 'success', reason: 'waiting' });

      expect(audits.length).toBe(1);
      expect(audits[0]!.targetSeat).toBe('SEAT-ALPHA');
      expect(audits[0]!.claimedSender).toBe('OP');
      expect(audits[0]!.requesterPid).toBe(process.pid);
      expect(audits[0]!.requesterCwd).toBe('/seats/SEAT-BETA');
      expect(audits[0]!.inferredSeat).toBe('SEAT-BETA');
      expect(audits[0]!.spoofSuspected).toBe(true);
      expect(audits[0]!.outcome).toBe('waiting');

      // Both target seat and OP receive a one-line alert.
      expect(notices.map((n) => n.recipientSeat)).toEqual(['SEAT-ALPHA', 'OP']);
      expect(notices[0]!.line).toContain('target=SEAT-ALPHA');
      expect(notices[0]!.line).toContain('sender=OP');
      expect(notices[0]!.line).toContain('spoof=suspected');

      // Case B: rogue same-uid process inserts directly into pty_control_requests with no pid/cwd.
      const rawReqId = 'raw-spoof-row-1';
      const now = Date.now();
      const rawDb = new Database(ptyManifestDbPath());
      try {
        rawDb.run(
          "INSERT INTO pty_control_requests (request_id, pty_id, action, payload_json, actor, requester_run_id, owner_pid, status, created_at, updated_at) VALUES (?, ?, 'seat-stop', ?, 'human', '', ?, 'pending', ?, ?)",
          [rawReqId, id, JSON.stringify({ mode: 'quit', sender: 'OP' }), process.pid, now, now],
        );
      } finally {
        rawDb.close();
      }
      await processPtyControlRequests(getPtyControlTarget, () => false);

      expect(audits.length).toBe(2);
      expect(audits[1]!.requestId).toBe(rawReqId);
      expect(audits[1]!.requesterPid).toBeNull();
      expect(audits[1]!.requesterCwd).toBeNull();
      expect(audits[1]!.spoofSuspected).toBe(true);

      // Durable JSONL ledger contains both audit entries.
      const persisted = readSeatStopAudits();
      expect(persisted.length).toBe(2);
      expect(persisted[1]!.requestId).toBe(rawReqId);
    } finally {
      unbindNotice();
      unbindAudit();
      unbindStop();
      unregister();
    }
  });

  test('enforces per-seat per-minute rate limit from declarative YAML policy', async () => {
    const policy = loadSeatStopGuardPolicy();
    const id = `tui:${process.pid}`;
    const unregister = registerPtyControlTarget(fakeTarget(id));
    upsertPtyManifest({ id, kind: 'tui', cmd: 'eln', seat: 'SEAT-RATE', workdir: '/seats/SEAT-RATE', startedAt: Date.now(), now: Date.now() });

    const unbindStop = setSeatStopHandler(async () => 'waiting');
    let clockMs = Date.now();

    async function sendOne() {
      const pending = requestRemotePtyControl(id, 'seat-stop', {
        mode: 'quit',
        sender: 'OP',
        requesterPid: process.pid,
        requesterCwd: '/seats/OP',
      });
      await Bun.sleep(60);
      await processPtyControlRequests(getPtyControlTarget, () => false, { now: () => clockMs });
      return pending;
    }

    try {
      for (let i = 0; i < policy.maxStopsPerSeatPerMinute; i += 1) {
        expect(await sendOne()).toEqual({ status: 'success', reason: 'waiting' });
      }
      // Next request within the same minute window must be denied.
      expect(await sendOne()).toEqual({ status: 'denied', reason: 'seat-stop-rate-limited' });

      // Advancing past policy.rateLimitWindowMs re-opens the window.
      clockMs += policy.rateLimitWindowMs + 1;
      expect(await sendOne()).toEqual({ status: 'success', reason: 'waiting' });
    } finally {
      unbindStop();
      unregister();
    }
  });

  test('force mode requires OP/RES-INFRA allowlist AND explicit target-seat human-screen confirmation', async () => {
    const id = `tui:${process.pid}`;
    const unregister = registerPtyControlTarget(fakeTarget(id));
    upsertPtyManifest({ id, kind: 'tui', cmd: 'eln', seat: 'SEAT-FORCE', workdir: '/seats/SEAT-FORCE', startedAt: Date.now(), now: Date.now() });

    const seenModes: string[] = [];
    const seenConfirmPrompts: SeatForceConfirmRequest[] = [];
    const unbindStop = setSeatStopHandler(async (req) => { seenModes.push(req.mode); return 'accepted'; });

    async function sendForce(sender: string, requesterCwd: string) {
      const pending = requestRemotePtyControl(id, 'seat-stop', {
        mode: 'force',
        sender,
        requesterPid: process.pid,
        requesterCwd,
      });
      await Bun.sleep(60);
      await processPtyControlRequests(getPtyControlTarget, () => false);
      return pending;
    }

    try {
      // 1. Self-seat (not OP/RES-INFRA) cannot invoke force even though quit/migrate is allowed for self.
      expect(await sendForce('SEAT-FORCE', '/seats/SEAT-FORCE')).toEqual({
        status: 'denied',
        reason: 'seat-force-not-authorized',
      });

      // 2. OP without any registered human-screen confirmation handler fails closed.
      expect(await sendForce('OP', '/seats/OP')).toEqual({
        status: 'denied',
        reason: 'seat-force-confirmation-required',
      });

      // 3. OP when human-screen confirmation declines fails closed.
      const unbindDecline = setSeatForceConfirmHandler((prompt) => {
        seenConfirmPrompts.push(prompt);
        return false;
      });
      try {
        expect(await sendForce('OP', '/seats/OP')).toEqual({
          status: 'denied',
          reason: 'seat-force-confirmation-declined',
        });
      } finally {
        unbindDecline();
      }
      expect(seenConfirmPrompts.length).toBe(1);
      expect(seenConfirmPrompts[0]!.targetSeat).toBe('SEAT-FORCE');
      expect(seenModes).toEqual([]);

      // 4. OP when human-screen confirmation explicitly approves succeeds and records forceConfirmed=true.
      const audits: SeatStopAuditRecord[] = [];
      const unbindAudit = setSeatStopAuditSink((record) => { audits.push(record); });
      const unbindApprove = setSeatForceConfirmHandler((prompt) => {
        seenConfirmPrompts.push(prompt);
        return true;
      });
      try {
        expect(await sendForce('RES-INFRA', '/seats/RES-INFRA')).toEqual({
          status: 'success',
          reason: 'accepted',
        });
      } finally {
        unbindApprove();
        unbindAudit();
      }
      expect(seenModes).toEqual(['force']);
      expect(audits.length).toBe(1);
      expect(audits[0]!.forceConfirmed).toBe(true);
      expect(audits[0]!.outcome).toBe('accepted');
    } finally {
      unbindStop();
      unregister();
    }
  });
});
