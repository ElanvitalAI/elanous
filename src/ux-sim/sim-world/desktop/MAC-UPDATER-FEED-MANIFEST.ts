import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { DESKTOP_GITHUB_FEED, startDesktopAutoUpdater, type AutoUpdaterLike } from '../../../../apps/desktop/src/auto-update.js';
import { checkForMacDesktopUpdate } from '../../../../apps/desktop/src/mac-runtime.js';
import { runDesktopAssetsUpload } from '../../../../scripts/release-loop/desktop-assets-upload-node.js';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { loadFeedPolicy } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { stageSyntheticMacUpdate } from '../../../../scripts/release-loop/desktop-mac-update.fixture.js';
import type { CommandRunner, GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const manifest = 'latest-mac.yml';
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function check(platform: 'darwin' | 'win32', currentVersion: string, remote: Map<string, Buffer>) {
  let feed: Parameters<NonNullable<AutoUpdaterLike['setFeedURL']>>[0] | undefined;
  const offers: string[] = [];
  const events = new EventEmitter();
  const updater: AutoUpdaterLike = Object.assign(events, {
    autoDownload: true, autoInstallOnAppQuit: false, allowPrerelease: true,
    setFeedURL(options: typeof feed) { feed = options; },
    async checkForUpdates() {
      if (platform === 'win32') {
        const policy = loadFeedPolicy();
        assert.deepEqual(feed, { provider: 'generic', url: policy.public_feed_base + policy.windows_stable_path });
        return;
      }
      assert.equal(feed?.provider, 'github');
      assert.equal(feed.releaseType, 'release');
      assert.equal(updater.allowPrerelease, false);
      const repo = feed.owner + '/' + feed.repo;
      const result = await checkForMacDesktopUpdate({
        platform, currentVersion, env: {},
        fetchImpl: async url => {
          const path = new URL(url).pathname;
          assert.equal(path, `/${repo}/releases/latest/download/${manifest}`);
          const bytes = remote.get(basename(path));
          return bytes ? new Response(bytes.toString()) : new Response(null, { status: 404 });
        },
      });
      assert.equal(result.state, 'update-available');
      const archive = remote.get(result.artifactPath);
      assert.ok(archive && remote.has(result.artifactPath + '.blockmap'));
      assert.equal(result.sha512, createHash('sha512').update(archive).digest('base64'));
      events.emit('update-available', { version: result.latestVersion });
    },
  });
  const handle = startDesktopAutoUpdater({
    platform, currentVersion, isPackaged: true, env: {}, updater, automatic: false,
    notice: async version => { offers.push(version); return 'later'; },
  });
  try {
    assert.ok(await handle.checkNow(), `${platform} feed check failed`);
    assert.ok(handle.getCheckStatus()?.ok);
    return offers;
  } finally { handle.stop(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAC-UPDATER-FEED-MANIFEST',
  title: 'An installed Mac app discovers the next stable release from verified GitHub assets',
  async run(ctx) {
    try {
      const version = `1.0.${ctx.seed + 1}`;
      const previousVersion = `1.0.${ctx.seed}`;
      const policy = desktopReleasePolicy();
      const out = join(ctx.universeRoot, 'prepared');
      const assetsDir = join(out, policy.assets_dir);
      mkdirSync(assetsDir, { recursive: true });
      const commit = 'a'.repeat(40);
      const publicRepo = `${DESKTOP_GITHUB_FEED.owner}/${DESKTOP_GITHUB_FEED.repo}`;
      writeFileSync(join(out, policy.release_manifest), JSON.stringify({
        version, tag: 'v' + version, sourceCommit: commit, publicRepo, distDir: join(out, policy.cli_dir),
      }));
      const exe = `installer-${version}.exe`;
      const names = [`installer-${version}.dmg`, exe, policy.notice_file];
      const assets = names.map(name => {
        const bytes = Buffer.from('fixture ' + name);
        writeFileSync(join(assetsDir, name), bytes);
        return { name, sha256: digest(bytes) };
      });
      const macUpdate = await stageSyntheticMacUpdate(out, assetsDir, version);
      const graph = parse(readFileSync(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url), 'utf8'));
      const approval = graph.edges.find((edge: { from: string }) => edge.from === 'approve-win-signed-upload');
      const context: GraphContext = {
        graphId: graph.graph_id, nodeId: approval.map.ok, input: { version, previousVersion },
        outputs: {
          'cut-branch': { commit }, prepare: { out, commit }, verify: { outcome: 'ok' },
          'desktop-build': { outcome: 'ok', commit, version, assetsDir, assets, macUpdate },
        },
      };
      const remote = new Map<string, Buffer>();
      const gh: CommandRunner = (program, args) => {
        assert.equal(program, 'gh');
        if (args[0] === 'api') {
          assert.equal(args[1], `repos/${publicRepo}/releases/tags/v${version}`);
          return { status: 0, stderr: '', stdout: JSON.stringify({ draft: false,
            assets: [...remote].map(([name, bytes]) => ({ name, state: 'uploaded', digest: 'sha256:' + digest(bytes) })),
          }) };
        }
        assert.deepEqual(args.slice(0, 3), ['release', 'upload', 'v' + version]);
        assert.deepEqual(args.slice(-2), ['--repo', publicRepo]);
        const files = args.slice(3, -2);
        if (files.some(file => basename(file) === manifest))
          assert.ok(remote.has(macUpdate.zip) && remote.has(macUpdate.zip + '.blockmap'));
        for (const file of files) remote.set(basename(file), readFileSync(file));
        return { status: 0, stderr: '', stdout: '' };
      };
      const path = join(assetsDir, manifest);
      const original = readFileSync(path, 'utf8');
      const info = parse(original);
      writeFileSync(join(assetsDir, policy.feed_manifest), original);
      unlinkSync(path);
      await assert.rejects(runDesktopAssetsUpload(context, gh), /latest-mac\.yml/);
      for (const change of [{ version: version + '-dev.1' }, { sha512: 'A'.repeat(88) },
        { files: [{ ...info.files[0], sha512: 'B'.repeat(88) }] }]) {
        writeFileSync(path, stringify({ ...info, ...change }));
        await assert.rejects(runDesktopAssetsUpload(context, gh), /do not match/);
      }
      assert.equal(remote.size, 0);
      ctx.recorder.event('desktop.rejected', { missing: true, dev: true, corruptHashes: 2 });
      writeFileSync(path, original);
      await runDesktopAssetsUpload(context, gh);
      const offers = await check('darwin', previousVersion, remote);
      assert.deepEqual([...remote.keys()].sort(), [...names, macUpdate.zip, macUpdate.zip + '.blockmap', manifest].sort());
      assert.deepEqual(remote.get(exe), readFileSync(join(assetsDir, exe)));
      assert.deepEqual(offers, [version]);
      await check('win32', previousVersion, remote);
      ctx.recorder.event('desktop.update', { previousVersion, offers, files: [...remote.keys()] });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), String(error)); }
  },
}];
