import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopReleasePolicy } from './desktop-build-node.js';
import { runDailyDesktop, runDailyDesktopCli, sanitizeDailyError } from './desktop-daily.js';
import { isSignedWindowsBuilder } from './desktop-win-sign-node.js';
import { loadFeedPolicy } from './desktop-feed-publish.js';
import { stageWindowsFeedWithKey, type WinReceipt } from './desktop-win-feed-stage.js';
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
  writeFileSync(join(logs, 'cli-version.rc'), '0');
  return { prepared, logs, cut };
}

describe('desktop-daily', () => {
  test('0.4.25 requires a successful CLI check, not public notes verification', async () => {
    const root = scratch(), version = '0.4.25', commit = 'a'.repeat(40);
    const { prepared, logs, cut } = setupPrepared(root, version, commit);
    const receipt = join(logs, 'desktop-build.receipt.json');
    const deps = { build: async () => { throw new Error('build reached'); }, sign: async () => { throw new Error('unused'); }, feed: async () => 0 };
    writeFileSync(join(logs, 'cli-version.rc'), '1');
    await expect(runDailyDesktop(['desktop-build', version, prepared, cut], receipt, deps)).rejects.toThrow('Failed prerequisite: cli-version');
    writeFileSync(join(logs, 'cli-version.rc'), '0');
    rmSync(join(logs, 'verify.rc'));
    await expect(runDailyDesktop(['desktop-build', version, prepared, cut], receipt, deps)).rejects.toThrow('build reached');
  });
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
  test('0.4.27: the Mac app is built without a published release; its feed goes out only on the recorded verdict, from the whole build receipt', async () => {
    const root = scratch(), version = '0.4.27', commit = 'a'.repeat(40);
    const { prepared, logs, cut } = setupPrepared(root, version, commit);
    writeFileSync(join(logs, 'verify.rc'), '0'); // says nothing about a public step of this version
    const built = { outcome: 'ok', assetsDir: logs, assets: [{ name: 'app.dmg', sha256: 'b'.repeat(64) }], signing: 'mac-developer-id', macSign: { ok: true }, macUpdate: { zip: 'app.zip' } };
    const fed: unknown[] = [];
    const visit = (id: string) => runDailyDesktopCli([id, version, prepared, cut], join(logs, `${id}.receipt.json`), { logError: () => {},
      build: async () => built as never, macFeed: async (_context, build) => { fed.push(build); return { outcome: 'ok', version, commit, macFeedVerified: true }; } });
    expect(await visit('desktop-build')).toBe(0);
    writeFileSync(join(logs, 'desktop-build.rc'), '0');
    expect(fed).toEqual([]);
    expect(await visit('desktop-mac-feed')).toBe(1);
    expect(fed).toEqual([]);
    writeFileSync(join(logs, 'verify.desktop-gate.json'), JSON.stringify({ version, pass: true, basis: 'ok', reason: 'publish exited 0' }));
    expect(await visit('desktop-mac-feed')).toBe(0);
    expect(fed).toEqual([{ ...built, version, commit }]);
    expect(JSON.parse(readFileSync(join(logs, 'desktop-mac-feed.receipt.json'), 'utf8'))).toMatchObject({ outcome: 'ok', version, commit, macFeedVerified: true });
  });
  test('stages signed current-cut Windows output before publish, but never publishes before the verdict', async () => {
    const root = scratch(), version = '0.4.27', commit = 'a'.repeat(40);
    const { prepared, logs, cut } = setupPrepared(root, version, commit);
    writeFileSync(join(logs, 'desktop-win-sign.rc'), '0');
    writeFileSync(join(logs, 'desktop-win-sign.output.json'), JSON.stringify({ version, commit, outcome: 'ok', signing: 'mac-ad-hoc/windows-signed' }));
    const visits: string[] = [];
    const deps = {
      build: async () => { throw new Error('unexpected build'); },
      sign: async () => { throw new Error('unexpected sign'); },
      feed: async (context: { nodeId?: string; input: { app?: unknown } }, port: { finish: (node: string, version: string, result: Record<string, unknown>) => number }) => {
        expect(context.input.app).toBe('elanous');
        visits.push(context.nodeId!);
        return port.finish(context.nodeId!, version, { outcome: 'ok', version, commit, stagedDir: root });
      },
    } as unknown as NonNullable<Parameters<typeof runDailyDesktop>[2]>;
    await runDailyDesktop(['desktop-win-feed-stage', version, prepared, cut], join(logs, 'desktop-win-feed-stage.receipt.json'), deps);
    expect(visits).toEqual(['desktop-win-feed-stage']);
    await expect(runDailyDesktop(['desktop-feed-publish', version, prepared, cut], join(logs, 'desktop-feed-publish.receipt.json'), deps)).rejects.toThrow('Failed prerequisite: publish');
    expect(visits).toEqual(['desktop-win-feed-stage']);
  });

  test('rejects an earlier cut signature before staging the new cut', async () => {
    const root = scratch(), version = '0.4.27', commit = 'b'.repeat(40);
    const { prepared, logs, cut } = setupPrepared(root, version, commit);
    writeFileSync(join(logs, 'desktop-win-sign.rc'), '0');
    writeFileSync(join(logs, 'desktop-win-sign.output.json'), JSON.stringify({ version, commit: 'a'.repeat(40), outcome: 'ok', signing: 'mac-ad-hoc/windows-signed' }));
    let called = false;
    const deps = { build: async () => {}, sign: async () => {}, feed: async () => { called = true; } } as unknown as NonNullable<Parameters<typeof runDailyDesktop>[2]>;
    await expect(runDailyDesktop(['desktop-win-feed-stage', version, prepared, cut], join(logs, 'desktop-win-feed-stage.receipt.json'), deps)).rejects.toThrow('Wrong desktop receipt');
    expect(called).toBe(false);
  });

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
    expect(() => stageWindowsFeedWithKey(badWinReceipt, policy, 'elanous', {
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Elanous',
      ELANOUS_DESKTOP_FEED_SIGNING_KID: feedKey.kid,
      ELANOUS_DESKTOP_FEED_SIGNING_KEY: feedKey.publicPem,
    }, feedKey.signer)).toThrow(/unsigned builder path/);
  });
});
