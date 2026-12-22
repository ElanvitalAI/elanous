// PUBLIC-LAUNCH-GATE — Public launch gate blocks 0.4.5 until all same-release receipts and MK kit are green
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  approvePublicLaunchGate,
  evaluatePublicLaunchGate,
  evaluatePublicLaunchGateDir,
  publishPublicPost,
  type CleanMacReleaseCandidate,
  type CleanMacRuntimeReceipt,
  type DesktopMacReleaseReceipt,
  type PublicLaunchGateDeps,
  type PublicLaunchReceipt,
} from '../../../release/public-launch-gate.js';
import type { SimWorldScenario } from '../types.js';

const baseScenarios: readonly SimWorldScenario[] = [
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
          realRunEvidence: realRunEvidenceFor('0.4.5', releaseSha),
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
  {
    id: 'PUBLIC-LAUNCH-GATE-047',
    title: 'Shipped launch gate matches synthetic 0.4.7 artifacts and blocks a pre-gate public post',
    async run(ctx) {
      const releaseId = '0.4.7';
      const releaseHead = 'b'.repeat(40);
      const artifactSha256 = createHash('sha256').update('elanous-artifact-0.4.7-synthetic').digest('hex');
      const builtAt = '2026-12-08T10:00:00.000Z';
      const launchedAt = '2026-12-08T10:30:00.000Z';
      const verifiedAt = '2026-12-08T11:00:00.000Z';
      const approvedAt = '2026-12-08T12:00:00.000Z';
      const candidate: CleanMacReleaseCandidate = {
        head: releaseHead,
        artifactSha256,
        builtAt,
        requiredDoctorChecks: ['launch-window', 'first-run'],
      };
      const runtime: CleanMacRuntimeReceipt = {
        kind: 'clean-mac-launch',
        platform: 'darwin',
        cleanMachine: true,
        head: releaseHead,
        artifactSha256,
        launchedAt,
        launched: true,
        windowCount: 1,
        recordingRef: 'recordings/0.4.7/mac-clean-launch.mp4',
        doctor: {
          exitCode: 0,
          checks: [
            { id: 'launch-window', status: 'ok' },
            { id: 'first-run', status: 'ok' },
          ],
        },
      };
      const macArtifact = {
        platform: 'mac' as const,
        version: releaseId,
        sha: releaseHead,
        sha256: artifactSha256,
        artifactUrl: 'https://downloads.example.test/0.4.7/Elanous-0.4.7-mac-arm64.dmg',
        urlLive: true,
      };
      const deps: PublicLaunchGateDeps = {
        cleanMacCandidate: candidate,
        now: () => new Date(approvedAt),
        checkArtifactUrlLive: (url) => url.includes('/0.4.7/'),
        checkInfographicExists: (relPath) => relPath === 'seat-state/OP/evidence/20261202/elan-infographic-v1.png',
      };
      const baseReceipts: PublicLaunchReceipt[] = [
        {
          id: 'ZERO-BASE-CODEX-REAL-TEST',
          releaseId,
          status: 'green',
          receiptId: 'rcpt-zerobase-047',
          verifiedAt,
          realRunEvidence: realRunEvidenceFor(releaseId, releaseHead),
          machines: [
            {
              os: 'mac',
              cleanMachine: true,
              freshAccount: true,
              steps: ['install', 'codex-login', 'first-task', 'elan-operation'],
              blockers: 0,
              recordingRef: 'recordings/0.4.7/mac-zerobase.mp4',
            },
            {
              os: 'windows',
              cleanMachine: true,
              freshAccount: true,
              steps: ['install', 'codex-login', 'first-task', 'elan-operation'],
              blockers: 0,
              recordingRef: 'recordings/0.4.7/win-zerobase.mp4',
            },
          ],
        },
        {
          id: 'DESKTOP-WIN-BUILD',
          releaseId,
          status: 'green',
          receiptId: 'rcpt-win-047',
          verifiedAt,
          artifact: {
            platform: 'windows',
            version: releaseId,
            sha: releaseHead,
            artifactUrl: 'https://downloads.example.test/0.4.7/Elanous-0.4.7-win-x64.exe',
            urlLive: true,
          },
        },
        {
          id: 'DESKTOP-MAC-RELEASE',
          releaseId,
          status: 'green',
          receiptId: 'rcpt-mac-047',
          verifiedAt,
          artifact: macArtifact,
          runtime,
        },
        {
          id: 'GENERAL-SIGNUP',
          releaseId,
          status: 'green',
          receiptId: 'rcpt-general-047',
          verifiedAt,
          open: true,
          emailSupported: true,
          termsSupported: true,
        },
        {
          id: 'ENTERPRISE-SIGNUP',
          releaseId,
          status: 'green',
          receiptId: 'rcpt-ent-047',
          verifiedAt,
          entOrgLedgerIntegrated: true,
          signupCodeEqualsEnterpriseCode: true,
          adminSupported: true,
        },
        {
          id: 'MEMBER-JOIN-ENTERPRISE-WORKSPACE',
          releaseId,
          status: 'green',
          receiptId: 'rcpt-join-047',
          verifiedAt,
          generalMemberCanJoin: true,
        },
        {
          id: 'MK-LAUNCH-KIT',
          releaseId,
          status: 'green',
          receiptId: 'rcpt-mk-047',
          verifiedAt,
          infographicPath: 'seat-state/OP/evidence/20261202/elan-infographic-v1.png',
          linkedInSchedule: [
            { brand: 'elanus', lang: 'ko', dayOffset: 0 },
            { brand: 'elanus', lang: 'en', dayOffset: 1 },
            { brand: 'elan', lang: 'ko', dayOffset: 3 },
            { brand: 'elan', lang: 'en', dayOffset: 4 },
          ],
        },
      ];

      ctx.recorder.step('artifact-mismatch-blocks');
      const mismatched: PublicLaunchReceipt[] = baseReceipts.map((receipt) =>
        receipt.id === 'DESKTOP-MAC-RELEASE'
          ? ({
              ...receipt,
              artifact: { ...macArtifact, sha256: 'c'.repeat(64) },
              runtime: { ...runtime, artifactSha256: 'c'.repeat(64) },
            } satisfies DesktopMacReleaseReceipt)
          : receipt,
      );
      const mismatchVerdict = evaluatePublicLaunchGate(
        { releaseId, receipts: mismatched, approved: false, publicPostCount: 0 },
        deps,
      );

      // Exercise one distinct real gate input per seed, in addition to the fixed regression checks below.
      const variant = ((ctx.seed ?? 0) % 3 + 3) % 3;
      const seededReceipts = variant === 2 ? mismatched : variant === 1
        ? baseReceipts.map((receipt) => receipt.id === 'GENERAL-SIGNUP'
            ? { ...receipt, status: 'red' as const }
            : receipt)
        : baseReceipts;
      const seeded = evaluatePublicLaunchGate(
        { releaseId, receipts: seededReceipts, approved: false, publicPostCount: 0 }, deps,
      );
      const seededId = variant === 1 ? 'GENERAL-SIGNUP' : 'DESKTOP-MAC-RELEASE';
      const seededOk = variant === 0
        ? seeded.prerequisitesGreen && seeded.canApprove
        : !seeded.prerequisitesGreen && !seeded.canApprove && !seeded.prerequisites[seededId].ok;
      ctx.recorder.event('public-launch-gate-047.seed', {
        seed: ctx.seed ?? 0, variant: ['green', 'failed', 'mismatch'][variant],
        status: seeded.status, canApprove: seeded.canApprove,
        prerequisite: seededId, problems: seeded.prerequisites[seededId].problems,
      });

      ctx.recorder.step('matching-artifacts-await-approval');
      const matched = evaluatePublicLaunchGate(
        { releaseId, receipts: baseReceipts, approved: false, publicPosts: [], publicPostCount: 0 },
        deps,
      );
      const prePost = publishPublicPost(
        { releaseId, receipts: baseReceipts, approved: false, publicPosts: [] },
        {
          id: 'post-before-gate',
          channel: 'linkedin',
          brand: 'elanus',
          lang: 'ko',
          publishedAt: '2026-12-08T11:30:00.000Z',
          releaseId,
        },
        deps,
      );

      ctx.recorder.step('approve-then-post');
      const approved = approvePublicLaunchGate(
        { releaseId, receipts: baseReceipts, approved: false, publicPosts: [] },
        approvedAt,
        deps,
      );
      const posted = approved.ok
        ? publishPublicPost(
            approved.state,
            {
              id: 'post-after-gate',
              channel: 'linkedin',
              brand: 'elanus',
              lang: 'ko',
              publishedAt: '2026-12-08T12:05:00.000Z',
              releaseId,
            },
            deps,
          )
        : null;

      const checks = [
        {
          name: 'artifact-sha-mismatch-blocks',
          ok:
            mismatchVerdict.status === 'blocked' &&
            mismatchVerdict.prerequisites['DESKTOP-MAC-RELEASE'].ok === false &&
            mismatchVerdict.canPublishPublicPosts === false,
          detail: { status: mismatchVerdict.status, macOk: mismatchVerdict.prerequisites['DESKTOP-MAC-RELEASE'].ok },
          reason: 'mismatched release artifact SHA-256 was not blocked',
        },
        {
          name: 'matching-artifacts-ready-but-unpublished',
          ok:
            matched.prerequisitesGreen === true &&
            matched.desktopCoherence.winSha === releaseHead &&
            matched.desktopCoherence.macSha === releaseHead &&
            matched.status === 'blocked' &&
            matched.canPublishPublicPosts === false &&
            matched.preApprovalPublicPostCount === 0,
          detail: { status: matched.status, prerequisitesGreen: matched.prerequisitesGreen },
          reason: 'matching synthetic receipts did not reach the pre-approval hold',
        },
        {
          name: 'pre-gate-post-blocked',
          ok: prePost.ok === false && prePost.verdict.canPublishPublicPosts === false,
          detail: { ok: prePost.ok, reason: prePost.ok ? '' : prePost.reason },
          reason: 'a public post before gate approval was not blocked',
        },
        {
          name: 'post-after-approval-published',
          ok: approved.ok === true && posted?.ok === true && posted.verdict.status === 'green',
          detail: { approvedOk: approved.ok, postedOk: posted?.ok ?? false },
          reason: 'an approved gate with matching artifacts did not publish the post',
        },
      ];
      for (const check of checks) ctx.recorder.event('public-launch-gate-047.check', check);
      const failed = checks.find((check) => !check.ok);
      if (!seededOk) return { ok: false, reason: 'seeded gate verdict unexpected', diff: JSON.stringify(seeded) };
      return failed
        ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.detail)}` }
        : { ok: true };
    },
  },
];

// Pack entries are executable scenarios, not seed annotations: each fixes its own seed.
const launch047 = baseScenarios.find((scenario) => scenario.id === 'PUBLIC-LAUNCH-GATE-047')!;
/** Shape-complete real-run evidence (strict receipt validator) for a synthetic gate fixture. */
function realRunEvidenceFor(version: string, sha: string): unknown {
  const run = (os: 'mac' | 'windows', machine: string) => ({
    os,
    machine,
    cleanProvenance: 'sim fixture: freshly reset machine',
    account: { purpose: 'test', membership: 'ordinary' },
    installation: { version, sha },
    recording: `recordings/${version}/${os}-zerobase.mp4`,
    stages: ['install', 'codex-login', 'first-task', 'elan-operation'].map((name) => ({
      name, completed: true, minutes: 2, clicks: 3, commands: [{ command: 'run', exitCode: 0 }],
    })),
    defects: [],
  });
  return { source: 'real', runs: [run('mac', 'MAC-SIM'), run('windows', 'ELN-BARE-W11')] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...baseScenarios,
  ...(['GREEN', 'FAILED', 'MISMATCH'] as const).map((variant, seed) => ({
    id: `PUBLIC-LAUNCH-GATE-047-${variant}`,
    title: `Public launch gate 0.4.7 ${variant.toLowerCase()} seed`,
    run: (ctx: Parameters<SimWorldScenario['run']>[0]) => launch047.run({ ...ctx, seed }),
  })),
];
