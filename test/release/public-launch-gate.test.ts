import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  approvePublicLaunchGate,
  evaluatePublicLaunchGate,
  evaluatePublicLaunchGateDir,
  PUBLIC_LAUNCH_PREREQUISITE_IDS,
  publishPublicPost,
  REQUIRED_MK_INFOGRAPHIC_PATH,
  type PublicLaunchGateInput,
  type PublicLaunchReceipt,
} from '../../src/release/public-launch-gate.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeValidReceipts(releaseId = '0.4.5'): PublicLaunchReceipt[] {
  const recordedDuration = 1;
  const verifiedAt = '2026-12-04T12:00:00.000Z';
  const sharedSha = 'a1b2c3d4e5f6789012345678901234567890abcd';
  return [
    {
      id: 'ZERO-BASE-CODEX-REAL-TEST',
      releaseId,
      status: 'green',
      receiptId: 'rcpt-zerobase-045',
      verifiedAt,
      realRunEvidence: {
        source: 'real',
        runs: (['mac', 'windows'] as const).map(os => ({
          os, machine: os === 'mac' ? 'MacBook' : 'ELN-BARE-W11',
          cleanProvenance: 'evidence/reset.log', account: { purpose: 'test', membership: 'ordinary' },
          installation: { version: releaseId, sha: sharedSha }, recording: 'evidence/recording.mp4',
          stages: ['install', 'codex-login', 'first-task', 'elan-operation'].map(name => ({
            name,
            completed: true,
            minutes: recordedDuration,
            clicks: 1,
            commands: [{ command: 'test', exitCode: 0 }],
          })),
          defects: [],
        })),
      },
      machines: [
        {
          os: 'mac',
          cleanMachine: true,
          freshAccount: true,
          steps: ['install', 'codex-login', 'first-task', 'elan-operation'],
          blockers: 0,
          recordingRef: 'recordings/0.4.5/mac-zerobase.mp4',
        },
        {
          os: 'windows',
          cleanMachine: true,
          freshAccount: true,
          steps: ['install', 'codex-login', 'first-task', 'elan-operation'],
          blockers: 0,
          recordingRef: 'recordings/0.4.5/win-zerobase.mp4',
        },
      ],
    },
    {
      id: 'DESKTOP-WIN-BUILD',
      releaseId,
      status: 'green',
      receiptId: 'rcpt-win-045',
      verifiedAt,
      artifact: {
        platform: 'windows',
        version: releaseId,
        sha: sharedSha,
        artifactUrl: 'https://downloads.elanous.ai/releases/0.4.5/Elanous-0.4.5-win-x64.exe',
        urlLive: true,
      },
    },
    {
      id: 'DESKTOP-MAC-RELEASE',
      releaseId,
      status: 'green',
      receiptId: 'rcpt-mac-045',
      verifiedAt,
      artifact: {
        platform: 'mac',
        version: releaseId,
        sha: sharedSha,
        artifactUrl: 'https://downloads.elanous.ai/releases/0.4.5/Elanous-0.4.5-mac-arm64.dmg',
        urlLive: true,
      },
    },
    {
      id: 'GENERAL-SIGNUP',
      releaseId,
      status: 'green',
      receiptId: 'rcpt-general-signup-045',
      verifiedAt,
      open: true,
      emailSupported: true,
      termsSupported: true,
    },
    {
      id: 'ENTERPRISE-SIGNUP',
      releaseId,
      status: 'green',
      receiptId: 'rcpt-ent-signup-045',
      verifiedAt,
      entOrgLedgerIntegrated: true,
      signupCodeEqualsEnterpriseCode: true,
      adminSupported: true,
    },
    {
      id: 'MEMBER-JOIN-ENTERPRISE-WORKSPACE',
      releaseId,
      status: 'green',
      receiptId: 'rcpt-member-join-045',
      verifiedAt,
      generalMemberCanJoin: true,
    },
    {
      id: 'MK-LAUNCH-KIT',
      releaseId,
      status: 'green',
      receiptId: 'rcpt-mk-kit-045',
      verifiedAt,
      infographicPath: REQUIRED_MK_INFOGRAPHIC_PATH,
      linkedInSchedule: [
        { brand: 'elanus', lang: 'ko', dayOffset: 0 },
        { brand: 'elanus', lang: 'en', dayOffset: 1 },
        { brand: 'elan', lang: 'ko', dayOffset: 3 },
        { brand: 'elan', lang: 'en', dayOffset: 4 },
      ],
    },
  ];
}

describe('PUBLIC-LAUNCH-GATE', () => {
  test('DESKTOP-SELF-DOCTOR-ON-LAUNCH-7 rejects build-config-only evidence at approval', () => {
    const result = approvePublicLaunchGate({
      releaseId: '0.4.7',
      receipts: makeValidReceipts('0.4.7'),
    }, '2026-12-04T13:00:00.000Z');
    expect(result.ok).toBe(false);
    expect(result.verdict.prerequisites['DESKTOP-MAC-RELEASE'].problems).toEqual([
      'DESKTOP-SELF-DOCTOR-ON-LAUNCH-7: clean-Mac runtime receipt required',
    ]);
  });

  test('blocks when any prerequisite receipt is missing or not green for the same release', () => {
    for (const missingId of PUBLIC_LAUNCH_PREREQUISITE_IDS) {
      const verdict = evaluatePublicLaunchGate({
        releaseId: '0.4.5',
        receipts: makeValidReceipts('0.4.5').filter((r) => r.id !== missingId),
        approved: false,
        publicPostCount: 0,
      });
      expect(verdict.status).toBe('blocked');
      expect(verdict.prerequisitesGreen).toBe(false);
      expect(verdict.canApprove).toBe(false);
      expect(verdict.prerequisites[missingId].ok).toBe(false);
    }

    const yellowReceipts = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'GENERAL-SIGNUP' ? { ...r, status: 'yellow' as const } : r,
    );
    const yellowVerdict = evaluatePublicLaunchGate({
      releaseId: '0.4.5',
      receipts: yellowReceipts,
      approved: true,
      approvedAt: '2026-12-04T13:00:00.000Z',
      publicPostCount: 0,
    });
    expect(yellowVerdict.status).toBe('blocked');
    expect(yellowVerdict.prerequisites['GENERAL-SIGNUP'].ok).toBe(false);
    expect(yellowVerdict.canPublishPublicPosts).toBe(false);
  });

  test('rejects receipts linked to a different release id', () => {
    const mixedReceipts = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'MK-LAUNCH-KIT' ? { ...r, releaseId: '0.4.4' } : r,
    );
    const verdict = evaluatePublicLaunchGate({
      releaseId: '0.4.5',
      receipts: mixedReceipts,
      approved: false,
      publicPostCount: 0,
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.prerequisitesGreen).toBe(false);
    expect(verdict.prerequisites['MK-LAUNCH-KIT'].ok).toBe(false);
    expect(verdict.prerequisites['MK-LAUNCH-KIT'].problems.some((p) => p.includes('cross-release'))).toBe(true);
  });

  test('enforces ZERO-BASE-CODEX-REAL-TEST clean Mac+Windows, fresh accounts, 0 blockers, recording, and all 4 steps', () => {
    const missingWin = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'ZERO-BASE-CODEX-REAL-TEST' ? { ...r, machines: r.machines.filter((m) => m.os === 'mac') } : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: missingWin }).prerequisites['ZERO-BASE-CODEX-REAL-TEST'].ok).toBe(false);

    const hasBlocker = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'ZERO-BASE-CODEX-REAL-TEST'
        ? { ...r, machines: r.machines.map((m) => (m.os === 'windows' ? { ...m, blockers: 1 } : m)) }
        : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: hasBlocker }).prerequisites['ZERO-BASE-CODEX-REAL-TEST'].ok).toBe(false);

    const missingStep = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'ZERO-BASE-CODEX-REAL-TEST'
        ? {
            ...r,
            machines: r.machines.map((m) =>
              m.os === 'mac' ? { ...m, steps: ['install', 'codex-login', 'first-task'] as const } : m,
            ),
          }
        : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: missingStep }).prerequisites['ZERO-BASE-CODEX-REAL-TEST'].ok).toBe(false);

    const missingRecording = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'ZERO-BASE-CODEX-REAL-TEST'
        ? { ...r, machines: r.machines.map((m) => (m.os === 'mac' ? { ...m, recordingRef: '' } : m)) }
        : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: missingRecording }).prerequisites['ZERO-BASE-CODEX-REAL-TEST'].ok).toBe(false);
  });

  for (const os of ['mac', 'windows'] as const) {
    test(`binds ${os} installation evidence to the release and desktop SHA`, () => {
      const receipts = makeValidReceipts();
      const check = () => evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts, approved: true });
      expect(check().canPublishPublicPosts).toBe(true);
      const zero = receipts.find(r => r.id === 'ZERO-BASE-CODEX-REAL-TEST')!;
      const evidence = zero.realRunEvidence as { runs: { os: string; installation: { version: string; sha: string } }[] };
      const installed = evidence.runs.find(run => run.os === os)!.installation;
      installed.version = '0.4.4';
      expect(check().prerequisites['ZERO-BASE-CODEX-REAL-TEST'].ok).toBe(false);
      expect(check().canPublishPublicPosts).toBe(false);
      installed.version = '0.4.5';
      installed.sha = 'ffffffffffffffffffffffffffffffffffffffff';
      expect(check().prerequisites['ZERO-BASE-CODEX-REAL-TEST'].ok).toBe(false);
      expect(check().canPublishPublicPosts).toBe(false);
    });
  }

  test('blocks legacy and synthetic zero-base evidence', () => {
    for (const evidence of [undefined, { source: 'synthetic', runs: [] }]) {
      const receipts = makeValidReceipts().map(r => r.id === 'ZERO-BASE-CODEX-REAL-TEST' ? { ...r, realRunEvidence: evidence } : r);
      expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts }).prerequisites['ZERO-BASE-CODEX-REAL-TEST'].ok).toBe(false);
    }
  });

  test('enforces Mac and Windows matching version, matching SHA, and live artifact URLs', () => {
    const shaMismatch = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'DESKTOP-MAC-RELEASE'
        ? { ...r, artifact: { ...r.artifact, sha: 'ffffffffffffffffffffffffffffffffffffffff' } }
        : r,
    );
    const shaVerdict = evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: shaMismatch });
    expect(shaVerdict.prerequisites['ZERO-BASE-CODEX-REAL-TEST'].problems).toEqual([
      'ZERO-BASE-CODEX-REAL-TEST mac: installation SHA does not match the desktop artifact',
    ]);
    expect(shaVerdict.status).toBe('blocked');
    expect(shaVerdict.desktopCoherence.ok).toBe(false);
    expect(shaVerdict.desktopCoherence.problems.some((p) => p.includes('SHA mismatch'))).toBe(true);

    const versionMismatch = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'DESKTOP-WIN-BUILD' ? { ...r, artifact: { ...r.artifact, version: '0.4.4' } } : r,
    );
    const versionVerdict = evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: versionMismatch });
    expect(versionVerdict.prerequisites['ZERO-BASE-CODEX-REAL-TEST'].problems).toEqual([
      'ZERO-BASE-CODEX-REAL-TEST windows: installation version does not match the release and desktop artifact',
    ]);
    expect(versionVerdict.status).toBe('blocked');
    expect(versionVerdict.desktopCoherence.ok).toBe(false);

    const deadUrl = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'DESKTOP-WIN-BUILD' ? { ...r, artifact: { ...r.artifact, artifactUrl: '' } } : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: deadUrl }).desktopCoherence.ok).toBe(false);

    const probeFail = evaluatePublicLaunchGate(
      { releaseId: '0.4.5', receipts: makeValidReceipts('0.4.5') },
      { checkArtifactUrlLive: (_url, platform) => platform === 'mac' },
    );
    expect(probeFail.desktopCoherence.ok).toBe(false);
    expect(probeFail.prerequisites['DESKTOP-WIN-BUILD'].ok).toBe(false);
  });

  test('validates general signup, enterprise signup (ENT-ORG-LEDGER/code/ADMIN), and member join', () => {
    const badGeneral = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'GENERAL-SIGNUP' ? { ...r, termsSupported: false } : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: badGeneral }).prerequisites['GENERAL-SIGNUP'].ok).toBe(false);

    const badEnt = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'ENTERPRISE-SIGNUP' ? { ...r, adminSupported: false } : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: badEnt }).prerequisites['ENTERPRISE-SIGNUP'].ok).toBe(false);

    const badJoin = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'MEMBER-JOIN-ENTERPRISE-WORKSPACE' ? { ...r, generalMemberCanJoin: false } : r,
    );
    expect(
      evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: badJoin }).prerequisites['MEMBER-JOIN-ENTERPRISE-WORKSPACE'].ok,
    ).toBe(false);
  });

  test('validates MK infographic path and LinkedIn schedule order (ko->next day en, elanus->3-5d elan)', () => {
    const wrongInfographic = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'MK-LAUNCH-KIT' ? { ...r, infographicPath: 'seat-state/OP/wrong.png' } : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: wrongInfographic }).prerequisites['MK-LAUNCH-KIT'].ok).toBe(false);

    const badOrderEnSameDay = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'MK-LAUNCH-KIT'
        ? {
            ...r,
            linkedInSchedule: [
              { brand: 'elanus' as const, lang: 'ko' as const, dayOffset: 0 },
              { brand: 'elanus' as const, lang: 'en' as const, dayOffset: 0 },
              { brand: 'elan' as const, lang: 'ko' as const, dayOffset: 3 },
              { brand: 'elan' as const, lang: 'en' as const, dayOffset: 4 },
            ],
          }
        : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: badOrderEnSameDay }).prerequisites['MK-LAUNCH-KIT'].ok).toBe(false);

    const tooEarlyElan = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'MK-LAUNCH-KIT'
        ? {
            ...r,
            linkedInSchedule: [
              { brand: 'elanus' as const, lang: 'ko' as const, dayOffset: 0 },
              { brand: 'elanus' as const, lang: 'en' as const, dayOffset: 1 },
              { brand: 'elan' as const, lang: 'ko' as const, dayOffset: 2 },
              { brand: 'elan' as const, lang: 'en' as const, dayOffset: 3 },
            ],
          }
        : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: tooEarlyElan }).prerequisites['MK-LAUNCH-KIT'].ok).toBe(false);

    const validLagFiveDays = makeValidReceipts('0.4.5').map((r) =>
      r.id === 'MK-LAUNCH-KIT'
        ? {
            ...r,
            linkedInSchedule: [
              { brand: 'elanus' as const, lang: 'ko' as const, dayOffset: 0 },
              { brand: 'elanus' as const, lang: 'en' as const, dayOffset: 1 },
              { brand: 'elan' as const, lang: 'ko' as const, dayOffset: 5 },
              { brand: 'elan' as const, lang: 'en' as const, dayOffset: 6 },
            ],
          }
        : r,
    );
    expect(evaluatePublicLaunchGate({ releaseId: '0.4.5', receipts: validLagFiveDays }).prerequisites['MK-LAUNCH-KIT'].ok).toBe(true);
  });

  test('enforces pre-approval zero public post invariant and flips to green only on approval with all green', () => {
    const receipts = makeValidReceipts('0.4.5');
    const preApprovalInput: PublicLaunchGateInput = {
      releaseId: '0.4.5',
      receipts,
      approved: false,
      publicPosts: [],
    };
    const preVerdict = evaluatePublicLaunchGate(preApprovalInput);
    expect(preVerdict.status).toBe('blocked');
    expect(preVerdict.prerequisitesGreen).toBe(true);
    expect(preVerdict.canApprove).toBe(true);
    expect(preVerdict.canPublishPublicPosts).toBe(false);
    expect(preVerdict.preApprovalPublicPostCount).toBe(0);

    // Pre-approval post violates invariant and blocks approval.
    const violated = evaluatePublicLaunchGate({
      ...preApprovalInput,
      publicPostCount: 1,
    });
    expect(violated.status).toBe('blocked');
    expect(violated.preApprovalViolation).toBe(true);
    expect(violated.canApprove).toBe(false);

    const refusedWithMissing = approvePublicLaunchGate(
      { releaseId: '0.4.5', receipts: receipts.filter((r) => r.id !== 'ENTERPRISE-SIGNUP'), approved: false, publicPosts: [] },
      '2026-12-04T13:00:00.000Z',
    );
    expect(refusedWithMissing.ok).toBe(false);

    const blockedPost = publishPublicPost(preApprovalInput, {
      id: 'li-1',
      channel: 'linkedin',
      brand: 'elanus',
      lang: 'ko',
      publishedAt: '2026-12-04T13:01:00.000Z',
      releaseId: '0.4.5',
    });
    expect(blockedPost.ok).toBe(false);

    const approved = approvePublicLaunchGate(preApprovalInput, '2026-12-04T13:00:00.000Z');
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.verdict.status).toBe('green');
    expect(approved.verdict.canPublishPublicPosts).toBe(true);

    const published = publishPublicPost(approved.state, {
      id: 'li-1',
      channel: 'linkedin',
      brand: 'elanus',
      lang: 'ko',
      publishedAt: '2026-12-04T13:05:00.000Z',
      releaseId: '0.4.5',
    });
    expect(published.ok).toBe(true);
    if (!published.ok) return;
    expect(published.verdict.status).toBe('green');
    expect(published.verdict.preApprovalPublicPostCount).toBe(0);
  });

  test('loads receipts, infographic file, approval, and public posts from a directory ledger', () => {
    const dir = makeTempDir('public-launch-gate-');
    const infoDir = join(dir, 'seat-state', 'OP', 'evidence', '20261202');
    mkdirSync(infoDir, { recursive: true });
    writeFileSync(join(infoDir, 'elan-infographic-v1.png'), 'PNG-FAKE-BYTES');
    writeFileSync(join(dir, 'receipts.json'), JSON.stringify(makeValidReceipts('0.4.5'), null, 2));
    writeFileSync(join(dir, 'approval.json'), JSON.stringify({ approved: true, approvedAt: '2026-12-04T13:00:00.000Z' }));
    writeFileSync(join(dir, 'public-posts.json'), JSON.stringify([]));

    const greenVerdict = evaluatePublicLaunchGateDir(dir, '0.4.5');
    expect(greenVerdict.status).toBe('green');

    rmSync(join(infoDir, 'elan-infographic-v1.png'));
    const missingInfoVerdict = evaluatePublicLaunchGateDir(dir, '0.4.5');
    expect(missingInfoVerdict.status).toBe('blocked');
    expect(missingInfoVerdict.prerequisites['MK-LAUNCH-KIT'].ok).toBe(false);
  });
});
