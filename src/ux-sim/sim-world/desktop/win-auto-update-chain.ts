import { parse } from 'yaml';
import nativePolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import assert from 'node:assert/strict';
import { loadGraphPluginFromDir } from '../../../graph-runner/graph-manifest-loader.js';
import { executeDecisionNodeStep } from '../../../graph-runner/decision-node.js';
import type { SimWorldScenario } from '../types.js';

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { FirstRunSetup, firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import { createNativeHost, createWindowsFallbackHost, nativeFallbackPolicy, nativePaths, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';
import { bundledCli } from '../../../../apps/desktop/src/first-run-host.js';
import { cliReleasePolicy } from '../../../../apps/desktop/src/first-run-cli-release.js';
import { dirname, join } from 'node:path';
import { DESKTOP_AUTO_UPDATE_INTERVAL_MS, startDesktopAutoUpdater, type AutoUpdateTimer } from '../../../../apps/desktop/src/auto-update.js';
import { loadFeedPolicy, runDesktopFeedGraphNode, type PublishPlan } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { parseVerifiedEvidence } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { stageWindowsFeed, runWindowsFeedNode, type WinReceipt } from '../../../../scripts/release-loop/desktop-win-feed-stage.js';
import { fixtureFeedKey } from '../../../../scripts/release-loop/desktop-win-feed-key.fixture.js';
import type { WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { windowsUpdateRow } from '../../../cli/doctor-onboarding.js';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { renderSecretEnvExports } from '../../../nexus/config/secrets/env-import.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { readInstallRecord } from '../../../cli/self-update.js';

const publisher = 'Fixture Publisher';
const policy = loadFeedPolicy();
const graphs = loadGraphPluginFromDir(join(import.meta.dir, '../../../../graphs/release')).graphs;
const graph = graphs['desktop-feed-publish']!;
const release = graphs['release-loop']!;

const fixtureVerifier = { platform: 'darwin' as const, run: (_command: string, args: readonly string[]) => {
  const bundle = args[args.indexOf('-CAfile') + 1];
  assert(bundle && args.includes('-CAfile') && args.includes('-TSA-CAfile'));
  assert.equal(args[args.indexOf('-TSA-CAfile') + 1], bundle);
  assert(readFileSync(bundle, 'utf8').trimEnd().endsWith(policy.windows_authenticode.trust_bundle.root_pem.trimEnd()));
  return { status: 0, stderr: '', stdout: `Signature Index: 0  (Primary Signature)
Signer's certificate:
    ------------------
    Signer #0:
    Subject: CN=Fixture Publisher,O=Fixture
Timestamp Server Signature verification: ok
Signature verification: ok
Number of verified signatures: 1
Succeeded` };
} };
const repo = join(import.meta.dir, '../../../..');
const cliPolicy = cliReleasePolicy();
export function childEnv(root: string): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test', HOME: root, PATH: process.env.PATH, TMPDIR: root, ELANOUS_STATE_DIR: root,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    ...(process.platform === 'win32' ? {
      SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
      USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TEMP: root, TMP: root,
    } : {}),
  };
}

function packageRelease(root: string, version: string) {
  const cwd = mkdtempSync(join(root, 'package-'));
  writeFileSync(join(cwd, 'package.json'), '{"name":"elanous"}');
  for (const path of ['bin/elanous.mjs', 'src/version/build-stamp.ts', 'src/version/code-revision.ts']) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    const source = readFileSync(join(repo, path), 'utf8');
    // Keep bootstrap from attempting prerequisite repairs on the simulator host.
    writeFileSync(join(cwd, path), path.endsWith('.mjs')
      ? source.replace('#!/usr/bin/env bun', "#!/usr/bin/env bun\nif (process.argv[2] === 'bootstrap') process.exit(0);") : source);
  }
  const tarball = join(root, version + '.tgz');
  for (const args of [['version', version, '--no-git-tag-version'], ['pack', '--ignore-scripts', '--filename', tarball]]) {
    const result = spawnSync(process.execPath, ['pm', ...args], { cwd, encoding: 'utf8', env: childEnv(cwd) });
    assert.equal(result.status, 0, result.stderr);
  }
  return readFileSync(tarball);
}

async function installer(root: string, version: string, product = 'Elanous'): Promise<WinReceipt> {
  const name = `${product}-${version}-windows-x64-setup.exe`;
  const bundle: Record<string, string | Buffer> = { 'app/package.json': JSON.stringify({ version, product }) };
  if (product === 'Elanous') {
    const tarball = packageRelease(root, version);
    const base = cliPolicy.bundledDir + '/';
    bundle[base + cliPolicy.packageName] = tarball;
    bundle[base + cliPolicy.installerName] = readFileSync(join(repo, 'scripts/install.sh'));
    bundle[base + 'install.ps1'] = readFileSync(join(repo, 'scripts/install.ps1'));
    bundle[base + cliPolicy.checksumsName] = createHash('sha256').update(tarball).digest('hex') + '  ' + cliPolicy.packageName + '\n';
  }
  const bytes = Buffer.from(await new Bun.Archive(bundle).bytes());
  writeFileSync(join(root, name), bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const verified = parseVerifiedEvidence(JSON.stringify({ event: 'windows.installer.verified', installer: name,
    signature: 'valid', timestamped: true, sha256, publisherCn: publisher }), publisher);
  assert.equal(verified?.evidence.publisherCn, 'Fixture Publisher');
  return { outcome: 'ok', verdict: 'pass', version, assetsDir: root, signed: true, commit: 'fixture',
    assets: [{ name, sha256 }], verification: verified.evidence };
}

type Options = Parameters<typeof startDesktopAutoUpdater>[0];
type Entry = (host: ReturnType<typeof createWindowsFallbackHost>, resources: string, options: Options) =>
  Promise<ReturnType<typeof startDesktopAutoUpdater>>;

export async function chain(root: string, A = '0.4.17', B = '0.4.18', entry?: Entry) {
  const caBundle = join(root, 'fixture-ca.pem');
  writeFileSync(caBundle, 'fixture CA');
  const verifier = { ...fixtureVerifier, caBundle };
  const context = join(root, 'graph.json');
  // The pointer key lives behind `eln secret desktop-update-key` (fixture vault): the stage signs through it, never a PEM.
  const feedKey = fixtureFeedKey();
  const env = { ELANOUS_WINDOWS_SIGNING_PUBLISHER: publisher, ELANOUS_DESKTOP_FEED_SIGNING_KID: feedKey.kid,
    ELANOUS_DESKTOP_FEED_SIGNING_KEY: feedKey.publicPem };
  const runSecret: WinSignCommandRunner = (command, args, cwd, timeout, input) => {
    assert.equal(command, 'eln');
    if (args[1] === 'desktop-update-key') return feedKey.run(command, args, cwd, timeout, input);
    if (args[0] === 'decisions') return { status: 0, stdout: '{"id":"fixture"}', stderr: '' };
    assert.deepEqual(args.slice(0, 3), ['secret', 'env', '--names']);
    const names = args[3]!.split(',');
    assert.ok(names.every(name => name in env));
    return { status: 0, stdout: renderSecretEnvExports(env, names), stderr: '' };
  };
  const objects = new Map<string, Buffer>();
  const outputs: Record<string, Record<string, unknown>> = {};
  // Keep the staging node's sibling directories inside this scene's disposable root.
  const assets = mkdtempSync(join(root, 'assets-'));
  const previous = await installer(assets, A);
  const aDir = stageWindowsFeed(previous, policy, 'elanous', env, feedKey.signer, undefined, undefined, verifier);
  const live: PublishPlan['pointer'] = JSON.parse(readFileSync(join(aDir, 'pointer.json'), 'utf8'));
  const commit = 'a'.repeat(40);
  const receipt = { ...await installer(assets, B), commit };
  if (entry) {
    const staged = stageWindowsFeed(receipt, policy, 'elanous', env, feedKey.signer, live, undefined, verifier);
    for (const file of [policy.windows_manifest, receipt.assets[0]!.name]) {
      objects.set(policy.feed_prefix + policy.windows_stable_path + file, readFileSync(join(staged, policy.windows_stable_path, file)));
    }
    return { atelier: undefined, ...await launch(root, A, B, objects, aDir, previous, entry) };
  }
  const atelier = { ...await installer(assets, B, 'Atelier'), commit };
  const releasePolicy = desktopReleasePolicy();
  writeFileSync(join(root, releasePolicy.release_manifest), JSON.stringify({ version: B, tag: 'v' + B, sourceCommit: commit,
    publicRepo: 'fixture/release', distDir: join(root, releasePolicy.cli_dir) }));
  Object.assign(live.channels.stable!, { darwin: { url: 'mac-A' }, linux: { version: '0.4.16' } });
  const atelierLive = structuredClone(live);
  atelierLive.channels.stable!.win32!.app = 'atelier';
  const atelierBase = new URL('atelier/', policy.public_feed_base).href;
  async function stage(run: typeof runSecret, app?: 'elanous' | 'atelier', shared = true) {
    const stageNode = release.template.nodes.find(n => n.recipe === 'cmd:desktop-win-feed-stage')!;
    await runWindowsFeedNode({ graphId: release.template.graphId, nodeId: stageNode.nodeId,
      input: { version: B, previousVersion: A, app }, outputs: { verify: { outcome: 'ok' }, prepare: { out: root, commit },
        'version-release': { commit }, 'desktop-win-sign': app === 'atelier' && shared ? atelier : receipt } }, {
      run, trustedKeys: feedKey.trusted, verifier, fetchFeed: async url => {
        const product = url.href === atelierBase + 'pointer.json' ? 'atelier' : 'elanous';
        if (app) assert.equal(product, app);
        assert.equal(url.href, (product === 'atelier' ? atelierBase : policy.public_feed_base) + 'pointer.json');
        return Response.json(product === 'atelier' ? atelierLive : live, { headers: { 'x-goog-generation': '1' } });
      },
      finish(_, __, result) { outputs.stage = result; return 0; },
    });
    return outputs.stage!;
  }
  const missingCalls: string[][] = [];
  const failed = await stage((command, args, cwd, timeout, input) => {
    assert.equal(command, 'eln');
    missingCalls.push(args);
    if (args[1] === 'desktop-update-key') return feedKey.run(command, args, cwd, timeout, input);
    if (args[0] === 'secret') {
      assert.deepEqual(args.slice(0, 3), ['secret', 'env', '--names']);
      return { status: 1, stdout: '', stderr: 'missing fixture key' };
    }
    assert.equal(args[0], 'decisions');
    assert.equal(args[args.indexOf('--once-ref') + 1], `windows-feed:elanous:${commit}`);
    return { status: 0, stdout: '{"id":"fixture"}', stderr: '' };
  }, 'elanous');
  assert.equal(failed.outcome, 'partial');
  assert.equal(failed.warning, true);
  assert.equal(missingCalls.filter(args => args[0] === 'secret' && args[1] === 'env').length, 1);
  assert.equal(missingCalls.filter(args => args[0] === 'decisions').length, 1);
  assert.deepEqual(failed.refused, ['elanous']);
  assert.deepEqual(failed.decisions, [{ app: 'elanous', action: 'reverify', raised: true }]);
  const atelierStage = await stage(runSecret, 'atelier');
  assert.equal(atelierStage.outcome, 'ok', String(atelierStage.summary));
  const atelierDir = join(root, 'release-atelier');
  mkdirSync(atelierDir);
  const atelierName = `Atelier-${B}-windows-x64-setup.exe`;
  const atelierBytes = readFileSync(join(assets, atelierName));
  writeFileSync(join(atelierDir, atelierName), atelierBytes);
  const event = { event: 'windows.installer.verified', installer: atelierName, version: B, commit, ...atelier.verification };
  const eventFile = join(atelierDir, 'windows.installer.verified.json');
  writeFileSync(eventFile, JSON.stringify({ ...event, sha256: '0'.repeat(64) }));
  assert.equal((await stage(runSecret, 'atelier', false)).outcome, 'partial');
  const partial = await stage(runSecret);
  assert.deepEqual(partial.refused, ['atelier']);
  assert.equal(partial.app, 'elanous');
  writeFileSync(eventFile, JSON.stringify(event));
  const fromEvent = await stage(runSecret, 'atelier', false);
  assert.equal(fromEvent.outcome, 'ok');
  const batch = await stage(runSecret);
  assert.deepEqual((batch.feeds as { app: string }[]).map(feed => feed.app), ['elanous', 'atelier']);
  const staged = await stage(runSecret, 'elanous');
  assert.equal(staged.outcome, 'ok', String(staged.summary));
  const stagedDir = String(staged.stagedDir);
  const stable = JSON.parse(readFileSync(join(stagedDir, 'pointer.json'), 'utf8')).channels.stable;
  assert.equal(stable.version, A);
  assert.equal(stable.darwin.version, A);
  assert.equal(stable.linux.version, '0.4.16');
  assert.equal(stable.win32.version, B);
  const file = join(assets, receipt.assets[0]!.name);
  const signed = readFileSync(file);
  writeFileSync(file, 'tampered');
  assert.throws(() => stageWindowsFeed(receipt, policy, 'elanous', env, feedKey.signer, live), /SHA-256 mismatch/);
  writeFileSync(file, signed);
  async function visit(nodeId: string, dir = stagedDir, app: 'elanous' | 'atelier' = 'elanous') {
    writeFileSync(context, JSON.stringify({ graphId: graph.template.graphId, nodeId, input: { stagedDir: dir, app }, outputs }));
    return runDesktopFeedGraphNode({ env: { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: context }, runSecret,
      fetchFeed: async (url, init) => {
        const path = url.href.slice(policy.public_feed_base.length);
        if (new Headers(init?.headers).has('if-none-match')) return new Response(null, { status: 304 });
        const bytes = objects.get(policy.feed_prefix + path);
        if (!bytes && !['pointer.json', 'atelier/pointer.json'].includes(path)) return new Response(null, { status: 404 });
        return new Response(bytes ? new Uint8Array(bytes) : JSON.stringify(path.startsWith('atelier/') ? atelierLive : live), { headers: { etag: 'fixture', 'x-goog-generation': '1' } });
      },
      run(command, args) {
        assert.equal(command, 'gcloud');
        objects.set(args.at(-1)!.slice(policy.bucket.length + 1), readFileSync(args.at(-2)!));
        return { status: 0, stdout: '', stderr: '' };
      },
      finish(_, __, result) { outputs[nodeId] = result; return result.outcome === 'ok' ? 0 : 1; },
    });
  }
  for (const bad of [{ signed: false }, { verification: undefined },
    { verification: { ...receipt.verification!, publisherCn: 'Other' } },
    { verification: { ...receipt.verification!, publisherCn: undefined } },
    { verification: { ...receipt.verification!, timestamped: false } }]) {
    assert.throws(() => stageWindowsFeed({ ...receipt, ...bad } as WinReceipt, policy, 'elanous', env, feedKey.signer, live), /Invalid Windows signing/);
  }
  const pointerFile = join(stagedDir, 'pointer.json');
  const original = readFileSync(pointerFile, 'utf8');
  const forged = JSON.parse(original);
  forged.channels.stable.win32.publisherName = 'Other';
  writeFileSync(pointerFile, JSON.stringify(forged));
  assert.equal(await visit('plan'), 1);
  assert.equal(await route(outputs.plan!), 'refuse');
  delete forged.channels.stable.win32;
  writeFileSync(pointerFile, JSON.stringify(forged));
  assert.equal(await visit('plan'), 1);
  assert.equal(await route(outputs.plan!), 'refuse');
  writeFileSync(pointerFile, original);
  live.channels.stable!.win32!.version = '0.4.19';
  assert.equal(await visit('plan'), 0);
  assert.equal(await route(outputs.plan!), 'rollback-approval');
  live.channels.stable!.win32!.version = A;
  // A sibling release landed after signing. The signed pointer would undo its Linux update.
  const linux = live.channels.stable!.linux;
  live.channels.stable!.linux = { version: B };
  assert.equal(await visit('plan'), 0);
  assert.equal(outputs.plan!.standing, false, 'Windows approval cannot overwrite a concurrent Linux release');
  assert.equal(await route(outputs.plan!), 'rollback-approval');
  outputs.route = { choice: 'publish' };
  assert.equal(await visit('upload'), 1);
  assert.equal(outputs.upload!.failureClass, 'approval-required');
  live.channels.stable!.linux = linux;
  assert.equal(await visit('plan', stagedDir, 'atelier'), 1);
  assert.equal(await route(outputs.plan!), 'refuse');
  assert.equal(await visit('plan', String(atelierStage.stagedDir), 'elanous'), 1);
  assert.equal(await route(outputs.plan!), 'refuse');
  assert.equal(objects.size, 0);
  const atelierFeed = String(fromEvent.stagedDir);
  const atelierPointer = join(atelierFeed, 'pointer.json');
  const atelierOriginal = readFileSync(atelierPointer, 'utf8');
  const wrongSigner = JSON.parse(atelierOriginal);
  wrongSigner.channels.stable.win32.publisherName = 'Other';
  writeFileSync(atelierPointer, JSON.stringify(wrongSigner));
  assert.equal(await visit('plan', atelierFeed, 'atelier'), 1);
  assert.equal(await route(outputs.plan!), 'refuse');
  assert.equal(objects.size, 0);
  writeFileSync(atelierPointer, atelierOriginal);
  assert.equal(await visit('plan', atelierFeed, 'atelier'), 0, String(outputs.plan?.summary));
  outputs.route = { choice: await route(outputs.plan!) };
  assert.equal(outputs.route.choice, 'publish');
  assert.equal(await visit('upload', atelierFeed, 'atelier'), 0);
  assert.equal(await visit('verify-cdn', atelierFeed, 'atelier'), 0);
  const atelierPrefix = policy.feed_prefix + 'atelier/';
  const atelierObjects = [...objects].filter(([key]) => key.startsWith(atelierPrefix));
  assert.equal(atelierObjects.length, 3);
  assert.ok([...objects.keys()].every(key => !key.startsWith(policy.feed_prefix) || key.startsWith(atelierPrefix)));
  const atelierStable = JSON.parse(objects.get(atelierPrefix + 'pointer.json')!.toString()).channels.stable;
  assert.equal(atelierStable.win32.app, 'atelier');
  assert.equal(atelierStable.win32.url, atelierBase + 'stable/win-x64/' + atelierName);
  assert.equal(atelierStable.win32.version, B);
  assert.equal(atelierStable.darwin.version, A);
  const yml = parse(objects.get(atelierPrefix + 'stable/win-x64/latest.yml')!.toString());
  assert.equal(yml.publisherName, 'Fixture Publisher');
  assert.deepEqual(yml.files, [{ url: atelierName, size: atelierBytes.length,
    sha512: createHash('sha512').update(atelierBytes).digest('base64') }]);
  assert.equal(await visit('plan'), 0, String(outputs.plan?.summary));
  outputs.route = { choice: await route(outputs.plan!) };
  assert.equal(outputs.route.choice, 'publish');
  assert.equal(await visit('upload'), 0);
  assert.equal(outputs.upload?.approvalId, 'crown-1216-0820-win-signed-feed');
  assert.equal(await visit('verify-cdn'), 0);
  assert.deepEqual([...objects].filter(([key]) => key.startsWith(atelierPrefix)), atelierObjects);
  assert.equal(JSON.parse(objects.get(policy.feed_prefix + 'pointer.json')!.toString()).channels.stable.win32.app, 'elanous');

  assert.ok(release.template.nodes.some(n => n.kind === 'hitl' && n.recipe === 'approval:win-signed-upload'));
  return { atelier: atelierStable.win32.version, ...await launch(root, A, B, objects, aDir, previous) };
}

async function launch(root: string, A: string, B: string, objects: Map<string, Buffer>, aDir: string, previous: WinReceipt, entry?: Entry) {
  let missing = false;
  let broken = false;
  const respond = (path: string) => {
    const bytes = objects.get(policy.feed_prefix + policy.windows_stable_path + path);
    if (missing) return new Response(null, { status: 404 });
    if (broken && path.endsWith('.exe')) return new Response('corrupt');
    return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
  };
  // Both entries consume the staged bytes in memory, including in network-isolated SimKit workers.
  const feed = new URL(policy.windows_stable_path, policy.public_feed_base).href;
  const appVersion = (): string => JSON.parse(readFileSync(join(root, 'resources/app/package.json'), 'utf8')).version;
  const prefix = join(root, nativeFallbackPolicy().installPrefix);
  const cliVersion = () => {
    const result = spawnElanousSync(['--version'], {
      bin: join(prefix, 'current/node_modules/elanous/bin/elanous.mjs'), stateDir: root,
      cwd: root, env: childEnv(root),
    });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout.toString().trim().split(/\s+/)[0];
  };
  // The NSIS boundary only unpacks the downloaded application and its release assets.
  const resources = join(root, 'resources');
  const unpackApp = async (file: string) => {
    mkdirSync(resources, { recursive: true });
    await new Bun.Archive(readFileSync(file)).extract(resources);
  };
  const paths = nativePaths(root, root);
  // Exercise the host installer with the exact tarball selected by the native kit.
  const windows = process.platform === 'win32';
  const install = (source: string) => {
    const script = join(root, windows ? 'install.ps1' : cliPolicy.installerName);
    copyFileSync(join(windows ? join(resources, cliPolicy.bundledDir) : join(repo, 'scripts'), windows ? 'install.ps1' : cliPolicy.installerName), script);
    const command = windows ? nativeFallbackPolicy().installShells.map(name => Bun.which(name)).find(Boolean) : script;
    assert.ok(command, 'Windows installer requires PowerShell');
    const args = windows
      ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
        '-Source', source, '-Prefix', prefix, '-Yes', '-NoModifyPath', '-NoBootstrapBun']
      : ['--source', source, '--prefix', prefix, '--yes', '--no-modify-path', '--no-install-deps', '--no-bootstrap-bun', '--no-setup'];
    const result = spawnSync(command, args, {
      cwd: root, encoding: 'utf8', env: childEnv(root), timeout: nativeFallbackPolicy().installTimeoutMs,
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    for (const dep of ['cli', 'harness', 'instance', 'code-edit', 'git-fs', 'platform']) {
      symlinkSync(join(repo, 'src', dep), join(prefix, 'current/node_modules/elanous/src', dep), 'junction');
    }
    if (!windows) writeFileSync(paths.shim, String.raw`rem elanous-wrapper
"C:\Tools\bun.exe" "%~dp0..\current\node_modules\elanous\bin\elanous.mjs" %*
`);
  };
  let daemonVersion: string | undefined = A;
  // Only the original chain injects a transient lock.
  let locked = !entry;
  const spawnImpl = ((command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), unref() {}, kill() {} });
    queueMicrotask(() => {
      if (args.includes('-File')) {
        const source = args.indexOf('-Source');
        assert.ok(source >= 0 && args[source + 1]);
        // The first PowerShell process hits a file lock. Only setup's automatic retry can install B.
        if (locked) {
          locked = false;
          child.stderr.end('EBUSY');
          child.stdout.end();
          child.emit('close', 1);
          return;
        }
        install(args[source + 1]!);
      } else if (args.includes('stop')) daemonVersion = undefined;
      else if (args.includes('run')) { daemonVersion = cliVersion(); return; }
      else if (args.includes('list')) child.stdout.write('no secrets');
      else assert.fail(command);
      child.stdout.end();
      child.stderr.end();
      child.emit('close', 0);
    });
    return child;
  }) as unknown as Spawn;
  const hostDeps = { policy: firstRunPolicy(), localAppData: root, home: root };
  const native = createNativeHost({ ...hostDeps, spawnImpl, isAlive: () => !!daemonVersion, sleep: async () => {},
    fetchImpl: (async () => Response.json({ ok: true, nexusVersion: daemonVersion, setupMode: false })) as unknown as typeof fetch });
  const host = createWindowsFallbackHost({ native, wsl: createWindowsHost(hostDeps), readCheck: () => null });
  const showSetup = async () => {
    const unexpected = (): never => assert.fail('Unexpected external setup operation');
    const setup = new FirstRunSetup({
      platform: 'win32', uid: 0, policy: hostDeps.policy,
      aiList: true, member: { open: unexpected, readSession: unexpected },
      runCli: (args, opts) => host.runCli(args, opts),
      detect: () => host.detect(), runKit: run => host.runKit(run), health: () => host.health(),
      resolveBin: () => host.resolveBin(), isRegistered: () => true,
      cliRelease: { appVersion: appVersion(), bundled: () => bundledCli(resources, cliPolicy),
        installedVersion: unexpected, savePackage: unexpected },
      httpGet: unexpected, saveInstaller: unexpected, run: unexpected, spawnSignIn: unexpected,
      openInPane: unexpected, readConsent: () => ({ account: 'not-now', keys: 'no', vault: 'local' }),
      writeConsent() {}, sleep: async () => {}, openApp() {},
    });
    try {
      await setup.start();
      assert.ok(setup.snapshot().finished, setup.logText().join('\n'));
    } finally { setup.dispose(); }
  };
  let installation: Promise<void> | undefined;
  let current: string;
  let signer = 'Other';
  let offline = false;
  let tick!: () => void;
  let downloaded = '';
  let attempts = 0;
  const events = new EventEmitter();
  const updater = Object.assign(events, {
    autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: true,
    configOnDisk: { value: Promise.resolve({ publisherName: [publisher], url: feed }) },
    async checkForUpdates() {
      attempts++;
      if (offline) throw new Error('ENOTFOUND');
      assert.equal(this.autoInstallOnAppQuit, false, 'Windows must verify the cached installer before applying it');
      assert.equal(this.autoDownload, true);
      const response = respond(policy.windows_manifest);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const info = parse(await response.text());
      if (info.version === current) return;
      downloaded = join(root, info.path);
      writeFileSync(downloaded, new Uint8Array(await respond(info.path).arrayBuffer()));
      events.emit('update-downloaded', { ...info, downloadedFile: downloaded });
    },
    quitAndInstall(silent: boolean, restart: boolean) {
      assert.ok(silent && restart);
      assert.equal(installation, undefined);
      installation = unpackApp(downloaded);
    },
  });
  let verifiedFile: string | undefined;
  const options = { appId: 'elanous', feed,
    verifySigner: async (file: string) => {
      assert.equal(file, downloaded);
      verifiedFile = file;
      return { valid: true, publisher: signer };
    } };
  let elapsed = 0;
  let installingScreen = false;
  const start = () => {
    const input: Options = {
      showInstalling: async () => { installingScreen = true; },
      ...options, embeddedFeed: options.feed, now: () => new Date(elapsed), platform: 'win32',
      currentVersion: current, isPackaged: true, updater, userDataDir: join(root, 'Elanous'),
      env: { ELANOUS_DESKTOP_NO_UPDATE_CHECK: '0' },
      setIntervalImpl(fn) { tick = fn; return {} as AutoUpdateTimer; }, clearIntervalImpl() {},
    };
    return entry ? entry(host, resources, input) : startDesktopAutoUpdater(input);
  };
  let handle: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await unpackApp(join(aDir, policy.windows_stable_path, previous.assets[0]!.name));
    install(join(resources, cliPolicy.bundledDir, cliPolicy.packageName));
    mkdirSync(paths.stateDir, { recursive: true });
    writeFileSync(native.markerPath, JSON.stringify({ mode: 'native' }));
    mkdirSync(dirname(paths.runtime), { recursive: true });
    writeFileSync(paths.runtime, JSON.stringify({ pid: process.pid, httpPort: nativePolicy.windows.simulation.daemon_port }));
    current = appVersion();
    assert.equal(current, A);
    const installedBefore = readInstallRecord(prefix)?.version;
    assert.equal(installedBefore, A);
    const cliBefore = cliVersion();
    handle = await start();
    assert.equal(cliBefore, A);
    assert.equal(attempts, 1, 'startup must check before any manual request');
    assert.equal(await handle.checkNow(), false);
    assert.match(JSON.stringify(handle.getCheckStatus()), /signature-invalid|wrong-publisher/);
    assert.equal(handle.applyOnRestart(), false);
    signer = publisher;
    broken = true;
    assert.equal(await handle.checkNow(), false);
    assert.match(JSON.stringify(handle.getCheckStatus()), /hash-mismatch/);
    broken = false;
    missing = true;
    assert.equal(await handle.checkNow(), false);
    assert.equal(handle.applyOnRestart(), false);
    assert.equal(cliVersion(), A);
    const deps = { env: { APPDATA: root }, exists: existsSync, run: () => null };
    assert.match(windowsUpdateRow(deps, 'en').value, /failed feed missing → .*retry/);
    missing = false;
    offline = true;
    assert.equal(await handle.checkNow(), false);
    assert.equal(handle.applyOnRestart(), false);
    assert.equal(current, A);
    assert.match(windowsUpdateRow(deps, 'ko').value, /실패 네트워크 → .*재시도/);
    assert.match(windowsUpdateRow(deps, 'en').value, /failed network → .*retry/);
    assert.equal(appVersion(), A);
    assert.equal(cliVersion(), A);
    offline = false;
    verifiedFile = undefined;
    const before = attempts;
    elapsed += DESKTOP_AUTO_UPDATE_INTERVAL_MS;
    tick();
    assert.equal(attempts, before + 1);
    // The important-update signal arrives during the automatic retry. No dialog choice is supplied.
    if (!entry) handle.hint(B, true);
    assert.equal(await handle.checkNow(), true);
    assert.equal(handle.getState()?.pendingVersion, B);
    assert.equal(handle.getState()?.fromVersion, A);
    assert.equal(verifiedFile, downloaded);
    assert.equal(installation, undefined);
    if (entry) {
      assert.equal(handle.applyOnRestart(), true);
    } else {
      assert.equal(handle.getState()?.lastCheck?.reason, 'interval');
      assert.equal(handle.getState()?.critical, true);
      handle.stop();
      updater.removeAllListeners();
      verifiedFile = undefined;
      handle = await start();
      assert.equal(await handle.startup, true);
      assert.ok(installingScreen);
      assert.equal(verifiedFile, downloaded);
    }
    assert.ok(installation);
    await installation;
    handle.stop();
    updater.removeAllListeners();
    current = appVersion();
    handle = await start();
    const applied = handle.getState()?.lastApplied;
    assert.equal(applied?.fromVersion, A);
    assert.equal(applied.toVersion, B);
    if (!entry) {
      assert.equal(cliVersion(), A);
      await host.start(current, showSetup);
    }
    const installedAfter = readInstallRecord(prefix)?.version;
    assert.equal(installedAfter, B);
    const cliAfter = cliVersion();
    assert.equal(cliAfter, B);
    await handle.checkNow();
    return { from: applied.fromVersion, to: applied.toVersion, installedBefore, installedAfter, cliBefore, cliAfter };
  } finally { handle?.stop(); }
}

async function route(plan: Record<string, unknown>) {
  const spec = graph.template.nodes.find(n => n.decision?.choices?.includes('publish'))!.decision!;
  const result = await executeDecisionNodeStep({ spec, graphInput: {}, outputs: { plan }, visits: {} });
  return JSON.parse(result.output).choice;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-AUTO-UPDATE-CHAIN',
  title: 'Windows signed stable update from A to B',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'win-chain-'));
    try {
      const { atelier, ...applied } = await chain(root);
      ctx.recorder.event('win.update.atelier.published', { version: atelier });
      ctx.recorder.event('win.update.applied', applied);
    } finally { rmSync(root, { recursive: true, force: true }); }
    return { ok: true };
  },
}];
