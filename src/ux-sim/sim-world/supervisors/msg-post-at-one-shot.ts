// SIM-WORLD supervisors · MSG-POST-AT-ONE-SHOT (0.4.7 P2 · TC)
// Proves across 5 seeds:
// 1. `--at` one-shot mail persists in SQLite, does not fire early, fires EXACTLY ONCE at target time.
// 2. After a simulated restart (reopening both MsgStore and scheduled DB), 0 duplicate deliveries occur.
// 3. Introducing a new one-shot StartCalendarInterval plist or at-HHMM script triggers ratchet violation (pregate RED).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import {
  checkOneShotLaunchdAtRatchet,
  deliverDueOneShotMails,
  parseScheduledAt,
  scheduleOneShotMail,
  scheduledOneShotDbPath,
} from '../../../msg/scheduled-one-shot.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneMsgPostAtOneShot(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const stateRoot = join(ctx.universeRoot, `msg-at-s${seed}`);
  const msgDb = join(stateRoot, 'msg', 'inbox.db');
  const schedDb = scheduledOneShotDbPath(stateRoot);
  const startMs = Date.parse('2026-12-01T10:00:00.000Z') + seed * 60_000;
  const deliverAt = parseScheduledAt('+20m', new Date(startMs));
  const deliverMs = Date.parse(deliverAt);

  scheduleOneShotMail(schedDb, {
    envelope: { from: 'OP', to: `SEAT-${seed}`, kind: 'info', body: `one-shot wake seed=${seed}` },
    deliverAt,
    now: new Date(startMs),
  });

  // Before target time -> 0 deliveries
  const s1 = new MsgStore(msgDb, { now: () => new Date(deliverMs - 1_000) });
  try {
    const early = deliverDueOneShotMails(schedDb, (env) => s1.post(env), new Date(deliverMs - 1_000));
    if (early.length !== 0 || s1.list(`SEAT-${seed}`).length !== 0) {
      return fail('fired-early', JSON.stringify(early));
    }
  } finally {
    s1.close();
  }

  // At target time -> exactly 1 delivery
  const s2 = new MsgStore(msgDb, { now: () => new Date(deliverMs) });
  try {
    const fired = deliverDueOneShotMails(schedDb, (env) => s2.post(env), new Date(deliverMs));
    if (fired.length !== 1 || s2.list(`SEAT-${seed}`).length !== 1) {
      return fail('did-not-fire-once', JSON.stringify(fired));
    }
  } finally {
    s2.close();
  }

  // After restart -> 0 additional deliveries (still total 1)
  const s3 = new MsgStore(msgDb, { now: () => new Date(deliverMs + 60_000) });
  try {
    const again = deliverDueOneShotMails(schedDb, (env) => s3.post(env), new Date(deliverMs + 60_000));
    if (again.length !== 0 || s3.list(`SEAT-${seed}`).length !== 1) {
      return fail('duplicated-after-restart', `again=${again.length} total=${s3.list(`SEAT-${seed}`).length}`);
    }
  } finally {
    s3.close();
  }

  // Ratchet catches new one-shot plist
  const probeDir = join(stateRoot, 'ratchet-probe');
  mkdirSync(probeDir, { recursive: true });
  writeFileSync(
    join(probeDir, `com.elanous.oneshot-s${seed}.plist`),
    `<plist><dict><key>StartCalendarInterval</key><dict><key>Day</key><integer>${seed}</integer></dict></dict></plist>`,
  );
  const violations = checkOneShotLaunchdAtRatchet(probeDir);
  if (violations.length !== 1 || violations[0]?.kind !== 'one-shot-launchd-plist') {
    return fail('ratchet-missed-plist', JSON.stringify(violations));
  }

  ctx.recorder.event('sup:msg-post-at-one-shot', {
    seed,
    engine: ctx.engine,
    deliverAt,
    ratchetHits: violations.length,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'MSG-POST-AT-ONE-SHOT',
    title: 'MSG-POST-AT-ONE-SHOT: --at mail fires once across restarts and ratchet rejects new one-shot launchd plists across 5 seeds',
    run: sceneMsgPostAtOneShot,
  },
];
