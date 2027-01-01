// RELEASE-DRY-RUN-REACHES-THE-FEEDS — The evening dry run also covers app builds, Windows signing, installer parts, both update feeds and a resume
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalJson } from '../../../../apps/desktop/src/doctor-remedy.js';
import { dryRunFeedPolicy, loadFeedPolicy, planFeedPublish } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import {
  createRehearsal,
  loadRun,
  readLedger,
  rehearsalKey,
  rehearsalReceiptPath,
  runDir,
  stepsFor,
  tickRelease,
  type ExecDeps,
  type StepDef,
} from '../../../release-loop/release-graph-exec.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const VERSION = '0.5.2';
const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const CLOCK = {
  rehearsalAt: '2026-12-30T13:00:00.000Z',
  cutAt: '2026-12-30T19:00:00.000Z',
  publishAt: '2026-12-30T21:00:00.000Z',
};

function makeRehearsalDeps(
  stateRoot: string,
  nowRef: { current: Date },
  opts: {
    exits?: Record<string, number>;
    failWinSignReason?: string;
  serviceNotTried?: string;
    started: string[];
    mail: Array<{ to: string; kind: string; body: string }>;
  },
): ExecDeps {
  const rk = rehearsalKey(VERSION);
  const planOpts = {
    railHqHost: null,
    seatState: stateRoot,
    repo: join(stateRoot, 'repo'),
    instanceRoot: join(stateRoot, 'instance'),
    pregateHosts: ['sim-host'],
  };
  const signedDir = join(stateRoot, 'signed-assets');
  mkdirSync(signedDir, { recursive: true });
  const installerName = `Elanous-${VERSION}-windows-x64-setup.exe`;
  const installerBytes = Buffer.from('signed-installer-fixture');
  writeFileSync(join(signedDir, installerName), installerBytes);
  const installerSha = createHash('sha256').update(installerBytes).digest('hex');

  let pid = 2000;
  return {
    stateRoot,
    planOptions: planOpts,
    now: () => nowRef.current,
    mode: () => 'live',
    detect: async () => null,
    alive: () => false,
    post: (to, kind, body) => { opts.mail.push({ to, kind, body }); return 'sim'; },
    probes: {
      now: () => nowRef.current,
      watch: async () => null,
      mtimeMs: () => null,
      readJson: () => ({ sha: SHA, ok: true }),
      readLines: () => [],
      cells: async () => [],
      idleSeats: async () => [],
      landedCount: async () => 0,
      handsUpCount: async () => 0,
      publishedVersions: async () => [],
      installedVersion: async () => null,
    },
    start: (step: StepDef, _cmd, logPath, rcPath) => {
      opts.started.push(step.id);
      const logsDir = dirname(rcPath);
      const exitCode = opts.exits?.[step.id] ?? 0;
      if (step.id === 'cut') {
        const prepDir = loadRun(stateRoot, rk)?.prepDir ?? join(runDir(stateRoot, rk), 'prep');
        mkdirSync(dirname(prepDir), { recursive: true });
        writeFileSync(join(dirname(prepDir), 'cut.sha'), `${SHA}\n`);
      }
      if (step.id === 'desktop-build' && exitCode === 0) {
        writeFileSync(join(logsDir, 'desktop-build.receipt.json'), JSON.stringify({
          version: VERSION, commit: SHA, outcome: 'ok',
        }));
      }
      if (step.id === 'desktop-win-feed-stage' && exitCode === 0) {
        writeFileSync(join(logsDir, 'desktop-win-feed-stage.receipt.json'), JSON.stringify({
          version: VERSION, commit: SHA, outcome: 'ok',
        }));
      }
      if (step.id === 'desktop-win-sign') {
        if (exitCode === 0) {
          writeFileSync(join(logsDir, 'desktop-win-sign.receipt.json'), JSON.stringify({
            version: VERSION, commit: SHA, windowsSigned: 'signed', signed: true,
            signature: 'valid', timestamped: true, assetsDir: signedDir,
            installer: installerName, sha256: installerSha, serviceStartOk: !opts.serviceNotTried, ...(opts.serviceNotTried ? { serviceNotTried: opts.serviceNotTried } : {}),
          }));
        } else {
          writeFileSync(join(logsDir, 'desktop-win-sign.receipt.json'), JSON.stringify({
            version: VERSION, commit: SHA, outcome: 'fail', verdict: 'fail',
            windowsSigned: 'unsigned', causeKind: opts.failWinSignReason ?? 'service-start-failed',
            cause: opts.failWinSignReason ?? 'packed service failed to start on win-sim',
          }));
        }
      }
      if (step.id === 'desktop-feed-publish' && exitCode === 0) {
        writeFileSync(join(logsDir, 'desktop-feed-publish.receipt.json'), JSON.stringify({
          version: VERSION, commit: SHA, feedStatus: 'done',
          feedRunId: '12345678-1234-1234-1234-123456789abc',
        }));
      }
      if (step.id === 'desktop-mac-feed' && exitCode === 0) {
        writeFileSync(join(logsDir, 'desktop-mac-feed.receipt.json'), JSON.stringify({
          version: VERSION, commit: SHA, macFeedVerified: true,
        }));
      }
      writeFileSync(logPath, `sim ${step.id} exit=${exitCode}\n`);
      writeFileSync(rcPath, `${exitCode}\n`);
      return ++pid;
    },
  };
}

async function verifyWinServiceStart(universeRoot: string, service: 'answers' | 'ended' | 'not prepared' | 'no answer') {
  const root = join(universeRoot, `win-start-${service.replace(' ', '-')}`);
  const repoRoot = join(root, 'repo');
  const distDir = join(root, 'prep', 'dist');
  const assetsDir = join(root, 'build-assets');
  mkdirSync(repoRoot, { recursive: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(assetsDir, { recursive: true });
  const installerName = `Elanous-${VERSION}-windows-x64-setup.exe`;
  const unsignedBytes = Buffer.from('unsigned-exe');
  const signedBytes = Buffer.from('signed-exe-bytes');
  const signedSha = createHash('sha256').update(signedBytes).digest('hex');
  writeFileSync(join(assetsDir, `${installerName}.unsigned`), unsignedBytes);
  writeFileSync(join(assetsDir, 'Elanous-0.5.2-arm64.dmg'), Buffer.from('dmg-bytes'));
  writeFileSync(join(assetsDir, 'SIGNING-NOTICE.txt'), 'notice');
  writeFileSync(join(distDir, 'elanous.tgz'), Buffer.from('tgz'));
  const manifest = { version: VERSION, tag: `v${VERSION}`, sourceCommit: SHA, distDir, publicRepo: 'ElanvitalAI/elanous' };
  writeFileSync(join(root, 'prep', 'release.json'), JSON.stringify(manifest));

  const wsPolicy = windowsSignPolicy();
  const phases: string[] = [];
  const run: WinSignCommandRunner = (program, args) => {
    if (program === 'eln' && args[0] === 'secret') {
      return {
        status: 0, stderr: '',
        stdout: wsPolicy.secret_names.map(name =>
          `export ${name}='${name.includes('PUBLISHER') ? 'Elanous Inc.' : `sim-${name.toLowerCase()}`}'`
        ).join('\n'),
      };
    }
    if (program === 'git' && args[0] === 'archive') {
      const outIdx = args.indexOf('-o');
      if (outIdx >= 0 && args[outIdx + 1]) writeFileSync(args[outIdx + 1]!, Buffer.from('archive'));
      return { status: 0, stdout: '', stderr: '' };
    }
    if (program === 'scp') {
      const dest = args[args.length - 1]!;
      if (dest.endsWith('.exe')) writeFileSync(dest, signedBytes);
      return { status: 0, stdout: '', stderr: '' };
    }
    if (program === 'ssh') {
      const rawArg = args[args.length - 1] ?? '';
      const script = Buffer.from(rawArg, 'base64').toString('utf16le');
      const phase = /ELANOUS_WIN_SIGN_PHASE=([a-z-]+)/.exec(script)?.[1]
        ?? /ELANOUS_WIN_SIGN_PHASE=([a-z-]+)/.exec(rawArg)?.[1]
        ?? 'unknown';
      phases.push(phase);
      if (phase === 'preflight') return { status: 0, stdout: JSON.stringify({ dpapi: true }), stderr: '' };
      if (phase === 'build') {
        return {
          status: 0, stderr: '',
          stdout: JSON.stringify({
            event: 'windows.installer.verified',
            installer: `C:\\work\\${installerName}`,
            publisher: 'Elanous Inc.',
            signature: 'valid',
            sha256: signedSha,
            timestamped: true,
          }),
        };
      }
      if (phase === 'service-start') {
        if (service === 'ended') return { status: 1, stderr: '', stdout: `680 packages installed\n${JSON.stringify({ event: 'windows.service.trial', prepared: true, ok: false, reason: 'service ended (code 1): failed to bind port' })}` };
        if (service === 'not prepared') return { status: 1, stderr: '', stdout: JSON.stringify({ event: 'windows.service.trial', prepared: false, ok: false, reason: 'the package could not be installed (exit 1): ENOSPC' }) };
        // 1 January: two installs went well (long stdout), then the preparation ended with one error line.
        if (service === 'no answer') return { status: 1, stdout: `${'installed elanous with binaries\n'.repeat(60)}`, stderr: 'error: packing elanous-deps-cache.tgz failed (exit signal)' };
        return { status: 0, stdout: JSON.stringify({ event: 'windows.service.trial', prepared: true, ok: true }), stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };

  const baseFacts = {
    hosts: [{
      host: 'win-sim-1', source: 'ledger', health: 'healthy', registryHealth: 'ready',
      tags: ['role:win-sign', 'disposable'],
    }],
  } as unknown as NonNullable<Parameters<typeof runDesktopWinSign>[1]>['facts'];
  const policy = { ...windowsSignPolicy(), signed_assets_dir: join(root, 'signed-out') };
  const graphId = ['release', 'loop'].join('-');
  const nodeId = ['desktop', 'win', 'sign'].join('-');
  const result = await runDesktopWinSign({
    graphId, nodeId, runId: SHA,
    input: { version: VERSION, previousVersion: '', app: 'elanous' },
    outputs: {
      prepare: { out: join(root, 'prep'), commit: SHA },
      'version-release': { commit: SHA },
      verify: { outcome: 'ok' },
      'desktop-build': {
        outcome: 'ok', version: VERSION, commit: SHA, assetsDir,
        assets: [
          { name: `${installerName}.unsigned`, sha256: createHash('sha256').update(unsignedBytes).digest('hex') },
          { name: 'Elanous-0.5.2-arm64.dmg', sha256: createHash('sha256').update('dmg-bytes').digest('hex') },
          { name: 'SIGNING-NOTICE.txt', sha256: createHash('sha256').update('notice').digest('hex') },
        ],
      },
    },
  }, { run, facts: baseFacts, policy, repoRoot });
  return { result, phases };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELEASE-DRY-RUN-REACHES-THE-FEEDS',
    title: 'The evening dry run also covers app builds, Windows signing, installer parts, both update feeds and a resume',
    async run(ctx) {
      setElanousConfigDir(ctx.universeRoot, 'programmatic');
      try {
      // C1 + C3: evening dry-run covers app builds, Windows signing, install parts, both feeds, and resumes once.
      const rootA = join(ctx.universeRoot, 'dry-run-full');
      mkdirSync(rootA, { recursive: true });
      const nowA = { current: new Date(CLOCK.rehearsalAt) };
      const startedA: string[] = [];
      const mailA: Array<{ to: string; kind: string; body: string }> = [];
      const depsA = makeRehearsalDeps(rootA, nowA, { started: startedA, mail: mailA });
      const rk = rehearsalKey(VERSION);
      const runA = createRehearsal(rootA, { version: VERSION, clock: CLOCK }, nowA.current, depsA.planOptions);
      const plannedIds = stepsFor(runA, depsA.planOptions).map(s => s.id);
      const requiredPostCut = [
        'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage',
        'install-parts-build', 'install-parts', 'desktop-feed-publish', 'desktop-mac-feed', 'rehearsal-resume',
      ];
      for (const id of requiredPostCut) {
        if (!plannedIds.includes(id)) return simWorldFailure('missing-dry-run-step', `C1: missing ${id} in ${plannedIds.join(',')}`);
      }
      const stepById = new Map(stepsFor(runA, depsA.planOptions).map(s => [s.id, s]));
      for (const id of ['desktop-build', 'desktop-win-sign', 'install-parts', 'desktop-feed-publish', 'desktop-mac-feed']) {
        if (!stepById.get(id)?.cmd?.includes('ELANOUS_RELEASE_DRY_RUN=1')) {
          return simWorldFailure('missing-dry-run-env', `C1/E2: ${id} cmd missing ELANOUS_RELEASE_DRY_RUN=1`);
        }
      }

      for (let i = 0; i < 35; i += 1) {
        await tickRelease(rk, depsA);
        nowA.current = new Date(nowA.current.getTime() + 60_000);
      }
      // Extra tick after done to verify resume runs only once in the same run (C3).
      await tickRelease(rk, depsA);

      const finalA = loadRun(rootA, rk)!;
      if (!finalA.done || finalA.hardStop !== null) {
        return simWorldFailure('dry-run-not-finished', `C1: expected done=true hardStop=null, got ${JSON.stringify(finalA.hardStop)}`);
      }
      for (const id of requiredPostCut) {
        if (finalA.steps[id]?.status !== 'done') {
          return simWorldFailure('post-cut-step-not-done', `C1: step ${id} status=${finalA.steps[id]?.status}`);
        }
      }
      const resumeEvents = readLedger(rootA, rk).filter(r => r.kind === 'rehearsal-resume');
      if (resumeEvents.length !== 1) {
        return simWorldFailure('resume-count-wrong', `C3: expected 1 rehearsal-resume event, got ${resumeEvents.length}`);
      }
      const drillRoot = join(runDir(rootA, rk), 'resume-drill');
      const drillRun = loadRun(drillRoot, VERSION);
      if (!drillRun || drillRun.hardStop !== null || drillRun.steps.cut?.status !== 'done' || drillRun.steps.publish?.status !== 'pending') {
        return simWorldFailure('resume-drill-invalid', `C3: unexpected drill state ${JSON.stringify(drillRun?.hardStop)}`);
      }

      // E2: dry-run feed policy never targets customer update addresses.
      const basePolicy = loadFeedPolicy();
      const dryPolicy = dryRunFeedPolicy(basePolicy);
      if (dryPolicy.public_feed_base === basePolicy.public_feed_base || !dryPolicy.public_feed_base.includes('/rehearsal/feed/')) {
        return simWorldFailure('dry-run-public-url', `E2: unexpected dryRun public_feed_base=${dryPolicy.public_feed_base}`);
      }
      const stagedDir = join(ctx.universeRoot, 'staged-e2');
      mkdirSync(join(stagedDir, dryPolicy.mac.path), { recursive: true });
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const spki = publicKey.export({ type: 'spki', format: 'der' });
      const kid = createHash('sha256').update(spki).digest('hex');
      const unsignedPointer = {
        v: 1,
        channels: { stable: { version: VERSION, darwin: { version: VERSION } } },
        published_at: CLOCK.rehearsalAt,
        kid,
      };
      const signature = (await import('node:crypto')).sign(null, Buffer.from(canonicalJson(unsignedPointer)), privateKey).toString('base64');
      writeFileSync(join(stagedDir, 'pointer.json'), JSON.stringify({ ...unsignedPointer, signature }));
      const zipName = `Elanous-${VERSION}-arm64-mac.zip`;
      writeFileSync(join(stagedDir, dryPolicy.mac.path, zipName), Buffer.from('zip'));
      writeFileSync(join(stagedDir, dryPolicy.mac.path, `${zipName}.blockmap`), Buffer.from('blockmap'));
      writeFileSync(join(stagedDir, dryPolicy.mac.path, 'latest-mac.yml'), `version: ${VERSION}\npath: ${zipName}\n`);
      const plan = planFeedPublish(stagedDir, dryPolicy, undefined, {}, 'elanous', { versions: [], generation: '0' }, join(stagedDir, 'no-notes'));
      const nonRehearsalUpload = plan.uploads.find(u => !u.object.startsWith('rehearsal/'));
      if (nonRehearsalUpload) {
        return simWorldFailure('customer-feed-upload-leak', `E2: upload ${nonRehearsalUpload.object} is not under rehearsal/`);
      }

      // C2: packed service starts on rented Windows machine right after signing; failure stops Windows signing.
      const winOk = await verifyWinServiceStart(ctx.universeRoot, 'answers');
      if (winOk.result.outcome !== 'ok' || winOk.result.serviceStart?.ok !== true || !winOk.phases.includes('service-start')) {
        return simWorldFailure('win-service-start-missing', `C2: expected service-start ok, got ${JSON.stringify(winOk)}`);
      }
      const winFail = await verifyWinServiceStart(ctx.universeRoot, 'ended');
      if (winFail.result.outcome !== 'partial' || winFail.result.fallbackReason !== 'service-start-failed' || winFail.result.signed !== false) {
        return simWorldFailure('win-service-fail-not-caught', `C2: expected service-start-failed, got ${JSON.stringify(winFail.result)}`);
      }
      // C3: the trial could not be prepared, so nothing is known about the service: the signed app goes out, and the result says why.
      for (const [service, why] of [['not prepared', 'ENOSPC'], ['no answer', 'packing elanous-deps-cache.tgz failed']] as const) {
        const { result } = await verifyWinServiceStart(ctx.universeRoot, service);
        if (result.outcome !== 'ok' || !result.signed || result.warning || result.serviceStart?.ok !== false || !result.serviceStart.detail?.includes(why))
          return simWorldFailure('win-trial-held-the-app', `C3 ${service}: ${JSON.stringify(result)}`);
      }

      // U1: Windows start fails in dry run -> Windows feed is held, Mac feed goes on.
      const rootB = join(ctx.universeRoot, 'win-start-holds-win-only');
      mkdirSync(rootB, { recursive: true });
      const nowB = { current: new Date(CLOCK.rehearsalAt) };
      const startedB: string[] = [];
      const mailB: Array<{ to: string; kind: string; body: string }> = [];
      const depsB = makeRehearsalDeps(rootB, nowB, { exits: { 'desktop-win-sign': 1 }, failWinSignReason: 'service-start-failed', started: startedB, mail: mailB });
      createRehearsal(rootB, { version: VERSION, clock: CLOCK }, nowB.current, depsB.planOptions);
      for (let i = 0; i < 35; i += 1) {
        await tickRelease(rk, depsB);
        nowB.current = new Date(nowB.current.getTime() + 60_000);
      }
      const finalB = loadRun(rootB, rk)!;
      if (finalB.steps['desktop-win-sign']?.status !== 'failed' ||
          startedB.includes('desktop-win-feed-stage') || startedB.includes('desktop-feed-publish') ||
          finalB.steps['desktop-mac-feed']?.status !== 'done' || !finalB.done) {
        return simWorldFailure('win-hold-leaked-or-missed', `U1: win=${finalB.steps['desktop-win-sign']?.status}, mac=${finalB.steps['desktop-mac-feed']?.status}, started=${startedB.join(',')}`);
      }

      // U2: the service could not be tried -> Windows goes out, and one card says so.
      const rootD = join(ctx.universeRoot, 'win-trial-not-prepared');
      mkdirSync(rootD, { recursive: true });
      const nowD = { current: new Date(CLOCK.rehearsalAt) };
      const startedD: string[] = [];
      const mailD: Array<{ to: string; kind: string; body: string }> = [];
      const depsD = makeRehearsalDeps(rootD, nowD, { serviceNotTried: 'no answer (exit 1): packing failed', started: startedD, mail: mailD });
      createRehearsal(rootD, { version: VERSION, clock: CLOCK }, nowD.current, depsD.planOptions);
      for (let i = 0; i < 35; i += 1) {
        await tickRelease(rk, depsD);
        nowD.current = new Date(nowD.current.getTime() + 60_000);
      }
      const cards = mailD.filter(m => m.to === 'OP' && m.body.includes('NOT started on a Windows machine: no answer (exit 1): packing failed'));
      if (loadRun(rootD, rk)?.steps['desktop-win-sign']?.status !== 'done' || !startedD.includes('desktop-feed-publish') || cards.length !== 1)
        return simWorldFailure('win-trial-not-said', `U2: win=${loadRun(rootD, rk)?.steps['desktop-win-sign']?.status}, started=${startedD.join(',')}, cards=${cards.length}`);

      // E1: a failing non-Windows step names the step and holds no other step.
      const rootC = join(ctx.universeRoot, 'step-fail-names-only-itself');
      mkdirSync(rootC, { recursive: true });
      const nowC = { current: new Date(CLOCK.rehearsalAt) };
      const startedC: string[] = [];
      const mailC: Array<{ to: string; kind: string; body: string }> = [];
      const depsC = makeRehearsalDeps(rootC, nowC, { exits: { 'mac-sign-check': 1 }, started: startedC, mail: mailC });
      createRehearsal(rootC, { version: VERSION, clock: CLOCK }, nowC.current, depsC.planOptions);
      for (let i = 0; i < 35; i += 1) {
        await tickRelease(rk, depsC);
        nowC.current = new Date(nowC.current.getTime() + 60_000);
      }
      const finalC = loadRun(rootC, rk)!;
      const receiptC = JSON.parse(readFileSync(rehearsalReceiptPath(VERSION, rootC), 'utf8')) as { productFailures: string[] };
      if (!receiptC.productFailures.includes('mac-sign-check') ||
          finalC.steps['desktop-feed-publish']?.status !== 'done' ||
          finalC.steps['desktop-mac-feed']?.status !== 'done') {
        return simWorldFailure('e1-step-fail-held-others', `E1: productFailures=${JSON.stringify(receiptC.productFailures)}, winFeed=${finalC.steps['desktop-feed-publish']?.status}`);
      }

      ctx.recorder.event('release.dry-run.feeds', {
        version: VERSION,
        postCutSteps: requiredPostCut.length,
        resumeEvents: resumeEvents.length,
        winStartFailedHeldOnlyWin: true,
        dryRunBase: dryPolicy.public_feed_base,
      });
      ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 6, costUsd: 0, timeMs: 20 });
      return { ok: true };
      } finally {
        resetElanousConfigDir();
      }
    },
  },
];
