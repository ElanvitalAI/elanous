// SIM-WORLD supervisors · MEMBER-PERKS-SYNC (0.4.5 P0 · PLAN-DESKTOP-DEC-FEB-1203 §71-79 «비밀 관리·회원 특권»):
// The member perks sync ladder for the desktop member scene (windows/darwin · 8GB+ · 구독 1 ·
// 회원 금고). Verifies, per seed 1..5 on both engines:
//   1) the sim-only sync record (profile → paste-to-vault → vault-inject → redaction →
//      login-keeping → perks table → new-pc-restore) advances in order with per-stage events;
//   2) every violation record (non-desktop os, under-8GB, multi-subscription, missing vault,
//      echoed secret, raw leftovers, broken redaction, wrong relogin count, incomplete perks,
//      missing/invalid pubkey fingerprint, over-cap machines, raw secret in transit, sim-prefixed
//      restore id, over-5-minute restore) fails closed at its stage — run() stops at the first
//      failure and the verdict never passes;
//   3) sim honesty: the live-restore step itself is only reachable with a live-issued id — a
//      sim run must stop at new-pc-restore with verdict 'incomplete' (시뮬은 실기를 주장하지
//      않는다), while a live-issued record with a within-budget restore PASSes.
import {
  createMemberPerksSync,
  MEMBER_PERKS_SYNC_PERKS,
  type MemberPerksSyncStage,
} from '../../../../apps/desktop/src/member-perks-sync.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const PROFILE_STEP = { os: 'windows', ramGb: 16, subscriptions: 1, vaultPresent: true };

const PUBKEY_FINGERPRINT = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // 43 base64 chars

const SIM_STEPS: readonly unknown[] = [
  PROFILE_STEP,
  { pastedKey: true, secretName: 'codex-api-key', valueStoredInVault: true, valueEchoed: false },
  { injected: true, rawLeftInFile: false, rawLeftInEnv: false, rawLeftInChat: false },
  { redactionWorked: true, terminalSample: 'build ok — token sk-abcdefgh12345678 masked' },
  { loginKept: true, expiryDetected: true, reloginCount: 1 },
  { perksVerified: [...MEMBER_PERKS_SYNC_PERKS] },
  {
    newPcLoginOnly: true,
    pubKeyFingerprint: PUBKEY_FINGERPRINT,
    machinesSynced: 2,
    rawSecretInTransit: false,
  },
];

interface FailRecord {
  readonly label: string;
  readonly steps: readonly unknown[];
}

const failRecords: readonly FailRecord[] = [
  {
    label: 'non-desktop-os',
    steps: [{ os: 'linux', ramGb: 16, subscriptions: 1, vaultPresent: true }],
  },
  {
    label: 'under-8gb-profile',
    steps: [{ os: 'windows', ramGb: 4, subscriptions: 1, vaultPresent: true }],
  },
  {
    label: 'multi-subscription-profile',
    steps: [{ os: 'windows', ramGb: 16, subscriptions: 3, vaultPresent: true }],
  },
  {
    label: 'missing-vault',
    steps: [{ os: 'windows', ramGb: 16, subscriptions: 1, vaultPresent: false }],
  },
  {
    label: 'echoed-secret-value',
    steps: [
      PROFILE_STEP,
      { pastedKey: true, secretName: 'codex-api-key', valueStoredInVault: true, valueEchoed: true },
    ],
  },
  {
    label: 'raw-left-in-file',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      { injected: true, rawLeftInFile: true, rawLeftInEnv: false, rawLeftInChat: false },
    ],
  },
  {
    label: 'raw-left-in-env',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      { injected: true, rawLeftInFile: false, rawLeftInEnv: true, rawLeftInChat: false },
    ],
  },
  {
    label: 'raw-left-in-chat',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      { injected: true, rawLeftInFile: false, rawLeftInEnv: false, rawLeftInChat: true },
    ],
  },
  {
    label: 'broken-redaction',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      { redactionWorked: false, terminalSample: 'token sk-abcdefgh12345678' },
    ],
  },
  {
    label: 'no-expiry-detection',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      { loginKept: true, expiryDetected: false, reloginCount: 1 },
    ],
  },
  {
    label: 'double-relogin',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      { loginKept: true, expiryDetected: true, reloginCount: 2 },
    ],
  },
  {
    label: 'incomplete-perks-table',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      { perksVerified: [...MEMBER_PERKS_SYNC_PERKS].slice(0, 6) },
    ],
  },
  {
    label: 'not-login-only-restore',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      { ...SIM_STEPS[6]!, newPcLoginOnly: false },
    ],
  },
  {
    label: 'missing-pubkey-fingerprint',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      { ...SIM_STEPS[6]!, pubKeyFingerprint: '' },
    ],
  },
  {
    label: 'invalid-pubkey-format',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      { ...SIM_STEPS[6]!, pubKeyFingerprint: 'MD5:abc' },
    ],
  },
  {
    label: 'over-cap-machines',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      { ...SIM_STEPS[6]!, machinesSynced: 6 },
    ],
  },
  {
    label: 'raw-secret-in-transit',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      { ...SIM_STEPS[6]!, rawSecretInTransit: true },
    ],
  },
  {
    label: 'sim-prefixed-restore-id',
    steps: [
      ...SIM_STEPS,
      { liveRestoreId: 'sim-seed-1-fake', liveRestoreOk: true, restoreMs: 120_000 },
    ],
  },
  {
    label: 'over-5min-restore',
    steps: [
      ...SIM_STEPS,
      { liveRestoreId: 'live-2026-12-30-member-042', liveRestoreOk: true, restoreMs: 300_001 },
    ],
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MEMBER-PERKS-SYNC',
    title:
      'MEMBER-PERKS-SYNC: 회원 특권 동기화 래더 — paste-to-vault → inject-only → redaction → login-keeping → perks table → new-pc-restore with fail-closed rejections; sim never claims the live restore',
    async run(ctx) {
      // 1. Sim-only sync: all sim stages advance in order, stop before the live restore.
      const ladder = createMemberPerksSync();
      const simRun = ladder.run(SIM_STEPS);
      if (!simRun.ok) return fail('sim-run', `seed ${ctx.seed}: ${simRun.reason ?? '(no reason)'}`);
      if (ladder.state.stage !== 'new-pc-restore') {
        return fail(
          'sim-stage',
          `seed ${ctx.seed}: stage=${ladder.state.stage} expected=new-pc-restore (시뮬은 실기 직전에 멈춘다)`,
        );
      }
      const expectedStages: readonly MemberPerksSyncStage[] = [
        'profile-checked',
        'paste-to-vault',
        'vault-inject',
        'redaction-verified',
        'login-keeping',
        'perks-verified',
        'new-pc-restore',
      ];
      if (JSON.stringify(ladder.state.events.map((e) => e.stage)) !== JSON.stringify(expectedStages)) {
        return fail('sim-events', `seed ${ctx.seed}: ${JSON.stringify(ladder.state.events.map((e) => e.stage))}`);
      }
      const simVerdict = ladder.verdict();
      if (simVerdict.ok) {
        return fail('sim-honesty', `seed ${ctx.seed}: sim-only run must never PASS (시뮬은 실기를 주장하지 않는다)`);
      }

      // 2. Live-issued record with a within-budget restore PASSes.
      const liveLadder = createMemberPerksSync();
      const liveRun = liveLadder.run([
        ...SIM_STEPS,
        {
          liveRestoreId: `live-restore-2026-12-30-member-${ctx.seed}`,
          liveRestoreOk: true,
          restoreMs: 150_000 + ctx.seed * 10_000,
        },
      ]);
      if (!liveRun.ok) return fail('live-run', `seed ${ctx.seed}: ${liveRun.reason ?? '(no reason)'}`);
      const liveVerdict = liveLadder.verdict();
      if (!liveVerdict.ok) {
        return fail('live-verdict', `seed ${ctx.seed}: ${liveVerdict.reason ?? '(no reason)'}`);
      }
      if (liveVerdict.perks !== MEMBER_PERKS_SYNC_PERKS.length) {
        return fail('live-perks', `seed ${ctx.seed}: perks=${liveVerdict.perks}`);
      }

      // 3. Fail-closed: each violation stops the ladder at the first failing step.
      for (const record of failRecords) {
        const bad = createMemberPerksSync();
        const run = bad.run(record.steps);
        if (run.ok) return fail('fail-open', `seed ${ctx.seed} ${record.label}: expected rejection, got ok`);
        if (bad.verdict().ok) {
          return fail('fail-verdict-passed', `seed ${ctx.seed} ${record.label}: verdict must not pass`);
        }
        const stages: readonly MemberPerksSyncStage[] = [
          'ready',
          'profile-checked',
          'paste-to-vault',
          'vault-inject',
          'redaction-verified',
          'login-keeping',
          'perks-verified',
          'new-pc-restore',
        ];
        const expectedStage = stages[record.steps.length - 1]!;

        if (bad.state.stage !== expectedStage) {
          return fail(
            'fail-stage-advanced',
            `seed ${ctx.seed} ${record.label}: stage=${bad.state.stage} expected=${expectedStage} reason=${run.reason ?? '(none)'}`,
          );
        }
      }

      ctx.recorder.event('sup:member-perks-sync', {
        seed: ctx.seed,
        perks: MEMBER_PERKS_SYNC_PERKS.length,
        failClosed: failRecords.length,
        liveRestoreSimClaim: 'rejected',
      });
      return { ok: true };
    },
  },
];
