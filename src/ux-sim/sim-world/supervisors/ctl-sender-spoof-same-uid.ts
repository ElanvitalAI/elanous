import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkSeatStopRateLimit,
  confirmSeatForceStop,
  inferSeatFromCwd,
  isForceSenderAllowed,
  isSpoofSuspected,
  loadSeatStopGuardPolicy,
  readSeatStopAudits,
  recordSeatStopAuditAndNotify,
  recordSeatStopRateHit,
  resetSeatStopGuardForTesting,
  setSeatForceConfirmHandler,
  setSeatStopNotifier,
  type SeatStopNotice,
} from '../../../tui/seat-stop-port.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-CTL-SENDER-SPOOF-SAME-UID',
    title: 'CTL-SENDER-SPOOF-SAME-UID: spoof audit+notice, per-seat rate limit, and force confirmation gate',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const scratch = mkdtempSync(join(tmpdir(), `sim-ctl-spoof-s${ctx.seed}-`));
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = scratch;
      resetSeatStopGuardForTesting();

      const notices: SeatStopNotice[] = [];
      const unbindNotice = setSeatStopNotifier((notice) => { notices.push(notice); });
      try {
        const policy = loadSeatStopGuardPolicy();
        const targetSeat = `SEAT-SIM-${ctx.seed}`;
        const spoofCwd = `/seats/SEAT-SPOOF-${ctx.seed}`;
        const inferred = inferSeatFromCwd(spoofCwd);
        const spoof = isSpoofSuspected('OP', { requesterPid: process.pid, requesterCwd: spoofCwd }, inferred);

        // 1. Audit + target & OP notices recorded for spoofed sender.
        const recorded = recordSeatStopAuditAndNotify({
          requestId: `req-spoof-${ctx.seed}`,
          targetSeat,
          mode: 'quit',
          claimedSender: 'OP',
          requesterPid: process.pid,
          requesterCwd: spoofCwd,
          inferredSeat: inferred,
          spoofSuspected: spoof,
          forceConfirmed: null,
          outcome: 'waiting',
        }, policy);

        const persisted = readSeatStopAudits(policy, scratch);
        const recipients = notices.map((n) => n.recipientSeat);

        // 2. Per-seat per-minute cap enforcement.
        const baseClock = Date.now();
        for (let i = 0; i < policy.maxStopsPerSeatPerMinute; i += 1) {
          recordSeatStopRateHit(targetSeat, baseClock + i, policy);
        }
        const blockedRate = checkSeatStopRateLimit(targetSeat, baseClock + policy.maxStopsPerSeatPerMinute, policy);
        const reopenedRate = checkSeatStopRateLimit(targetSeat, baseClock + policy.rateLimitWindowMs + policy.maxStopsPerSeatPerMinute, policy);

        // 3. Force allowlist + human confirmation fail-closed without handler, then confirm with handler.
        const selfForceAllowed = isForceSenderAllowed(targetSeat, policy);
        const opForceAllowed = isForceSenderAllowed('OP', policy);
        const noHandlerConfirm = await confirmSeatForceStop({
          requestId: `req-force-no-${ctx.seed}`,
          targetSeat,
          claimedSender: 'OP',
          requesterPid: process.pid,
          requesterCwd: '/seats/OP',
          inferredSeat: 'OP',
          spoofSuspected: false,
        });
        const unbindConfirm = setSeatForceConfirmHandler(() => true);
        let approvedConfirm: string;
        try {
          approvedConfirm = await confirmSeatForceStop({
            requestId: `req-force-ok-${ctx.seed}`,
            targetSeat,
            claimedSender: 'OP',
            requesterPid: process.pid,
            requesterCwd: '/seats/OP',
            inferredSeat: 'OP',
            spoofSuspected: false,
          });
        } finally {
          unbindConfirm();
        }

        const checks = {
          spoofDetected: spoof === true && recorded.audit.spoofSuspected === true,
          auditPersisted: persisted.length === 1 && persisted[0]!.requestId === `req-spoof-${ctx.seed}`,
          bothNotified: recipients.includes(targetSeat) && recipients.includes(policy.opSeatId),
          rateBlocked: blockedRate.allowed === false,
          rateReopened: reopenedRate.allowed === true,
          forceAllowlist: selfForceAllowed === false && opForceAllowed === true,
          forceConfirmGate: noHandlerConfirm === 'no-confirm-handler' && approvedConfirm === 'confirmed',
        };

        ctx.recorder.event('ctl-sender-spoof.verified', {
          seed: ctx.seed,
          engine: ctx.engine,
          checks,
        });

        if (!Object.values(checks).every(Boolean)) {
          return { ok: false, reason: 'ctl-sender-spoof-sim-failed', diff: JSON.stringify(checks) };
        }
        return { ok: true };
      } finally {
        unbindNotice();
        resetSeatStopGuardForTesting();
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
