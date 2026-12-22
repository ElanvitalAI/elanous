import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { startDesktopAutoUpdater, type AutoUpdaterLike } from '../../../../apps/desktop/src/auto-update.js';
import { canonicalJson } from '../../../../apps/desktop/src/doctor-remedy.js';
import type { CommandRunner, GraphContext } from '../../../../scripts/release-loop/node-verdict.js';

export const simWorldScenarios = [{
  id: 'GOAL-MAC-UPDATE-FEED-PUBLISH-PROOF',
  title: 'Verified Mac publication, official updater pointer and promised-platform doctor',
  async run() {
    // Release-only modules load inside the run, so the shipped sim catalog stays out of the release build closure.
    const { desktopReleasePolicy, stageMacUpdate } = await import('../../../../scripts/release-loop/desktop-build-node.js');
    const { loadFeedPolicy } = await import('../../../../scripts/release-loop/desktop-feed-publish.js');
    const { publishMacFeed } = await import('../../../../scripts/release-loop/desktop-mac-feed.js');
    const { runDailyDesktop } = await import('../../../../scripts/release-loop/desktop-daily.js');
    const { checkPlatformFeed, checkReleaseFeed } = await import('../../../../scripts/release-loop/release-feed-check.js');
    const { fixtureFeedKey } = await import('../../../../scripts/release-loop/desktop-win-feed-key.fixture.js');
    const root = mkdtempSync(join(tmpdir(), 'mac-feed-proof-'));
    try {
      const policy = loadFeedPolicy(), release = desktopReleasePolicy(), vault = fixtureFeedKey();
      const version = '0.4.24', commit = 'a'.repeat(40), source = join(root, 'source'), assetsDir = join(root, 'assets');
      for (const p of [source, assetsDir, join(root, release.cli_dir)]) mkdirSync(p);
      const dmg = 'Elanous-' + version + '-arm64.dmg', zip = 'Elanous-' + version + '-arm64-mac.zip';
      writeFileSync(join(source, zip), 'synthetic notarized app ZIP'); writeFileSync(join(source, zip + '.blockmap'), 'blockmap');
      writeFileSync(join(assetsDir, dmg), 'synthetic notarized DMG');
      const sha256 = createHash('sha256').update(readFileSync(join(assetsDir, dmg))).digest('hex');
      const macUpdate = await stageMacUpdate(source, assetsDir, version);
      writeFileSync(join(root, release.release_manifest), JSON.stringify({ version, tag: 'v' + version, sourceCommit: commit, publicRepo: 'fixture/release', distDir: join(root, release.cli_dir) }));
      const graph = parse(readFileSync(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url), 'utf8'));
      const desktop = parse(readFileSync(new URL('../../../../graphs/policies/release-desktop-steps.yaml', import.meta.url), 'utf8'));
      const context = { graphId: graph.graph_id, nodeId: desktop.steps[0].id, input: { version }, outputs: {
        prepare: { out: root, commit }, 'version-release': { commit }, verify: { outcome: 'ok' },
      } } as unknown as GraphContext;
      const build = { outcome: 'ok', version, commit, assetsDir, assets: [{ name: dmg, sha256 }], macUpdate, macSign: { ok: true, dmg: { name: dmg } } };
      const objects = new Map<string, Buffer>(), uploaded: string[] = [], commands: string[] = [];
      const win = Buffer.from('signed Windows installer'), winHash = createHash('sha512').update(win).digest('base64');
      const signPointer = (p: any) => { const { signature, ...unsigned } = p; return { ...unsigned, signature: vault.signer.sign(Buffer.from(canonicalJson(unsigned))) }; };
      const putPointer = (p: any) => objects.set(policy.feed_prefix + 'pointer.json', Buffer.from(JSON.stringify(signPointer(p))));
      putPointer({ v: 1, kid: vault.kid, published_at: new Date().toISOString(), channels: { stable: { version,
        win32: { version } } } });
      objects.set(policy.feed_prefix + policy.windows_stable_path + policy.windows_manifest, Buffer.from(stringify({ version, path: 'setup.exe', sha512: winHash })));
      objects.set(policy.feed_prefix + policy.windows_stable_path + 'setup.exe', win);
      const get = (async (input: any, init?: RequestInit) => {
        if (new Headers(init?.headers).has('If-None-Match')) return new Response(null, { status: 304 });
        const url = new URL(String(input)), key = policy.feed_prefix + url.pathname.slice(new URL(policy.public_feed_base).pathname.length);
        const body = objects.get(key);
        return new Response(body ? new Uint8Array(body) : null, { status: body ? 200 : 404, headers: { 'x-goog-generation': '1', etag: 'fixture' } });
      });
      const run: CommandRunner = (command, args) => {
        commands.push(command + ' ' + args.slice(0, 3).join(' '));
        if (command === 'ditto') mkdirSync(join(args.at(-1)!, release.mac_sign.app_bundle));
        return { status: 0, stdout: 'source=' + release.mac_sign.notarized_source, stderr: '' };
      };
      const deps = { policy, run, vault: vault.run, trusted: vault.trusted, fetchFeed: get,
        upload: async (u: { file: string; object: string }) => { uploaded.push(u.object); objects.set(u.object, readFileSync(u.file)); } };
      const logs = join(root, 'logs'); mkdirSync(logs);
      const cut = join(root, 'cut.sha'); writeFileSync(cut, commit); writeFileSync(join(logs, 'verify.rc'), '0');
      const receipt = join(logs, context.nodeId + '.receipt.json');
      await runDailyDesktop([context.nodeId!, version, root, cut], receipt, {
        build: async () => build as never, sign: async () => { throw Error('unexpected signing'); }, feed: async () => { throw Error('unexpected Windows feed'); },
      }, (ctx, built) => publishMacFeed(ctx, built, deps));
      assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).macFeedVerified, true);
      assert.equal(uploaded.at(-1), policy.feed_prefix + 'pointer.json');
      assert(objects.has(policy.feed_prefix + 'stable/mac-arm64/latest-mac.yml'));
      assert(commands.some(c => c.startsWith('codesign --verify')) && commands.some(c => c.startsWith('xcrun stapler validate')) && commands.some(c => c.startsWith('spctl -a')));
      let selected = '', checks = 0;
      const updater = Object.assign(new EventEmitter(), { autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false,
        setFeedURL(o: { url: string }) { selected = o.url; }, async checkForUpdates() { checks++; assert.equal((await get(selected + policy.mac.manifest)).status, 200); },
      }) as unknown as AutoUpdaterLike;
      const handle = startDesktopAutoUpdater({ platform: 'darwin', currentVersion: '0.4.22', isPackaged: true,
        updater, feedFetch: get, feedKeys: vault.trusted, userDataDir: root, log() {}, warn() {} });
      try { assert(await handle.checkNow()); assert.equal(checks, 1); assert.equal(selected, new URL('stable/mac-arm64/', policy.public_feed_base).href); }
      finally { handle.stop(); }
      assert((await checkReleaseFeed(version, policy, get, vault.trusted)).ok);
      const pointer = JSON.parse(objects.get(policy.feed_prefix + 'pointer.json')!.toString());
      const { darwin } = pointer.channels.stable;
      delete pointer.channels.stable.darwin; putPointer(pointer);
      // Only the missing side is red, by name and with its own resume command. The published side passes its own check.
      const red = async (platform: string) => {
        const error: unknown = await checkReleaseFeed(version, policy, get, vault.trusted).catch(e => e);
        assert.equal((error as Error).message,
          `Feed check RED: missing ${platform} ${version} · resume: eln release graph run ${version} --resume ${policy.resume_steps[platform]}`);
        await assert.rejects(checkPlatformFeed(platform, version, policy, get, vault.trusted), new RegExp(`missing ${platform}`));
      };
      await red('darwin');
      assert((await checkPlatformFeed('win32', version, policy, get, vault.trusted)).ok);
      const { win32, ...others } = pointer.channels.stable;
      putPointer({ ...pointer, channels: { ...pointer.channels, stable: { ...others, darwin } } });
      await red('win32');
      assert((await checkPlatformFeed('darwin', version, policy, get, vault.trusted)).ok);
      putPointer({ ...pointer, channels: { ...pointer.channels, stable: { ...others, win32 } } });
      const count = uploaded.length;
      await assert.rejects(publishMacFeed(context, build, { ...deps, run: (cmd, args, ...rest) => cmd === 'codesign'
        ? { status: 1, stdout: '', stderr: '' } : run(cmd, args, ...rest) }), /verification failed/);
      assert.equal(uploaded.length, count);
      writeFileSync(join(assetsDir, zip), 'tampered ZIP');
      await assert.rejects(publishMacFeed(context, build, deps), /differs from build receipt/);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
