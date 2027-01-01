import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { runDesktopBuild, desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDesktopAssetsUpload } from '../../../../scripts/release-loop/desktop-assets-upload-node.js';
import { runDesktopFeedRelease } from '../../../../scripts/release-loop/desktop-feed-release-node.js';
import { loadFeedPolicy } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { readGraphContext, type CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';
import { fakeMacSigning } from '../release/mac-sign-fake.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

const id = 'RELEASE-DESKTOP-ASSETS-IN-GRAPH';

const existingScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Release graph publishes desktop installers and advances the signed dev pointer',
  async run(ctx) {
    try {
      const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as {
        graph_id: string;
        edges: Array<{ from: string; map?: Record<string, string> }>;
      };
      const next = (node: string, outcome: string) => graph.edges.find(edge => edge.from === node)?.map?.[outcome];
      assert.equal(next('verify', 'ok'), 'desktop-build', 'verified release must enter the desktop build');
      assert.equal(next('verify', 'fail'), 'traffic-failed-restore');
      const policy = desktopReleasePolicy();
      const feed = loadFeedPolicy();
      const version = `0.4.${12 + ctx.seed}`;
      const commit = 'a'.repeat(40);
      const prepared = join(ctx.universeRoot, 'prepared');
      const distDir = join(prepared, policy.cli_dir);
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(distDir, policy.cli_package), 'candidate CLI');
      const tag = `v${version}`;
      writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({
        version, tag, sourceCommit: commit, distDir, publicRepo: 'example/elanous',
      }));
      const input = { version, previousVersion: '0.4.11' };
      const outputs: Record<string, Record<string, unknown>> = {
        'cut-branch': { commit },
        prepare: { outcome: 'ok', out: prepared, commit },
        verify: { outcome: 'ok' },
      };
      const contextPath = join(ctx.universeRoot, 'release-context.json');
      const context = (nodeId: string) => {
        writeFileSync(contextPath, JSON.stringify({ graphId: graph.graph_id, nodeId, input, outputs }));
        return readGraphContext({ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath, ELANOUS_CONFIG_DIR: ctx.universeRoot });
      };
      const assets: Array<{ name: string; digest: string; state: string }> = [];
      const objects = new Map<string, Buffer>();
      const pointerObject = feed.feed_prefix + 'pointer.json';
      objects.set(pointerObject, Buffer.from(JSON.stringify({
        v: 1, channels: { dev: { version: '0.0.0-test' }, stable: { version: '0.4.11' } },
        published_at: '2026-12-06T00:00:00Z',
      })));
      const writes: string[] = [];
      const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
      const built: string[] = [];
      let smoked = 0;
      // MAC-SIGN-NOTARIZE-DESKTOP — the Mac build is Developer ID signed and notarized (synthetic signing seam)
      const macSigning = fakeMacSigning(policy.mac_sign);
      const run: CommandRunner = (program, args, cwd) => {
        const signed = macSigning.handle(program, args);
        if (signed) return signed;
        // DESKTOP-MAIN-BOOT-NODE-SAFE — the boot smoke runs on the built main bundle after both dist builds, before staging
        if (program === 'bun' && args[0] === 'scripts/boot-smoke.ts') {
          assert.deepEqual(args, ['scripts/boot-smoke.ts', 'dist/main.js']);
          assert.deepEqual([...built].sort(), ['mac', 'win'], 'boot smoke runs after both dist builds');
          smoked++;
          return ok('[boot-smoke] ok');
        }
        if (program === 'git') {
          if (args[0] === 'clone') mkdirSync(args.at(-1)!);
          else if (args[0] === 'ls-tree') return ok('100644 blob 0\tpackage.json');
          else assert.deepEqual(args, ['checkout', '--detach', commit]);
          return ok();
        }
        if (program === 'env') {
          assert.ok(args.includes(policy.feed_signing_key_env));
          if (args.includes('install')) {
            assert.ok(args.includes('--os=*') && args.includes('--cpu=*'), 'install both host and Windows native dependencies');
            return ok();
          }
          assert.ok(args.includes('--publish') && args.includes('never'));
          assert.ok(args.includes('CSC_IDENTITY_AUTO_DISCOVERY=false'));
          built.push(args.includes('dist:mac') ? 'mac' : 'win');
          const dir = join(cwd!, policy.builder_output);
          mkdirSync(dir, { recursive: true });
          if (args.includes('dist:mac')) macSigning.makeApp(dir);
          for (const ext of args.includes('dist:mac') ? ['dmg', 'zip', 'zip.blockmap'] : ['exe']) {
            writeFileSync(join(dir, `Elanous-${version}.${ext}`), `fixture ${ctx.seed} ${ext}`);
          }
          return ok();
        }
        if (program === 'gh' && args[0] === 'api') return ok(JSON.stringify({ draft: false, assets }));
        if (program === 'gh' && args[0] === 'release' && args[1] === 'upload') {
          assert.equal(args[2], tag);
          for (const file of args.slice(3, -2)) {
            const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
            assets.push({ name: basename(file), digest: `sha256:${digest}`, state: 'uploaded' });
          }
          return ok();
        }
        if (program === 'gcloud' && args[1] === 'cp') {
          const object = args.at(-1)!.slice(feed.bucket.length + 1);
          if (object === pointerObject) assert.ok(args.includes('--if-generation-match=42'));
          // Windows signing was partial here: the unsigned installer must never reach the public release.
          assert.ok(!assets.some(asset => asset.name.endsWith('.exe')));
          assert.ok(assets.some(asset => asset.name.endsWith('.dmg')));
          objects.set(object, readFileSync(args.at(-2)!));
          writes.push(object);
          return ok();
        }
        throw new Error(`Unexpected synthetic command ${program} ${args.join(' ')}`);
      };
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const feedDeps = {
        env: { NODE_ENV: 'test' as const, [policy.feed_signing_key_env]: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          [policy.feed_signing_kid_env]: 'scene-key' },
        run,
        fetchFeed: (async (url: URL, init?: RequestInit) => {
          const object = objects.get(feed.feed_prefix + url.href.slice(feed.public_feed_base.length));
          if (!object) return new Response(null, { status: 404 });
          if (new Headers(init?.headers).get('if-none-match') === '"scene"') return new Response(null, { status: 304 });
          return new Response(new Uint8Array(object), { headers: { etag: '"scene"', 'x-goog-generation': '42' } });
        }) as typeof fetch,
      };

      outputs.verify = { outcome: 'fail' };
      await assert.rejects(runDesktopBuild(context('desktop-build'), () => assert.fail('failed verify reached build command')), /verified release-loop/);
      outputs.verify = { outcome: 'ok' };
      // a main bundle that throws while loading stops the release before any installer is staged
      const refused = (program: string, args: string[], cwd?: string) => program === 'bun' && args[0] === 'scripts/boot-smoke.ts'
        ? { status: 1, stdout: '', stderr: '[boot-smoke] FAIL · node · ERR_INVALID_ARG_TYPE' } : run(program, args, cwd);
      await assert.rejects(runDesktopBuild(context('desktop-build'), refused, { runInput: macSigning.runInput }), /bun exited 1: \[boot-smoke\] FAIL/);
      built.length = 0;
      const handlers = {
        'desktop-build': () => runDesktopBuild(context('desktop-build'), run, { runInput: macSigning.runInput }),
        'desktop-assets-upload': () => runDesktopAssetsUpload(context('desktop-assets-upload'), run),
        'desktop-feed-release': () => runDesktopFeedRelease(context('desktop-feed-release'), feedDeps),
      };
      let node = next('verify', 'ok');
      assert.equal(node, 'desktop-build');
      ctx.recorder.step('desktop-build');
      outputs['desktop-build'] = await handlers['desktop-build']();
      // Windows signs the verified cut even when the Mac build or notarization failed (#48996).
      assert.equal(next('desktop-build', 'error'), 'desktop-win-sign');
      node = next('desktop-build', String(outputs['desktop-build'].outcome));
      assert.equal(node, 'desktop-win-sign');
      assert.equal(next('desktop-win-sign', 'ok'), 'desktop-win-feed-stage');
      assert.equal(next('desktop-win-feed-stage', 'ok'), 'desktop-feed-publish');
      assert.equal(next('desktop-win-feed-stage', 'partial'), 'approve-win-signed-upload');
      assert.equal(next('desktop-win-feed-stage', 'fail'), 'approve-win-signed-upload');
      assert.equal(next('desktop-feed-publish', 'ok'), 'approve-win-signed-upload');
      assert.equal(next('approve-win-signed-upload', 'ok'), 'desktop-assets-upload');
      outputs['desktop-win-sign'] = { outcome: 'partial', fallbackReason: 'signature unavailable' };
      node = next('desktop-win-sign', 'partial');
      for (const expected of ['desktop-assets-upload', 'desktop-feed-release'] as const) {
        assert.equal(node, expected);
        ctx.recorder.step(expected);
        outputs[expected] = await handlers[expected]();
        node = next(expected, String(outputs[expected].outcome));
        assert.equal(next(expected, 'error'), 'traffic-failed-restore');
      }
      assert.equal(node, 'release-outside-update-check');
      node = next(node, 'ok');
      assert.equal(node, 'traffic-verify-complete');
      assert.equal(smoked, 1, 'the boot smoke ran on the staged build');
      // The installer notice belongs to the Windows installer, so a Windows skip leaves it out too.
      assert.ok(!assets.some(asset => asset.name === policy.notice_file));
      assert.equal(writes.at(-1), pointerObject);
      const pointer = JSON.parse(objects.get(pointerObject)!.toString());
      assert.deepEqual(pointer.channels, { dev: { version }, stable: { version: '0.4.11' } });
      const canonical = JSON.stringify({
        channels: pointer.channels, kid: pointer.kid, published_at: pointer.published_at, v: pointer.v,
      });
      assert.ok(verify(null, Buffer.from(canonical), publicKey, Buffer.from(pointer.signature, 'base64')));
      await assert.rejects(runDesktopFeedRelease(context('desktop-feed-release'), { ...feedDeps, env: { NODE_ENV: 'test' } }), /signing credentials/);
      assert.equal(writes.filter(object => object === pointerObject).length, 1);
      ctx.recorder.event('desktop.release', { tag, assets: assets.map(asset => asset.name), writes });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];

// The public boundary is synthetic; the graph, receipts and release entry points are shipped code.
export const partialDesktopScene: SimWorldScenario = {
  id: 'RELEASE-LOOP-GOES-ON-WITHOUT-ONE-DESKTOP',
  title: 'A skipped desktop keeps the release moving without weakening public verification',
  async run(ctx) {
    try {
      const { outsideUpdateForGraph } = await import('../../../../scripts/release-loop/release-outside-update-check-node.js');
      const { runDesktopWinVerdict } = await import('../../../../scripts/release-loop/desktop-win-sign-node.js');
      const { canonicalJson } = await import('../../../../apps/desktop/src/doctor-remedy.js');
      const { sign } = await import('node:crypto');
      const { stringify } = await import('yaml');
      const { fixtureVerifier } = await import('../../../../scripts/release-loop/desktop-win-feed-key.fixture.js');
      const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as { graph_id: string; edges: Array<{ from: string; map: Record<string, string> }> };
      const next = (node: string, outcome: string) => graph.edges.find(e => e.from === node)?.map[outcome];
      const version = '0.4.29', old = '0.4.28', commit = 'a'.repeat(40);
      const root = ctx.universeRoot;
      const policy = loadFeedPolicy();
      const base = policy.public_feed_base;
      const pair = generateKeyPairSync('ed25519');
      const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
      const kid = createHash('sha256').update(spki).digest('hex');
      const artifact = Buffer.from('signed fixture installer');
      const hash = (algorithm: string, bytes: Buffer, encoding: 'hex' | 'base64') => createHash(algorithm).update(bytes).digest(encoding);
      const name = `Elanous-${old}-windows-x64-setup.exe`;
      const sha512 = hash('sha512', artifact, 'base64');
      const mkPointer = (win: string, sha256 = hash('sha256', artifact, 'hex')) => {
        const unsigned = { v: 1, kid, published_at: '2026-12-25T09:00:00.000Z', channels: { stable: { version: old, win32: {
          version: win, app: 'elanous', publisherName: 'Fixture Publisher', signature: 'valid', timestamped: true,
          sha256, url: new URL(policy.windows_stable_path + name, base).href,
        } } } };
        return JSON.stringify({ ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), pair.privateKey).toString('base64') });
      };
      const cliRoot = join(root, 'cli-archive'); mkdirSync(join(cliRoot, 'package'), { recursive: true });
      writeFileSync(join(cliRoot, 'package', 'package.json'), JSON.stringify({ version }));
      const cliTar = join(root, 'elanous.tgz');
      assert.equal(spawnSync('tar', ['-czf', cliTar, '-C', cliRoot, 'package/package.json']).status, 0);
      const objects = new Map<string, string | Buffer>([
        ['pointer.json', mkPointer(old)],
        [policy.windows_stable_path + policy.windows_manifest, stringify({ version: old, path: name, sha512, files: [{ url: name, sha512, size: artifact.length }] })],
        [policy.windows_stable_path + name, artifact],
        [`${policy.releases_prefix}${version}/elanous.tgz`, readFileSync(cliTar)],
      ]);
      const fetchFeed = (async (url: URL) => { const object = objects.get(url.href.slice(base.length)); return object === undefined ? new Response(null, { status: 404 }) : new Response(typeof object === 'string' ? object : new Uint8Array(object)); }) as typeof fetch;
      const ca = join(root, 'ca.pem'); writeFileSync(ca, 'fixture');
      const verifier = fixtureVerifier('Fixture Publisher', ca, bytes => bytes === artifact.toString());
      let bundledCliVersion = old;
      const deps = { policy, fetchFeed, verifier, trustedKeys: [{ kid, spki: spki.toString('base64') }], ledgerRoot: join(root, 'ledger'), now: () => new Date('2026-12-25T09:05:00Z'), readCliVersion: () => bundledCliVersion };
      const prepared = join(root, 'prepared-partial'); mkdirSync(prepared, { recursive: true });
      const outputs: Record<string, Record<string, unknown>> = { prepare: { out: prepared }, 'desktop-win-sign': { outcome: 'partial', fallbackReason: 'signing approval late' }, 'desktop-assets-upload': { signed: false, uploadReason: 'signing approval late' } };
      const nodeContext = (nodeId: string, nodeOutputs = outputs) => ({ graphId: graph.graph_id, runId: 'scene', nodeId, input: { version, previousVersion: old }, outputs: nodeOutputs });
      const context = nodeContext('release-outside-update-check');
      let node: string | undefined = 'verify';
      for (const [from, outcome, to] of [
        ['verify', 'ok', 'desktop-build'], ['desktop-build', 'ok', 'desktop-win-sign'],
        ['desktop-win-sign', 'partial', 'desktop-assets-upload'], ['desktop-assets-upload', 'ok', 'desktop-feed-release'],
        ['desktop-feed-release', 'ok', 'release-outside-update-check'],
      ]) { assert.equal(node, from); node = next(from!, outcome!); assert.equal(node, to); }
      const result = await outsideUpdateForGraph(context, deps);
      assert.equal(result.outcome, 'partial'); assert.match(result.summary, /Windows.*signing approval late/);
      assert.deepEqual(result.checks, { latest: true, artifact: true, sha512: true, signature: true, cliVersion: true });
      node = next(node!, result.outcome);
      for (const to of ['traffic-verify-complete', 'pwa-formal-update', 'vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict']) {
        assert.equal(node, to); ctx.recorder.step(to); if (to !== 'desktop-win-verdict') node = next(to, 'ok');
      }
      const verdict = runDesktopWinVerdict(nodeContext('desktop-win-verdict'));
      assert.match(verdict.summary, /Windows.*signing approval late/); assert.equal(next(node!, verdict.outcome), 'failed');
      bundledCliVersion = '0.4.27';
      assert.equal((await outsideUpdateForGraph(context, deps)).outcome, 'fail', 'old CLI archive must fail even when Windows is skipped');
      bundledCliVersion = old;
      objects.set('pointer.json', mkPointer(version)); assert.equal((await outsideUpdateForGraph(context, deps)).outcome, 'fail');
      objects.set('pointer.json', mkPointer(old));
      objects.set(policy.windows_stable_path + name, Buffer.from('tampered')); assert.equal((await outsideUpdateForGraph(context, deps)).outcome, 'fail');
      objects.set(policy.windows_stable_path + name, artifact);
      assert.equal((await outsideUpdateForGraph(context, { ...deps, verifier: fixtureVerifier('Fixture Publisher', ca, () => false) })).outcome, 'fail');
      await assert.rejects(outsideUpdateForGraph({ ...context, outputs: {} }, deps), /Missing or unreadable/);
      await assert.rejects(outsideUpdateForGraph({ ...context, outputs: { 'desktop-win-sign': { outcome: 'ok' }, 'desktop-win-feed-stage': { outcome: 'ok' }, 'desktop-feed-publish': { outcome: 'partial' } } }, deps), /may have changed/);
      // A separate release run, not the Windows-only resume marker from the first run.
      rmSync(join(prepared, 'desktop-win-pending.json'), { force: true });
      // Failed Mac build: Windows is independently signed, approved and verified at upload.
      const dist = join(prepared, 'dist'); mkdirSync(dist, { recursive: true });
      writeFileSync(join(prepared, 'release.json'), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit, distDir: dist, publicRepo: 'example/elanous' }));
      const signedDir = join(root, 'signed'); mkdirSync(signedDir, { recursive: true });
      const exeName = `Elanous-${version}-windows-x64-setup.exe`;
      writeFileSync(join(signedDir, exeName), artifact);
      const remote: Array<{ name: string; digest: string; state: string }> = [];
      const gh: CommandRunner = (program, args) => {
        assert.equal(program, 'gh');
        if (args[0] === 'api') return { status: 0, stdout: JSON.stringify({ draft: false, assets: remote }), stderr: '' };
        for (const file of args.slice(3, -2)) remote.push({ name: basename(file), digest: `sha256:${hash('sha256', readFileSync(file), 'hex')}`, state: 'uploaded' });
        return { status: 0, stdout: '', stderr: '' };
      };
      const macOutputs: Record<string, Record<string, unknown>> = {
        'cut-branch': { commit }, prepare: { outcome: 'ok', out: prepared, commit }, verify: { outcome: 'ok' },
        'desktop-build': { outcome: 'error', summary: 'Mac notarization failed' },
        'desktop-win-sign': { outcome: 'ok', version, commit, signed: true, signing: 'mac-ad-hoc/windows-signed', assetsDir: signedDir,
          assets: [{ name: exeName, sha256: hash('sha256', artifact, 'hex') }],
          verification: { signature: 'valid', timestamped: true, publisherCn: 'Fixture Publisher', sha256: hash('sha256', artifact, 'hex') } },
        'approve-win-signed-upload': { outcome: 'ok' },
      };
      const upload = await runDesktopAssetsUpload(nodeContext('desktop-assets-upload', macOutputs), gh, verifier);
      assert.equal(upload.signed, true); assert.equal(upload.macSkipped, true); assert.match(upload.summary, /Mac.*notarization failed/);
      assert.deepEqual(remote.map(a => a.name), [exeName]);
      macOutputs['desktop-assets-upload'] = upload;
      const feedRelease = await runDesktopFeedRelease(nodeContext('desktop-feed-release', macOutputs));
      assert.equal(feedRelease.outcome, 'ok');
      assert.equal(next('desktop-build', 'error'), 'desktop-win-sign');
      assert.equal(next('desktop-assets-upload', upload.outcome), 'desktop-feed-release');
      assert.equal(next('desktop-feed-release', feedRelease.outcome), 'release-outside-update-check');
      assert.equal(next('desktop-win-verdict', 'ok'), 'done');
      // Published Windows has no special exemption for a wrong version, digest or signature.
      const publishedOutputs = { 'desktop-win-sign': { outcome: 'ok' }, 'desktop-win-feed-stage': { outcome: 'ok' }, 'desktop-feed-publish': { outcome: 'ok' }, 'approve-win-signed-upload': { outcome: 'ok' } };
      assert.equal((await outsideUpdateForGraph({ ...context, outputs: publishedOutputs }, deps)).outcome, 'fail');
      objects.set('pointer.json', mkPointer(version));
      objects.set(policy.windows_stable_path + policy.windows_manifest, stringify({ version, path: name, sha512, files: [{ url: name, sha512, size: artifact.length }] }));
      // Stable channel must also say the new version for a published Windows release.
      const signedPointer = JSON.parse(mkPointer(version));
      signedPointer.channels.stable.version = version;
      delete signedPointer.signature;
      signedPointer.signature = sign(null, Buffer.from(canonicalJson(signedPointer)), pair.privateKey).toString('base64');
      objects.set('pointer.json', JSON.stringify(signedPointer));
      bundledCliVersion = version;
      assert.equal((await outsideUpdateForGraph({ ...context, outputs: publishedOutputs }, deps)).outcome, 'ok');
      objects.set(policy.windows_stable_path + name, Buffer.from('bad'));
      assert.equal((await outsideUpdateForGraph({ ...context, outputs: publishedOutputs }, deps)).outcome, 'fail');
      objects.set(policy.windows_stable_path + name, artifact);
      assert.equal((await outsideUpdateForGraph({ ...context, outputs: publishedOutputs }, { ...deps, verifier: fixtureVerifier('Fixture Publisher', ca, () => false) })).outcome, 'fail');
      ctx.recorder.event('release.partial', { checks: result.checks, summary: result.summary, verdict: verdict.summary });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [...existingScenarios, partialDesktopScene];
