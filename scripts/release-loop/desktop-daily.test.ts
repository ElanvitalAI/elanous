import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopReleasePolicy } from './desktop-build-node.js';
import { runDailyDesktop, runDailyDesktopCli, sanitizeDailyError } from './desktop-daily.js';
import { isSignedWindowsBuilder } from './desktop-win-sign-node.js';
import { loadFeedPolicy } from './desktop-feed-publish.js';
import { stageWindowsFeed, type WinReceipt } from './desktop-win-feed-stage.js';
import { fixtureFeedKey } from './desktop-win-feed-key.fixture.js';

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-daily-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setupPrepared(root: string, version: string, commit: string) {
  const policy = desktopReleasePolicy();
  const prepared = join(root, 'prepared');
  const distDir = join(prepared, policy.cli_dir);
  const logs = join(root, 'logs');
  mkdirSync(distDir, { recursive: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(distDir, policy.cli_package), 'pkg');
  writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({
    version,
    tag: 'v' + version,
    sourceCommit: commit,
    distDir,
    publicRepo: 'fixture/release',
  }));
  const cut = join(root, 'cut.sha');
  writeFileSync(cut, commit);
  writeFileSync(join(logs, 'verify.rc'), '0');
  return { prepared, logs, cut };
}

describe('desktop-daily', () => {
  for (const scenario of ['version', 'commit', 'missing-cut', 'matching'] as const) {
    test(`retry preserves only matching current identity: ${scenario}`, async () => {
      const root = scratch(), version = '0.4.25', commit = 'a'.repeat(40);
      const { prepared, logs, cut } = setupPrepared(root, version, commit);
      const receipt = join(logs, 'desktop-build.receipt.json');
      const output = join(logs, 'desktop-build.output.json');
      const oldReceipt = JSON.stringify({ outcome: 'ok', version, commit });
      const oldOutput = JSON.stringify({ outcome: 'ok', version, commit });
      writeFileSync(receipt, oldReceipt); writeFileSync(output, oldOutput);
      if (scenario === 'commit') writeFileSync(cut, 'b'.repeat(40));
      if (scenario === 'missing-cut') rmSync(cut);
      const code = await runDailyDesktopCli(['desktop-build', scenario === 'version' ? '0.4.26' : version, prepared, cut], receipt,
        { build: async () => { throw new Error('Mac signing failed'); }, logError: () => {} });
      expect(code).toBe(1);
      if (scenario === 'matching') {
        expect(readFileSync(receipt, 'utf8')).toBe(oldReceipt);
        expect(readFileSync(output, 'utf8')).toBe(oldOutput);
      } else {
        expect(JSON.parse(readFileSync(receipt, 'utf8')).outcome).toBe('fail');
        expect(existsSync(output)).toBe(false);
      }
    });
  }
  test('C1/E1: runDailyDesktopCli writes masked cause line to log and failure receipt without leaking signing secrets', async () => {
    const root = scratch();
    const version = loadFeedPolicy().windows_first_stable;
    const commit = 'a'.repeat(40);
    const { prepared, logs, cut } = setupPrepared(root, version, commit);
    const receipt = join(logs, 'desktop-build.receipt.json');
    const secretVal = 'super-secret-keychain-pass-9876';
    const azureSecret = 'azure-client-secret-4321';
    const logged: string[] = [];

    const exitCode = await runDailyDesktopCli(['desktop-build', version, prepared, cut], receipt, {
      build: async () => {
        throw new Error(
          `security unlock-keychain failed password=${secretVal} token=${azureSecret} -----BEGIN PRIVATE KEY-----\nSECRETKEYDATA\n-----END PRIVATE KEY-----`,
        );
      },
      logError: (line) => logged.push(line),
      secrets: { APPLE_SIGN_KEYCHAIN_PASSWORD: secretVal },
      env: { AZURE_CLIENT_SECRET: azureSecret },
    });

    expect(exitCode).toBe(1);
    expect(logged.length).toBeGreaterThanOrEqual(2);
    expect(logged[0]).toContain('causeKind=mac-signing');
    expect(logged[0]).not.toContain(secretVal);
    expect(logged[0]).not.toContain(azureSecret);
    expect(logged[0]).not.toContain('SECRETKEYDATA');
    expect(logged[0]).toContain('[REDACTED]');
    const stored = JSON.parse(readFileSync(receipt, 'utf8')) as Record<string, unknown>;
    expect(stored.outcome).toBe('fail');
    expect(stored.causeKind).toBe('mac-signing');
    expect(String(stored.cause)).not.toContain(secretVal);
    expect(String(stored.cause)).not.toContain(azureSecret);
    expect(String(stored.cause)).toContain('[REDACTED]');
  });

  test('E1: sanitizeDailyError masks inline URL credentials and env secrets while keeping causeKind', () => {
    const out = sanitizeDailyError(
      new Error('dist:win:signed exited 1: https://user:topsecret99@myorg.codesigning.azure.net/ failed'),
      'desktop-win-sign',
      {},
      { ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://myorg.codesigning.azure.net/' },
    );
    expect(out.causeKind).toBe('win-signing');
    expect(out.cause).not.toContain('topsecret99');
    expect(out.cause).not.toContain('myorg.codesigning.azure.net');
    expect(out.cause).toContain('[REDACTED');
  });

  test('E2: rejects non-windows-signed builder labels in desktop-win-sign, stage prerequisite, and stageWindowsFeed', async () => {
    expect(isSignedWindowsBuilder('mac-ad-hoc/windows-signed')).toBe(true);
    expect(isSignedWindowsBuilder('mac-developer-id-notarized/windows-unsigned')).toBe(false);
    expect(isSignedWindowsBuilder('mac-ad-hoc/windows-unsigned')).toBe(false);

    const root = scratch();
    const version = loadFeedPolicy().windows_first_stable;
    const commit = 'b'.repeat(40);
    const { prepared, logs, cut } = setupPrepared(root, version, commit);
    writeFileSync(join(logs, 'desktop-build.rc'), '0');
    writeFileSync(join(logs, 'desktop-build.output.json'), JSON.stringify({
      version, commit, outcome: 'ok', assetsDir: join(root, 'assets'), assets: [],
    }));
    const signReceipt = join(logs, 'desktop-win-sign.receipt.json');

    await expect(runDailyDesktop(['desktop-win-sign', version, prepared, cut], signReceipt, {
      build: async () => { throw new Error('unused'); },
      sign: async () => ({
        outcome: 'ok',
        verdict: 'pass',
        version,
        commit,
        signed: true,
        signing: 'mac-ad-hoc/windows-unsigned',
        hostRole: 'role:win-sign',
        host: 'win1',
        assetsDir: join(root, 'assets'),
        unsignedAssetsDir: join(root, 'assets'),
        assets: [],
        unsignedAssets: [],
        verification: { signature: 'valid', timestamped: true, publisherCn: 'Test', sha256: 'c'.repeat(64) },
        remoteCleaned: true,
        summary: 'forged',
      }),
      feed: async () => 0,
    })).rejects.toThrow(/Unsigned Windows builder path/);
    expect(existsSync(signReceipt)).toBe(false);

    writeFileSync(join(logs, 'desktop-win-sign.rc'), '0');
    writeFileSync(join(logs, 'desktop-win-sign.output.json'), JSON.stringify({
      version, commit, outcome: 'ok', signing: 'mac-developer-id-notarized/windows-unsigned',
    }));
    const stageReceipt = join(logs, 'desktop-win-feed-stage.receipt.json');
    await expect(runDailyDesktop(['desktop-win-feed-stage', version, prepared, cut], stageReceipt)).rejects.toThrow(
      /Unsigned Windows builder path/,
    );

    const policy = loadFeedPolicy();
    const badWinReceipt = {
      outcome: 'ok',
      verdict: 'pass',
      signed: true,
      signing: 'mac-ad-hoc/windows-unsigned',
      version,
      commit,
      assetsDir: join(root, 'assets'),
      assets: [{ name: `Elanous-${version}-windows-x64-setup.exe`, sha256: 'd'.repeat(64) }],
      verification: { signature: 'valid', timestamped: true, publisherCn: 'Elanous', sha256: 'd'.repeat(64) },
    } as WinReceipt;
    const feedKey = fixtureFeedKey();
    expect(() => stageWindowsFeed(badWinReceipt, policy, 'elanous', {
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Elanous',
      ELANOUS_DESKTOP_FEED_SIGNING_KID: feedKey.kid,
      ELANOUS_DESKTOP_FEED_SIGNING_KEY: feedKey.publicPem,
    }, feedKey.signer)).toThrow(/unsigned builder path/);
  });
});
