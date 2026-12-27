import {
  approvePublicLaunchGate,
  REQUIRED_MK_INFOGRAPHIC_PATH,
  type CleanMacReleaseCandidate,
  type CleanMacRuntimeReceipt,
  type DesktopMacReleaseReceipt,
  type PublicLaunchReceipt,
} from '../../../release/public-launch-gate.js';
import type { SimWorldScenario } from '../types.js';

const releaseId = '0.4.7';
const verifiedAt = '2026-12-07T04:00:00Z';
const approvedAt = '2026-12-07T05:00:00Z';
const candidate: CleanMacReleaseCandidate = {
  head: 'a'.repeat(40),
  artifactSha256: 'b'.repeat(64),
  builtAt: '2026-12-07T02:00:00Z',
  requiredDoctorChecks: ['startup', 'daemon'],
};
const runtime: CleanMacRuntimeReceipt = {
  kind: 'clean-mac-launch', platform: 'darwin', cleanMachine: true,
  head: candidate.head, artifactSha256: candidate.artifactSha256,
  launchedAt: '2026-12-07T03:00:00Z', launched: true, windowCount: 1,
  recordingRef: 'synthetic/clean-mac-launch.mp4',
  doctor: { exitCode: 0, checks: candidate.requiredDoctorChecks.map(id => ({ id, status: 'ok' })) },
};
const common = { releaseId, verifiedAt, status: 'green' as const };
const artifact = { version: releaseId, sha: candidate.head };
const mac: DesktopMacReleaseReceipt = {
  ...common, id: 'DESKTOP-MAC-RELEASE', receiptId: 'synthetic-mac-artifact',
  artifact: { ...artifact, platform: 'mac', sha256: candidate.artifactSha256, artifactUrl: 'https://example.test/mac.dmg' },
  runtime,
};
const otherReceipts: PublicLaunchReceipt[] = [
  {
    ...common, id: 'ZERO-BASE-CODEX-REAL-TEST', receiptId: 'synthetic-zero-base',
    // Test data only: the gate validates the claimed source, not its authenticity.
    realRunEvidence: {
      source: 'real',
      runs: (['mac', 'windows'] as const).map(os => ({
        os, machine: os === 'windows' ? 'ELN-BARE-W11' : 'synthetic-mac',
        cleanProvenance: 'synthetic/clean-machine',
        account: { purpose: 'test', membership: 'ordinary' },
        installation: { version: releaseId, sha: candidate.head },
        recording: `synthetic/${os}.mp4`,
        stages: ['install', 'codex-login', 'first-task', 'elan-operation'].map(name => ({
          name, completed: true, minutes: 1, clicks: 1, commands: [{ command: 'synthetic', exitCode: 0 }],
        })),
        defects: [],
      })),
    },
    machines: (['mac', 'windows'] as const).map(os => ({
      os, cleanMachine: true, freshAccount: true, blockers: 0, recordingRef: `synthetic/${os}.mp4`,
      steps: ['install', 'codex-login', 'first-task', 'elan-operation'],
    })),
  },
  {
    ...common, id: 'DESKTOP-WIN-BUILD', receiptId: 'synthetic-win-artifact',
    artifact: { ...artifact, platform: 'windows', artifactUrl: 'https://example.test/win.exe' },
  },
  {
    ...common, id: 'GENERAL-SIGNUP', receiptId: 'synthetic-signup',
    open: true, emailSupported: true, termsSupported: true,
  },
  {
    ...common, id: 'ENTERPRISE-SIGNUP', receiptId: 'synthetic-enterprise',
    entOrgLedgerIntegrated: true, signupCodeEqualsEnterpriseCode: true, adminSupported: true,
  },
  {
    ...common, id: 'MEMBER-JOIN-ENTERPRISE-WORKSPACE', receiptId: 'synthetic-join', generalMemberCanJoin: true,
  },
  {
    ...common, id: 'MK-LAUNCH-KIT', receiptId: 'synthetic-launch-kit', infographicPath: REQUIRED_MK_INFOGRAPHIC_PATH,
    linkedInSchedule: [
      { brand: 'elanus', lang: 'ko', dayOffset: 0 }, { brand: 'elanus', lang: 'en', dayOffset: 1 },
      { brand: 'elan', lang: 'ko', dayOffset: 3 }, { brand: 'elan', lang: 'en', dayOffset: 4 },
    ],
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SELF-DOCTOR-ON-LAUNCH-7',
  title: 'Release approval requires matching clean-Mac launch and Doctor evidence',
  async run(ctx) {
    const cases: { name: string; receipt: DesktopMacReleaseReceipt; blocker?: string; target?: CleanMacReleaseCandidate | null }[] = [
      { name: 'matching clean launch', receipt: mac },
      { name: 'build config only', receipt: { ...mac, runtime: undefined }, blocker: 'runtime receipt required' },
      { name: 'no candidate', receipt: mac, target: null, blocker: 'candidate HEAD' },
      { name: 'stale release HEAD', receipt: mac, target: { ...candidate, head: 'c'.repeat(40) }, blocker: 'match release HEAD' },
      { name: 'different runtime HEAD', receipt: { ...mac, runtime: { ...runtime, head: 'c'.repeat(40) } }, blocker: 'match release HEAD' },
      { name: 'wrong artifact digest', receipt: { ...mac, runtime: { ...runtime, artifactSha256: 'd'.repeat(64) } }, blocker: 'match the candidate SHA-256' },
      { name: 'artifact digest missing', receipt: { ...mac, artifact: { ...mac.artifact, sha256: undefined } }, blocker: 'match the candidate SHA-256' },
      { name: 'predates artifact build', receipt: { ...mac, runtime: { ...runtime, launchedAt: '2026-12-07T01:00:00Z' } }, blocker: 'between artifact build and approval' },
      { name: 'verified after approval', receipt: { ...mac, verifiedAt: '2026-12-07T06:00:00Z' }, blocker: 'between artifact build and approval' },
      { name: 'unclean Mac', receipt: { ...mac, runtime: { ...runtime, cleanMachine: false } }, blocker: 'successful launch' },
      { name: 'failed launch', receipt: { ...mac, runtime: { ...runtime, launched: false } }, blocker: 'successful launch' },
      { name: 'missing recording', receipt: { ...mac, runtime: { ...runtime, recordingRef: '' } }, blocker: 'recording reference' },
      { name: 'no windows', receipt: { ...mac, runtime: { ...runtime, windowCount: 0 } }, blocker: 'exactly one window' },
      { name: 'duplicate windows', receipt: { ...mac, runtime: { ...runtime, windowCount: 2 } }, blocker: 'exactly one window' },
      { name: 'Doctor exit failure', receipt: { ...mac, runtime: { ...runtime, doctor: { ...runtime.doctor, exitCode: 1 } } }, blocker: 'all-green Doctor' },
      { name: 'incomplete Doctor', receipt: { ...mac, runtime: { ...runtime, doctor: { ...runtime.doctor, checks: [runtime.doctor.checks[0]!] } } }, blocker: 'all-green Doctor' },
      { name: 'non-green Doctor', receipt: { ...mac, runtime: { ...runtime, doctor: { ...runtime.doctor, checks: [...runtime.doctor.checks, { id: 'extra', status: 'unknown' }] } } }, blocker: 'all-green Doctor' },
    ];
    for (const { name, receipt, blocker, target = candidate } of cases) {
      const result = approvePublicLaunchGate({ releaseId, receipts: [...otherReceipts, receipt] }, approvedAt, {
        cleanMacCandidate: target ?? undefined,
        now: () => new Date(approvedAt),
      });
      const problems = result.verdict.prerequisites['DESKTOP-MAC-RELEASE'].problems;
      ctx.recorder.event('desktop.clean-mac-release.synthetic-approval', { name, receipt, approved: result.ok, problems });
      if (result.ok !== (blocker === undefined) || (blocker && !problems.some(problem => problem.includes(blocker)))) {
        return { ok: false, diff: `${name}: ${JSON.stringify(result.verdict.blockers)}` };
      }
    }
    return { ok: true };
  },
}];
