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
import type { SimWorldScenario } from '../types.js';

// The chain comes from graphs/policies/release-desktop-steps.yaml — no step id literals on properties (PLUGIN-ONLY-RATCHET).
const chain = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/release-desktop-steps.yaml'), 'utf8')) as { steps: Array<{ id: string }> }).steps.map(s => s.id);
const [BUILD, SIGN, STAGE, PUBLISH] = chain as [string, string, string, string];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-DAILY-WIN-SIGN-SILENT-FAIL',
  title: 'Daily release fails loudly with masked cause and blocker card when desktop-build or Windows signing fails',
  async run(ctx) {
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
        assert.ok(cmd.includes('--daily') && cmd.includes(step.id));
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
    assert.equal(jobs.length, 1);
    await jobs.shift()!();
    await tickRelease(version, executor);
    // Windows signing does not need the Mac receipt (#48996): it starts at once and the Mac stop waits for its result.
    const signing = loadRun(root, version)!;
    assert.equal(signing.steps[SIGN]!.status, 'running', 'win-sign must not be silently skipped on desktop-build failure');
    assert.equal(signing.hardStop, null);
    assert.equal(jobs.length, 1);
    await jobs.shift()!();
    await tickRelease(version, executor);

    const after = loadRun(root, version)!;
    const rows = readLedger(root, version);
    const buildStep = after.steps[BUILD]!;
    const signStep = after.steps[SIGN]!;
    const stageStep = after.steps[STAGE]!;
    const publishStep = after.steps[PUBLISH]!;

    assert.equal(buildStep.status, 'failed');
    assert.notEqual(buildStep.by, 'graph(soft-fail)');
    assert.equal(signStep.status, 'failed');
    assert.ok(rows.some(r => r.step === SIGN && r.kind === 'windows-held'));
    assert.equal(stageStep.status, 'pending');
    assert.equal(publishStep.status, 'pending');
    assert.ok(after.hardStop, 'desktop-build failure must raise hardStop');
    assert.equal(after.hardStop.step, BUILD);
    assert.ok(desktopReleaseWarning(after)?.includes(BUILD));
    assert.ok(rows.some(r => r.step === BUILD && r.kind === 'step-failed' && r.hard === true));
    assert.ok(!rows.some(r => r.step === BUILD && r.kind === 'step-warn'));

    const buildReceipt = JSON.parse(readFileSync(join(runDir(root, version), 'logs', BUILD + '.receipt.json'), 'utf8')) as Record<string, unknown>;
    const buildLog = readFileSync(join(runDir(root, version), 'logs', BUILD + '.log'), 'utf8');
    assert.equal(buildReceipt.outcome, 'fail');
    assert.equal(buildReceipt.causeKind, 'mac-signing');
    assert.ok(!String(buildReceipt.cause).includes(secretPassword), 'receipt must mask signing secret');
    assert.ok(!buildLog.includes(secretPassword), 'step log must mask signing secret');
    assert.ok(buildLog.includes('causeKind=mac-signing'), 'step log must record causeKind');

    const opCard = postedCards.find(c => c.to === 'OP' && c.body.includes(BUILD));
    assert.ok(opCard, 'OP must receive a release blocker card');
    assert.ok(opCard.body.includes('mac-signing'), 'OP blocker card must carry causeKind');
    assert.ok(!opCard.body.includes(secretPassword), 'OP blocker card must not leak secrets');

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
    assert.equal(e2Exit, 1);
    const e2Receipt = JSON.parse(readFileSync(unsignedSignReceipt, 'utf8')) as Record<string, unknown>;
    assert.equal(e2Receipt.causeKind, 'win-signing-unsigned');
    assert.match(String(e2Receipt.cause), /Unsigned Windows builder path/);
    assert.ok(e2LogsCollected.some(l => l.includes('causeKind=win-signing-unsigned')));

    ctx.recorder.step('desktop-daily-win-sign-silent-fail-verified');
    return { ok: true };
  },
}];
