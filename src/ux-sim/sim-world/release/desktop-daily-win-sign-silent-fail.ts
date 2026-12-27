import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { createRun, desktopReleaseWarning, loadRun, readLedger, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import { loadFeedPolicy } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { runWindowsFeedNode } from '../../../../scripts/release-loop/desktop-win-feed-stage.js';
import type { DesktopWinSignDeps, DesktopWinSignResult } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

// The chain comes from graphs/policies/release-desktop-steps.yaml — no step id literals on properties (PLUGIN-ONLY-RATCHET).
const chain = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/release-desktop-steps.yaml'), 'utf8')) as { steps: Array<{ id: string }> }).steps.map(s => s.id);
const [BUILD, SIGN, STAGE, PUBLISH] = chain as [string, string, string, string];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-DAILY-WIN-SIGN-SILENT-FAIL',
  title: 'Daily release fails loudly with masked cause and blocker card when desktop-build or Windows signing fails',
  async run(ctx) {
    const legacyFailures: string[] = [];
    type CapturedAssertion = {
      ok(value: unknown, message?: string): void;
      equal(actual: unknown, expected: unknown, message?: string): void;
      notEqual(actual: unknown, expected: unknown, message?: string): void;
      match(value: string, regexp: RegExp, message?: string): void;
    };
    const checks: CapturedAssertion = assert;
    const assertAll: CapturedAssertion = new Proxy(checks, { get(target, name) {
      const fn = Reflect.get(target, name);
      if (typeof fn !== 'function') return fn;
      return (...args: unknown[]) => { try { fn(...args); } catch (error) { legacyFailures.push(String(error)); } };
    } }) as CapturedAssertion;
    const root = ctx.universeRoot;
    const policy = desktopReleasePolicy();
    const feed = loadFeedPolicy();
    const version = feed.windows_first_stable;
    const commit = createHash('sha1').update(version).digest('hex');
    const prepared = join(root, 'prepared');
    const distDir = join(prepared, policy.cli_dir);
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, policy.cli_package), 'candidate');
    writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({
      version,
      tag: 'v' + version,
      sourceCommit: commit,
      distDir,
      publicRepo: 'fixture/release',
    }));
    const cut = join(root, 'cut.sha');
    writeFileSync(cut, commit);

    const now = new Date('2026-12-18T08:06:00Z');
    const clock = { rehearsalAt: '2026-12-17T23:00Z', cutAt: '2026-12-18T00:00Z', publishAt: '2026-12-18T07:00Z' };
    const planOptions = { railHqHost: null, pregateHosts: [], instanceRoot: root };
    const state = createRun(root, { version, quick: true, clock, prepDir: prepared }, now, planOptions);
    for (const [id, step] of Object.entries(state.steps)) {
      if (!chain.includes(id)) step.status = 'done';
    }
    saveRun(root, state);

    const secretPassword = 'scene-keychain-secret-9182';
    const feedKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const postedCards: Array<{ to: string; body: string }> = [];
    const jobs: Array<() => Promise<void>> = [];

    const executor: ExecDeps = {
      now: () => now,
      stateRoot: root,
      mode: () => 'live',
      planOptions,
      probes: {} as ExecDeps['probes'],
      detect: async () => null,
      alive: () => false,
      post: (to, _kind, body) => {
        postedCards.push({ to, body });
        return 'msg-' + postedCards.length;
      },
      start(step, cmd, logPath, rcPath) {
        assertAll.ok(cmd.includes('--daily') && cmd.includes(step.id));
        jobs.push(async () => {
          const logs = dirname(rcPath);
          writeFileSync(join(logs, 'verify.rc'), '0');
          const receiptPath = join(logs, step.id + '.receipt.json');
          const logLines: string[] = [];
          const exitCode = await runDailyDesktopCli([step.id, version, prepared, cut], receiptPath, {
            build: context => runDesktopBuild(context, (program, args) => {
              if (program === 'git' && args[0] === 'clone') mkdirSync(args.at(-1)!);
              if (program === 'eln') {
                return {
                  status: 1,
                  stdout: '',
                  stderr: `keychain unlock error password=${secretPassword}`,
                };
              }
              return { status: 0, stdout: '', stderr: '' };
            }),
            sign: async () => { throw new Error('Scene has no signing host'); },
            logError: line => logLines.push(line),
            secrets: { APPLE_SIGN_KEYCHAIN_PASSWORD: secretPassword },
          });
          writeFileSync(logPath, logLines.join('\n') + '\n');
          writeFileSync(rcPath, String(exitCode));
        });
        return process.pid;
      },
    };

    await tickRelease(version, executor);
    assertAll.equal(jobs.length, 1);
    await jobs.shift()?.();
    await tickRelease(version, executor);
    // Windows signing does not need the Mac receipt (#48996): it starts at once and the Mac stop waits for its result.
    const signing = loadRun(root, version)!;
    assertAll.equal(signing.steps[SIGN]!.status, 'running', 'win-sign must not be silently skipped on desktop-build failure');
    assertAll.equal(signing.hardStop, null);
    assertAll.equal(jobs.length, 1);
    await jobs.shift()?.();
    await tickRelease(version, executor);

    const after = loadRun(root, version)!;
    const rows = readLedger(root, version);
    const buildStep = after.steps[BUILD]!;
    const signStep = after.steps[SIGN]!;
    const stageStep = after.steps[STAGE]!;
    const publishStep = after.steps[PUBLISH]!;

    assertAll.equal(buildStep.status, 'failed');
    assertAll.notEqual(buildStep.by, 'graph(soft-fail)');
    assertAll.equal(signStep.status, 'failed');
    assertAll.ok(rows.some(r => r.step === SIGN && r.kind === 'windows-held'));
    assertAll.equal(stageStep.status, 'pending');
    assertAll.equal(publishStep.status, 'pending');
    assertAll.ok(after.hardStop, 'desktop-build failure must raise hardStop');
    assertAll.equal(after.hardStop?.step, BUILD);
    assertAll.ok(desktopReleaseWarning(after)?.includes(BUILD));
    assertAll.ok(rows.some(r => r.step === BUILD && r.kind === 'step-failed' && r.hard === true));
    assertAll.ok(!rows.some(r => r.step === BUILD && r.kind === 'step-warn'));

    const buildReceipt = JSON.parse(readFileSync(join(runDir(root, version), 'logs', BUILD + '.receipt.json'), 'utf8')) as Record<string, unknown>;
    const buildLog = readFileSync(join(runDir(root, version), 'logs', BUILD + '.log'), 'utf8');
    assertAll.equal(buildReceipt.outcome, 'fail');
    assertAll.equal(buildReceipt.causeKind, 'mac-signing');
    assertAll.ok(!String(buildReceipt.cause).includes(secretPassword), 'receipt must mask signing secret');
    assertAll.ok(!buildLog.includes(secretPassword), 'step log must mask signing secret');
    assertAll.ok(buildLog.includes('causeKind=mac-signing'), 'step log must record causeKind');

    const opCard = postedCards.find(c => c.to === 'OP' && c.body.includes(BUILD));
    assertAll.ok(opCard, 'OP must receive a release blocker card');
    assertAll.ok(opCard?.body.includes('mac-signing'), 'OP blocker card must carry causeKind');
    assertAll.ok(!opCard?.body.includes(secretPassword), 'OP blocker card must not leak secrets');

    const e2Logs = join(root, 'e2-logs');
    mkdirSync(e2Logs, { recursive: true });
    writeFileSync(join(e2Logs, 'verify.rc'), '0');
    writeFileSync(join(e2Logs, BUILD + '.rc'), '0');
    writeFileSync(join(e2Logs, BUILD + '.output.json'), JSON.stringify({
      version, commit, outcome: 'ok', assetsDir: join(root, 'assets'), assets: [],
    }));
    const unsignedSignReceipt = join(e2Logs, SIGN + '.receipt.json');
    const e2LogsCollected: string[] = [];
    const e2Exit = await runDailyDesktopCli([SIGN, version, prepared, cut], unsignedSignReceipt, {
      sign: async () => ({
        outcome: 'ok',
        verdict: 'pass',
        version,
        commit,
        signed: true,
        signing: 'mac-ad-hoc/windows-unsigned',
        hostRole: 'role:win-sign',
        host: 'win-host',
        assetsDir: join(root, 'assets'),
        unsignedAssetsDir: join(root, 'assets'),
        assets: [],
        unsignedAssets: [],
        verification: { signature: 'valid', timestamped: true, publisherCn: 'Elanous', sha256: 'e'.repeat(64) },
        remoteCleaned: true,
        summary: 'unsigned',
      }),
      feed: (context, options) => runWindowsFeedNode(context, options),
      logError: line => e2LogsCollected.push(line),
      secrets: { [policy.feed_signing_key_env]: feedKey },
    });
    assertAll.equal(e2Exit, 1);
    const e2Receipt = JSON.parse(readFileSync(unsignedSignReceipt, 'utf8')) as Record<string, unknown>;
    assertAll.equal(e2Receipt.causeKind, 'win-signing-unsigned');
    assertAll.match(String(e2Receipt.cause), /Unsigned Windows builder path/);
    assertAll.ok(e2LogsCollected.some(l => l.includes('causeKind=win-signing-unsigned')));

    // E1 injects an actual secret-bearing failure rather than a secret-free configuration error.
    const e1Logs = join(root, 'e1-logs');
    mkdirSync(e1Logs, { recursive: true });
    writeFileSync(join(e1Logs, 'verify.rc'), '0');
    const e1Lines: string[] = [];
    const e1ReceiptPath = join(e1Logs, BUILD + '.receipt.json');
    const e1Exit = await runDailyDesktopCli([BUILD, version, prepared, cut], e1ReceiptPath, {
      build: async () => { throw new Error(`keychain unlock error credential-${secretPassword}`); },
      secrets: { APPLE_SIGN_KEYCHAIN_PASSWORD: secretPassword }, env: { ...process.env, NODE_ENV: 'test' },
      logError: line => e1Lines.push(line),
    });
    const e1Receipt = JSON.parse(readFileSync(e1ReceiptPath, 'utf8')) as Record<string, unknown>;

    // Exercise both sides of the actual Windows signing entry, with valid installer evidence.
    const labels = ['mac-ad-hoc/windows-unsigned', 'mac-developer-id-notarized/windows-unsigned', 'windows-signed-extra', '', 'mac-ad-hoc/windows-signed'];
    const signedExits: number[] = [];
    for (let i = 0; i < labels.length; i++) {
      const logs = join(root, 'e2-path-' + i);
      mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, 'verify.rc'), '0');
      const label = labels[i]!;
      const digest = 'e'.repeat(64);
      signedExits.push(await runDailyDesktopCli([SIGN, version, prepared, cut], join(logs, SIGN + '.receipt.json'), {
        sign: async (_context: GraphContext, _deps?: DesktopWinSignDeps): Promise<DesktopWinSignResult> => ({ outcome: 'ok', verdict: 'pass', version, commit, signed: true, signing: label as DesktopWinSignResult['signing'],
          hostRole: 'role:win-sign', host: 'win-host', assetsDir: logs, unsignedAssetsDir: logs,
          assets: [{ name: 'fixture.exe', sha256: digest }], unsignedAssets: [],
          verification: { signature: 'valid', timestamped: true, publisherCn: 'Elanous', sha256: digest },
          remoteCleaned: true, summary: 'fixture' }),
        logError() {},
      }));
    }
    // A forged previous sign result must not reach the real feed node, even if its rc says success.
    const publishLogs = join(root, 'e2-publish');
    mkdirSync(publishLogs, { recursive: true });
    writeFileSync(join(publishLogs, 'verify.rc'), '0');
    writeFileSync(join(publishLogs, SIGN + '.rc'), '0');
    writeFileSync(join(publishLogs, SIGN + '.output.json'), JSON.stringify({ version, commit, outcome: 'ok', signing: 'mac-ad-hoc/windows-unsigned' }));
    writeFileSync(join(publishLogs, STAGE + '.rc'), '0');
    writeFileSync(join(publishLogs, STAGE + '.output.json'), JSON.stringify({ version, commit, outcome: 'ok' }));
    let feedVisits = 0;
    const publishExit = await runDailyDesktopCli([PUBLISH, version, prepared, cut], join(publishLogs, PUBLISH + '.receipt.json'), {
      feed: (context, options) => { feedVisits++; return runWindowsFeedNode(context, options); },
      logError() {},
    });

    // F1: exercise the real daily CLI across failure, successful retry, and a later failure.
    const retryRoot = join(root, 'f1-retry');
    const retryPrepared = join(retryRoot, 'prepared');
    const retryDist = join(retryPrepared, policy.cli_dir);
    const retryLogs = join(retryRoot, 'logs');
    const retryVersion = '0.4.27';
    mkdirSync(retryDist, { recursive: true });
    mkdirSync(retryLogs, { recursive: true });
    writeFileSync(join(retryDist, policy.cli_package), 'candidate');
    writeFileSync(join(retryPrepared, policy.release_manifest), JSON.stringify({
      version: retryVersion, tag: 'v' + retryVersion, sourceCommit: commit,
      distDir: retryDist, publicRepo: 'fixture/release',
    }));
    const retryCut = join(retryRoot, 'cut.sha');
    writeFileSync(retryCut, commit);
    const retryReceipt = join(retryLogs, BUILD + '.receipt.json');
    const retryOutput = join(retryLogs, BUILD + '.output.json');
    const retryArgs = [BUILD, retryVersion, retryPrepared, retryCut];
    const failBuild = async () => { throw new Error('Mac signing failed'); };
    const firstExit = await runDailyDesktopCli(retryArgs, retryReceipt, { build: failBuild, logError() {} });
    const secondExit = await runDailyDesktopCli(retryArgs, retryReceipt, {
      build: async () => ({ outcome: 'ok', assetsDir: retryLogs, assets: [], signing: 'mac-developer-id' }) as never,
      logError() {},
    });
    const successReceipt = readFileSync(retryReceipt, 'utf8');
    const successOutput = secondExit === 0 ? readFileSync(retryOutput, 'utf8') : '';
    const thirdExit = await runDailyDesktopCli(retryArgs, retryReceipt, { build: failBuild, logError() {} });
    const finalReceipt = readFileSync(retryReceipt, 'utf8');
    const finalOutput = (() => { try { return readFileSync(retryOutput, 'utf8'); } catch { return ''; } })();
    const causeText = 'Mac signing configuration unavailable (eln secret env exited 1): ELANOUS_MAC_SIGN_IDENTITY, ELANOUS_MAC_SIGN_KEYCHAIN, ELANOUS_MAC_NOTARY_PROFILE, APPLE_SIGN_KEYCHAIN_PASSWORD';
    const logCause = buildLog.split('\n').find(line => line.includes('causeKind=')) ?? '';
    const graphBlocker = { status: buildStep.status, owner: after.hardStop?.step ?? null,
      soft: buildStep.by === 'graph(soft-fail)', card: !!opCard, stage: stageStep.status, publish: publishStep.status };
    const expectedBlocker = { status: 'failed', owner: BUILD, soft: false, card: true, stage: 'pending', publish: 'pending' };
    const cases: Array<{ part: string; event: string; expect: unknown; observed: unknown }> = [
      { part: 'C1.1', event: 'desktop-build cause in graph log', expect: true, observed: logCause.includes(causeText) },
      { part: 'C1.2', event: 'desktop-build cause in graph receipt', expect: true, observed: String(buildReceipt.cause).includes(causeText) },
      { part: 'C1.3', event: 'failed desktop build blocks release with OP card', expect: expectedBlocker, observed: graphBlocker },
      { part: 'E1.1', event: 'signing secret masked in log and receipt', expect: [1, '[desktop-build] causeKind=mac-signing cause=keychain unlock error credential-[REDACTED]', 'keychain unlock error credential-[REDACTED]'], observed: [e1Exit, e1Lines[0], e1Receipt.cause] },
      { part: 'E1.2', event: 'signing cause retained in log and receipt', expect: ['mac-signing', 'mac-signing'], observed: [e1Lines[0]?.match(/causeKind=([^ ]+)/)?.[1] ?? '', e1Receipt.causeKind] },
      { part: 'E2.1', event: 'non-signed Windows paths rejected', expect: [1, 1, 1, 1], observed: signedExits.slice(0, 4) },
      { part: 'E2.2', event: 'unsigned Windows feed never reaches publisher', expect: { exit: 1, feedVisits: 0 }, observed: { exit: publishExit, feedVisits } },
      { part: 'E2.3', event: 'signed Windows path accepted', expect: 0, observed: signedExits[4] },
      { part: 'U1.1', event: 'live graph signing failure cause in log', expect: true, observed: logCause.includes(causeText) },
      { part: 'U1.2', event: 'live graph signing failure cause in receipt', expect: true, observed: String(buildReceipt.cause).includes(causeText) },
      { part: 'U1.3', event: 'live graph signing failure raises blocker', expect: expectedBlocker, observed: graphBlocker },
      { part: 'U1.4', event: 'win-sign actually runs and fails rather than silently skipping', expect: ['running', 'failed'], observed: [signing.steps[SIGN]!.status, signStep.status] },
      { part: 'F1', event: 'failed build, successful retry, then failed re-entry',
        expect: { firstExit: 1, secondExit: 0, outcome: 'ok', thirdExit: 1, preserved: true },
        observed: { firstExit, secondExit, outcome: JSON.parse(successReceipt).outcome, thirdExit,
          preserved: finalReceipt === successReceipt && finalOutput === successOutput && successOutput !== '' } },
    ];
    const failures = cases.filter(c => JSON.stringify(c.expect) !== JSON.stringify(c.observed))
      .map(c => `${c.part} ${c.event}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(c.observed)}`);
    if (!failures.length) failures.push(...legacyFailures.map(e => `existing check: expected pass, observed ${e}`));
    if (failures.length) throw new Error(failures.join('\u2028'));

    ctx.recorder.step('desktop-daily-win-sign-silent-fail-verified');
    return { ok: true };
  },
}];
