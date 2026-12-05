// PUBLIC-LAUNCH-GATE — Public launch gate blocks 0.4.5 until all same-release receipts and MK kit are green
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  approvePublicLaunchGate,
  evaluatePublicLaunchGate,
  evaluatePublicLaunchGateDir,
  publishPublicPost,
  type PublicLaunchGateDeps,
  type PublicLaunchReceipt,
} from '../../../release/public-launch-gate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PUBLIC-LAUNCH-GATE',
    title: 'Public launch gate blocks 0.4.5 until all same-release receipts and MK kit are green',
    async run(ctx) {
      const ledgerDir = join(ctx.universeRoot, 'public-launch-045');
      const artifactsDir = join(ctx.universeRoot, 'artifacts', '0.4.5');
      const recordingsDir = join(ctx.universeRoot, 'recordings', '0.4.5');
      const infographicRel = 'seat-state/OP/evidence/20261202/elan-infographic-v1.png';
      const infographicFile = join(ledgerDir, infographicRel);
      mkdirSync(artifactsDir, { recursive: true });
      mkdirSync(recordingsDir, { recursive: true });
      mkdirSync(join(ledgerDir, 'seat-state', 'OP', 'evidence', '20261202'), { recursive: true });

      const winFile = join(artifactsDir, 'Elanous-0.4.5-win-x64.exe');
      const macFile = join(artifactsDir, 'Elanous-0.4.5-mac-arm64.dmg');
      writeFileSync(winFile, 'win-installer-0.4.5');
      writeFileSync(macFile, 'mac-dmg-0.4.5');
      writeFileSync(join(recordingsDir, 'mac-zerobase.mp4'), 'mac-recording');
      writeFileSync(join(recordingsDir, 'win-zerobase.mp4'), 'win-recording');
      writeFileSync(infographicFile, 'png-infographic-v1');

      const releaseSha = createHash('sha256').update('elanous-release-0.4.5').digest('hex');
      const liveArtifactMap = new Map<string, string>([
        ['https://downloads.example.test/0.4.5/Elanous-0.4.5-win-x64.exe', winFile],
        ['https://downloads.example.test/0.4.5/Elanous-0.4.5-mac-arm64.dmg', macFile],
      ]);
      const deps: PublicLaunchGateDeps = {
        checkArtifactUrlLive: (url) => {
          const target = liveArtifactMap.get(url);
          return Boolean(target && existsSync(target));
        },
        checkInfographicExists: (relPath) => existsSync(join(ledgerDir, relPath)),
      };

      const verifiedAt = '2026-12-04T12:00:00.000Z';
      const receipts: PublicLaunchReceipt[] = [
        {
          id: 'ZERO-BASE-CODEX-REAL-TEST',
          releaseId: '0.4.5',
          status: 'green',
          receiptId: 'rcpt-zerobase-045',
          verifiedAt,
          machines: [
            {
              os: 'mac',
              cleanMachine: true,
              freshAccount: true,
              steps: ['install', 'codex-login', 'first-task', 'elan-operation'],
              blockers: 0,
              recordingRef: join(recordingsDir, 'mac-zerobase.mp4'),
            },
            {
              os: 'windows',
              cleanMachine: true,
              freshAccount: true,
              steps: ['install', 'codex-login', 'first-task', 'elan-operation'],
              blockers: 0,
              recordingRef: join(recordingsDir, 'win-zerobase.mp4'),
            },
          ],
        },
        {
          id: 'DESKTOP-WIN-BUILD',
          releaseId: '0.4.5',
          status: 'green',
          receiptId: 'rcpt-win-045',
          verifiedAt,
          artifact: {
            platform: 'windows',
            version: '0.4.5',
            sha: releaseSha,
            artifactUrl: 'https://downloads.example.test/0.4.5/Elanous-0.4.5-win-x64.exe',
            urlLive: true,
          },
        },
        {
          id: 'DESKTOP-MAC-RELEASE',
          releaseId: '0.4.5',
          status: 'green',
          receiptId: 'rcpt-mac-045',
          verifiedAt,
          artifact: {
            platform: 'mac',
            version: '0.4.5',
            sha: releaseSha,
            artifactUrl: 'https://downloads.example.test/0.4.5/Elanous-0.4.5-mac-arm64.dmg',
            urlLive: true,
          },
        },
        {
          id: 'GENERAL-SIGNUP',
          releaseId: '0.4.5',
          status: 'green',
          receiptId: 'rcpt-general-045',
          verifiedAt,
          open: true,
          emailSupported: true,
          termsSupported: true,
        },
        {
          id: 'ENTERPRISE-SIGNUP',
          releaseId: '0.4.5',
          status: 'green',
          receiptId: 'rcpt-ent-045',
          verifiedAt,
          entOrgLedgerIntegrated: true,
          signupCodeEqualsEnterpriseCode: true,
          adminSupported: true,
        },
        {
          id: 'MEMBER-JOIN-ENTERPRISE-WORKSPACE',
          releaseId: '0.4.5',
          status: 'green',
          receiptId: 'rcpt-join-045',
          verifiedAt,
          generalMemberCanJoin: true,
        },
        {
          id: 'MK-LAUNCH-KIT',
          releaseId: '0.4.5',
          status: 'green',
          receiptId: 'rcpt-mk-045',
          verifiedAt,
          infographicPath: infographicRel,
          linkedInSchedule: [
            { brand: 'elanus', lang: 'ko', dayOffset: 0 },
            { brand: 'elanus', lang: 'en', dayOffset: 1 },
            { brand: 'elan', lang: 'ko', dayOffset: 3 },
            { brand: 'elan', lang: 'en', dayOffset: 4 },
          ],
        },
      ];

      ctx.recorder.step('check-missing-receipt-stays-blocked');
      const missingWin = evaluatePublicLaunchGate(
        {
          releaseId: '0.4.5',
          receipts: receipts.filter((r) => r.id !== 'DESKTOP-WIN-BUILD'),
          approved: false,
          publicPostCount: 0,
        },
        deps,
      );

      ctx.recorder.step('check-cross-release-rejected');
      const crossRelease = evaluatePublicLaunchGate(
        {
          releaseId: '0.4.5',
          receipts: receipts.map((r) => (r.id === 'DESKTOP-MAC-RELEASE' ? { ...r, releaseId: '0.4.4' } : r)),
          approved: false,
          publicPostCount: 0,
        },
        deps,
      );

      ctx.recorder.step('check-desktop-sha-and-url-coherence');
      const shaMismatch = evaluatePublicLaunchGate(
        {
          releaseId: '0.4.5',
          receipts: receipts.map((r) =>
            r.id === 'DESKTOP-MAC-RELEASE' ? { ...r, artifact: { ...r.artifact, sha: '0'.repeat(64) } } : r,
          ),
          approved: false,
          publicPostCount: 0,
        },
        deps,
      );
      const deadArtifactUrl = evaluatePublicLaunchGate(
        {
          releaseId: '0.4.5',
          receipts: receipts.map((r) =>
            r.id === 'DESKTOP-WIN-BUILD'
              ? { ...r, artifact: { ...r.artifact, artifactUrl: 'https://downloads.example.test/0.4.5/missing.exe' } }
              : r,
          ),
          approved: false,
          publicPostCount: 0,
        },
        deps,
      );

      ctx.recorder.step('check-linkedin-schedule-order');
      const badSchedule = evaluatePublicLaunchGate(
        {
          releaseId: '0.4.5',
          receipts: receipts.map((r) =>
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
          ),
          approved: false,
          publicPostCount: 0,
        },
        deps,
      );

      ctx.recorder.step('check-pre-approval-zero-posts');
      const preApprovalState = {
        releaseId: '0.4.5',
        receipts,
        approved: false,
        publicPosts: [],
      };
      const preVerdict = evaluatePublicLaunchGate(preApprovalState, deps);
      const prePostAttempt = publishPublicPost(
        preApprovalState,
        {
          id: 'post-before-approval',
          channel: 'linkedin',
          brand: 'elanus',
          lang: 'ko',
          publishedAt: '2026-12-04T12:15:00.000Z',
          releaseId: '0.4.5',
        },
        deps,
      );
      const violatedPreApproval = evaluatePublicLaunchGate(
        { ...preApprovalState, publicPostCount: 1 },
        deps,
      );

      ctx.recorder.step('approve-and-verify-dir-ledger');
      const approved = approvePublicLaunchGate(preApprovalState, '2026-12-04T13:00:00.000Z', deps);
      let postAfterApprovalOk = false;
      let dirVerdictStatus: 'green' | 'blocked' = 'blocked';
      if (approved.ok) {
        writeFileSync(join(ledgerDir, 'receipts.json'), JSON.stringify(receipts, null, 2));
        writeFileSync(join(ledgerDir, 'approval.json'), JSON.stringify({ approved: true, approvedAt: '2026-12-04T13:00:00.000Z' }));
        writeFileSync(join(ledgerDir, 'public-posts.json'), JSON.stringify([]));
        const dirVerdict = evaluatePublicLaunchGateDir(ledgerDir, '0.4.5', deps);
        dirVerdictStatus = dirVerdict.status;
        const posted = publishPublicPost(
          approved.state,
          {
            id: 'post-elanus-ko',
            channel: 'linkedin',
            brand: 'elanus',
            lang: 'ko',
            publishedAt: '2026-12-04T13:05:00.000Z',
            releaseId: '0.4.5',
          },
          deps,
        );
        postAfterApprovalOk = posted.ok && posted.verdict.status === 'green' && posted.verdict.preApprovalPublicPostCount === 0;
      }

      const checks = [
        {
          name: 'missing-receipt-blocks',
          ok: missingWin.status === 'blocked' && missingWin.prerequisites['DESKTOP-WIN-BUILD'].ok === false,
          detail: { status: missingWin.status },
          reason: 'gate did not block when DESKTOP-WIN-BUILD receipt was missing',
        },
        {
          name: 'cross-release-rejected',
          ok: crossRelease.status === 'blocked' && crossRelease.prerequisites['DESKTOP-MAC-RELEASE'].ok === false,
          detail: { status: crossRelease.status },
          reason: 'gate accepted cross-release receipt from 0.4.4 for 0.4.5',
        },
        {
          name: 'desktop-sha-and-url-coherence',
          ok:
            shaMismatch.status === 'blocked' &&
            shaMismatch.desktopCoherence.ok === false &&
            deadArtifactUrl.status === 'blocked' &&
            deadArtifactUrl.desktopCoherence.ok === false,
          detail: { shaOk: shaMismatch.desktopCoherence.ok, urlOk: deadArtifactUrl.desktopCoherence.ok },
          reason: 'desktop SHA mismatch or dead artifact URL was not blocked',
        },
        {
          name: 'linkedin-schedule-order-enforced',
          ok: badSchedule.status === 'blocked' && badSchedule.prerequisites['MK-LAUNCH-KIT'].ok === false,
          detail: { status: badSchedule.status },
          reason: 'LinkedIn schedule violation (<3 days lag for Elan) was not blocked',
        },
        {
          name: 'pre-approval-zero-posts',
          ok:
            preVerdict.status === 'blocked' &&
            preVerdict.prerequisitesGreen === true &&
            preVerdict.preApprovalPublicPostCount === 0 &&
            preVerdict.canPublishPublicPosts === false &&
            prePostAttempt.ok === false &&
            violatedPreApproval.preApprovalViolation === true &&
            violatedPreApproval.canApprove === false,
          detail: {
            preStatus: preVerdict.status,
            preCount: preVerdict.preApprovalPublicPostCount,
            prePostAttemptOk: prePostAttempt.ok,
            violatedCanApprove: violatedPreApproval.canApprove,
          },
          reason: 'pre-approval zero public post invariant failed',
        },
        {
          name: 'all-green-approves-and-ledger-passes',
          ok:
            approved.ok &&
            approved.verdict.status === 'green' &&
            approved.verdict.desktopCoherence.winVersion === '0.4.5' &&
            approved.verdict.desktopCoherence.macVersion === '0.4.5' &&
            approved.verdict.desktopCoherence.winSha === releaseSha &&
            approved.verdict.desktopCoherence.macSha === releaseSha &&
            dirVerdictStatus === 'green' &&
            postAfterApprovalOk,
          detail: { approvedOk: approved.ok, dirVerdictStatus, postAfterApprovalOk },
          reason: 'approved 0.4.5 gate with all green receipts did not pass',
        },
      ];

      for (const check of checks) ctx.recorder.event('public-launch-gate.check', check);
      ctx.recorder.event('simkit.metric', {
        checks: checks.length,
        passed: checks.filter((c) => c.ok).length,
      });

      const failed = checks.find((check) => !check.ok);
      return failed
        ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.detail)}` }
        : { ok: true };
    },
  },
];
