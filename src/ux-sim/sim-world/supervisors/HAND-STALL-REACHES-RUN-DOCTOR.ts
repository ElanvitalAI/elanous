import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openMsgStore } from '../../../msg/msg-store.js';
import { appendMessage, createSession } from '../../../session/index.js';
import { createInputLagRepair, repairInputLag } from '../../../tui/input-lag-repair.js';
import { LOOP_STALL_MS } from '../../../tui/loop-watchdog.js';
import { CHAT_DEFAULTS } from '../../../user-config/chat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeFailingDeps(mailPath: string) {
  return {
    mailPath,
    config: { ...CHAT_DEFAULTS.autoCompact, preserveLastN: 4 },
    provider: {
      getContextWindow: () => 32_000,
      getAutoCompactThreshold: () => 0.8,
      async summarize(): Promise<never> {
        throw new Error('Synthetic summarizer unavailable');
      },
    },
  };
}

function createStalledHand(sessionsRoot: string, label: string): string {
  const sessionId = createSession({ source: 'tui' }, sessionsRoot).id;
  const ts = new Date().toISOString();
  appendMessage(sessionId, { role: 'user', content: `Hand ${label} work`, ts }, sessionsRoot);
  for (let i = 0; i < 10; i++) {
    appendMessage(sessionId, { role: 'assistant', content: `step ${i} ${'work '.repeat(40)}`, ts }, sessionsRoot);
  }
  return sessionId;
}

function restartLines(sessionId: string, count: number, hoursAgo: number): string {
  const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  return Array.from({ length: count }, () => JSON.stringify({
    event: 'tui.loop-stall',
    kind: 'hard',
    at,
    sessionId,
    restart: 'exec-resume',
  })).join('\n') + '\n';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-STALL-REACHES-RUN-DOCTOR',
  title: 'Recurring hand stall alert routes to RUN-DOCTOR once per hand per day, plus once on restart storm',
  async run(ctx) {
    const runRoot = mkdtempSync(join(ctx.universeRoot, `seed-${ctx.seed}-`));
    const sessionsRoot = join(runRoot, 'sessions');
    const mailPath = join(runRoot, 'alerts.db');
    const diagDir = join(runRoot, 'tui-loop-stall');
    const loopStallFile = join(diagDir, 'loop-stall.jsonl');
    const previousRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = sessionsRoot;

    try {
      const handA = createStalledHand(sessionsRoot, 'A');
      const handB = createStalledHand(sessionsRoot, 'B');
      mkdirSync(diagDir, { recursive: true });
      // 10 restarts in the last 24h (at the limit, not over) + 30 old restarts (25h ago, outside 24h window).
      writeFileSync(loopStallFile, restartLines(handA, 10, 1) + restartLines(handA, 30, 25));

      let clock = 0;
      const lag = createInputLagRepair(() => clock);
      const stallMs = LOOP_STALL_MS + 1000 + ctx.seed * 100;
      lag.noteStall(handA, stallMs);
      const triggerA = lag.claim(handA);
      if (!triggerA) return simWorldFailure(`C1: expected stall trigger for ${handA}`);

      const deps = makeFailingDeps(mailPath);
      const firstA = await repairInputLag({ stateRoot: runRoot, sessionId: handA, ...triggerA }, deps);
      if (firstA.fired) return simWorldFailure('C1: expected repairInputLag to fail when summarizer fails');

      // C1: Hand stall alert must reach RUN-DOCTOR, not COS or OP.
      {
        const mail = openMsgStore(mailPath);
        try {
          const cosMails = mail.list('COS');
          const opMails = mail.list('OP');
          const doctorMails = mail.list('RUN-DOCTOR');
          ctx.recorder.event('hand-stall.c1.routing', {
            cos: cosMails.length,
            op: opMails.length,
            runDoctor: doctorMails.length,
          });
          if (cosMails.length !== 0) {
            return simWorldFailure(`C1: expected 0 mails to COS, got ${cosMails.length}`);
          }
          if (opMails.length !== 0) {
            return simWorldFailure(`C1: expected 0 mails to OP, got ${opMails.length}`);
          }
          if (doctorMails.length !== 1) {
            return simWorldFailure(`C1: expected 1 mail to RUN-DOCTOR, got ${doctorMails.length}`);
          }
          const m = doctorMails[0]!;
          if (m.from !== 'GUARDIAN' || m.to !== 'RUN-DOCTOR' || m.kind !== 'alert' || m.intent !== 'request') {
            return simWorldFailure(`C1: unexpected mail envelope ${JSON.stringify({ from: m.from, to: m.to, kind: m.kind, intent: m.intent })}`);
          }
        } finally {
          mail.close();
        }
      }

      // E1: Same hand on the same day produces only one mail, even across repeated failed repairs; another hand gets its own mail.
      clock += 700_000;
      lag.noteStall(handA, stallMs + 100);
      const triggerA2 = lag.claim(handA);
      if (!triggerA2) return simWorldFailure(`E1: expected second stall trigger for ${handA}`);
      await repairInputLag({ stateRoot: runRoot, sessionId: handA, ...triggerA2 }, deps);
      await repairInputLag({ stateRoot: runRoot, sessionId: handA, stallMs }, deps);

      {
        const mail = openMsgStore(mailPath);
        try {
          const doctorMails = mail.list('RUN-DOCTOR');
          const handAMails = doctorMails.filter(m => m.body.includes(handA));
          ctx.recorder.event('hand-stall.e1.same-hand-dedup', {
            handAMails: handAMails.length,
            totalDoctorMails: doctorMails.length,
          });
          if (handAMails.length !== 1) {
            return simWorldFailure(`E1: expected 1 mail for same hand ${handA} in a day, got ${handAMails.length}`);
          }
        } finally {
          mail.close();
        }
      }

      // E1 partial: when a hand first fails during a storm, repeated failures still send only one mail.
      // The plain-then-storm case remains a product gap: it sends two mails.
      {
        const stormRoot = join(runRoot, 'storm-first');
        const stormDir = join(stormRoot, 'tui-loop-stall');
        const stormMailPath = join(stormRoot, 'alerts.db');
        const stormHand = createStalledHand(sessionsRoot, 'storm-first');
        mkdirSync(stormDir, { recursive: true });
        writeFileSync(join(stormDir, 'loop-stall.jsonl'), restartLines(stormHand, 11, 1));
        const stormDeps = makeFailingDeps(stormMailPath);
        await repairInputLag({ stateRoot: stormRoot, sessionId: stormHand, stallMs }, stormDeps);
        await repairInputLag({ stateRoot: stormRoot, sessionId: stormHand, stallMs }, stormDeps);
        const mail = openMsgStore(stormMailPath);
        try {
          const handMails = mail.list('RUN-DOCTOR').filter(m => m.body.includes(stormHand));
          if (handMails.length !== 1) {
            return simWorldFailure(`E1: expected 1 mail for the same hand after repeated storm failures in one day, got ${handMails.length}`);
          }
        } finally {
          mail.close();
        }
      }

      // Another hand on the same day receives its own single mail.
      await repairInputLag({ stateRoot: runRoot, sessionId: handB, stallMs }, deps);
      await repairInputLag({ stateRoot: runRoot, sessionId: handB, stallMs }, deps);

      // U1: Daily mail count after install: <=10 restarts -> 1 mail/hand; >10 restarts in 24h -> 1 extra restart-storm mail (2 total for handA, 3 total overall).
      writeFileSync(loopStallFile, restartLines(handA, 11, 1) + restartLines(handA, 30, 25));
      await repairInputLag({ stateRoot: runRoot, sessionId: handA, stallMs }, deps);
      await repairInputLag({ stateRoot: runRoot, sessionId: handA, stallMs }, deps);

      {
        const mail = openMsgStore(mailPath);
        try {
          const doctorMails = mail.list('RUN-DOCTOR');
          const handAMails = doctorMails.filter(m => m.body.includes(handA));
          const handBMails = doctorMails.filter(m => m.body.includes(handB));
          const restartMails = handAMails.filter(m => m.body.includes('restarted 11 times in 24 h (limit 10)'));
          ctx.recorder.event('hand-stall.u1.daily-mail-count', {
            handAMails: handAMails.length,
            handBMails: handBMails.length,
            restartMails: restartMails.length,
            totalDoctorMails: doctorMails.length,
            cosMails: mail.list('COS').length,
          });
          if (handAMails.length !== 2 || restartMails.length !== 1) {
            return simWorldFailure(`U1: expected 2 mails for ${handA} (1 plain + 1 restart storm), got ${handAMails.length} (restart=${restartMails.length})`);
          }
          if (handBMails.length !== 1) {
            return simWorldFailure(`U1: expected 1 mail for ${handB}, got ${handBMails.length}`);
          }
          if (doctorMails.length !== 3) {
            return simWorldFailure(`U1: expected 3 total RUN-DOCTOR mails in a day, got ${doctorMails.length}`);
          }
        } finally {
          mail.close();
        }
      }

      return { ok: true };
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previousRoot;
    }
  },
}];
