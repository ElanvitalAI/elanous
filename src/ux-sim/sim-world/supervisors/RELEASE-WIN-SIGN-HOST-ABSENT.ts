import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { renderSecretEnvExports } from '../../../nexus/config/secrets/env-import.js';
import { runDailyDesktop } from '../../../../scripts/release-loop/desktop-daily.js';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { decodePowerShellCommand, runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { fakeScp } from '../../../../scripts/release-loop/desktop-win-sign-scp.fixture.js';
import { runWindowsFeedNode } from '../../../../scripts/release-loop/desktop-win-feed-stage.js';
import { loadFeedPolicy, runDesktopFeedGraphNode } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { checkPlatformFeed } from '../../../../scripts/release-loop/release-feed-check.js';
import { finishNode, type CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

import { leasePolicy } from '../../../../scripts/release-loop/desktop-sign-lease.js';
import { fixtureFeedKey } from '../../../../scripts/release-loop/desktop-win-feed-key.fixture.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-WIN-SIGN-HOST-ABSENT',
  title: 'Lease a disposable signer without a Mac receipt and publish stable win32',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = desktopReleasePolicy(), win = windowsSignPolicy(), feed = loadFeedPolicy();
    const version = feed.windows_first_stable;
    const commit = createHash('sha1').update(version).digest('hex');
    const prepared = join(root, 'prepared'); const distDir = join(prepared, policy.cli_dir);
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, policy.cli_package), 'candidate');
    writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({ version, tag: 'v' + version,
      sourceCommit: commit, distDir, publicRepo: 'fixture/release' }));
    const cut = join(root, 'cut.sha');
    writeFileSync(cut, commit);
    const steps = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/release-desktop-steps.yaml'), 'utf8')).steps;
    const [mac, sign, stage, publish] = steps.map((step: { id: string }) => step.id);
    const graph = readGraphFile(join(import.meta.dir, '../../../../graphs/release/release-loop.yaml'));
    const edge = (id: string) => graph.edges.find((e: { from: string }) => e.from === id)?.map;
    assert.equal(edge('verify')?.ok, mac, `expected verify.ok to reach ${mac}; observed ${edge('verify')?.ok}`);
    assert.equal(edge(mac)?.ok, sign, `expected ${mac}.ok to reach ${sign}; observed ${edge(mac)?.ok}`);
    assert.equal(edge(mac).error, sign);
    assert.equal(edge(sign).ok, stage);
    assert.equal(edge(stage).ok, publish);
    writeFileSync(join(root, 'verify.rc'), '0');
    writeFileSync(join(root, mac + '.rc'), '1');
    const row = { id: 'V123', provider: leasePolicy.provider, os: leasePolicy.os, reason: sign, state: 'active',
      resources: { vm: 'scene', ip: '192.0.2.1', nsg: 'fixture' }, adminUser: 'scene', adminSources: ['192.0.2.2/32'],
      subscription: 'scene', resourceGroup: 'group' };
    let ready = false;
    let stops = 0, builds = 0, secrets = 0;
    const vault = fixtureFeedKey();
    const trustedKeys = vault.trusted;
    const name = leasePolicy.installer.replace('{version}', version);
    const bytes = 'fixture signed installer';
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const publisher = 'Scene Publisher';
    const env = { ...Object.fromEntries(win.secret_names.map(key => [key, 'scene-' + key])),
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: publisher };
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    const run: WinSignCommandRunner = (program, args, cwd, timeout, input) => {
      if (program === 'eln' && args[1] === 'desktop-update-key') return vault.run(program, args, cwd, timeout, input);
      if (program === 'eln' && args[1] === 'lease') {
        if (args[2] === 'request') {
          assert.ok(args.includes('--no-apply'));
          return ok(JSON.stringify({ ok: true, lease: row }));
        }
        if (args[2] === 'list' && args.includes('--all')) return ok(JSON.stringify({ vms: [{ ...row, state: 'stopped' }] }));
        if (args[2] === 'list') return ok(JSON.stringify({ vms: [{ ...row, id: 'V999' }, row] }));
        if (args[2] === 'stop') { assert.equal(args[3], row.id); stops++; }
        return ok();
      }
      if (program === 'ssh-keygen') writeFileSync(args.at(-1)! + '.pub', 'ssh-ed25519 ZmFrZQ==');
      if (program === 'az' && args.includes('run-command')) return ok(ready ? 'SIGN_READY ssh-ed25519 ZmFrZQ==' : 'failed');
      if (program === 'ssh' || program === 'scp') assert.ok(args.includes('StrictHostKeyChecking=yes'));
      if (program === 'eln') secrets++;
      if (program === 'eln') return ok(renderSecretEnvExports(env, args.at(-1)!.split(',')));
      if (program === 'git') writeFileSync(args[args.indexOf('-o') + 1]!, 'archive');
      if (program === 'scp') fakeScp(args.at(-1)!, bytes);
      if (program === 'ssh' && args.includes('-EncodedCommand')) {
        const cmd = decodePowerShellCommand(args.at(-1)!);
        if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) return ok(JSON.stringify({ dpapi: false, next: 'logon-child' }));
        if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
          assert.ok(cmd.includes('-DisposableHost') && input);
          builds++;
          return ok(JSON.stringify({
          event: 'windows.installer.verified', installer: name, signature: 'valid', timestamped: true, sha256, publisherCn: publisher }));
        }
      }
      return ok();
    };
    const objects = new Map<string, Buffer>();
    const caBundle = join(root, 'fixture.pem');
    writeFileSync(caBundle, 'fixture');
    const verifier = { platform: 'darwin' as const, caBundle, run: () => ok(`Signature Index: 0
Signer's certificate:
    Signer #0:
    Subject: CN=${publisher}
Timestamp Server Signature verification: ok
Signature verification: ok
Number of verified signatures: 1
Succeeded`) };
    // The cloud edge only: an in-memory bucket behind a fake `gcloud storage cp` and a CDN that serves it (etag · 304 · generation).
    let generation = 0;
    const gcloud: CommandRunner = (program, args) => {
      if (program !== 'gcloud' || args[0] !== 'storage' || args[1] !== 'cp') return { status: 1, stdout: '', stderr: 'scene: only the upload edge is bound' };
      const [file, destination] = args.slice(-2) as [string, string];
      assert.ok(destination.startsWith(feed.bucket + '/'));
      objects.set(destination.slice(feed.bucket.length + 1), readFileSync(file));
      generation += 1;
      return ok();
    };
    const cdn = async (target: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(target instanceof Request ? target.url : target);
      const base = new URL(feed.public_feed_base).href;
      assert.ok(url.href.startsWith(base), 'the CDN read stays on the feed base');
      const body = objects.get(feed.feed_prefix + decodeURIComponent(url.href.slice(base.length)));
      if (!body) return new Response(null, { status: 404 });
      const etag = '"' + createHash('md5').update(body).digest('hex') + '"';
      if (new Headers(init?.headers).get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(Uint8Array.from(body), { status: 200, headers: { etag, 'x-goog-generation': String(generation) } });
    };
    // The REAL child publish graph (graphs/release/desktop-feed-publish.yaml via runGraph): its declared route decision picks
    // publish · approval · refuse. Its cmd nodes run the real node function (runDesktopFeedGraphNode) in-process through the
    // graph's runBash port; the scene binds only the cloud edge above and the secret store (`run`). No other command is accepted.
    const feedNodes: Array<{ node: string; route?: unknown }> = [];
    const publishGraph = (policyFor: typeof feed) => ({
      root: join(root, 'feed-graph'),
      runBash: async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
        assert.match(body, /\/scripts\/release-loop\/desktop-feed-publish\.ts"$/, 'only the feed graph\'s own recipe runs');
        const graph = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string; outputs: Record<string, { choice?: unknown }> };
        feedNodes.push({ node: graph.nodeId, route: graph.outputs.route?.choice });
        let stdout = '';
        const exitCode = await runDesktopFeedGraphNode({ env: opts.env, fetchFeed: cdn, run: gcloud, runSecret: run, verifier, feedPolicy: () => policyFor,
          finish: (node, v, result) => { stdout = JSON.stringify(result); return finishNode(node, v, result); } });
        return { stdout, stderr: '', exitCode };
      },
    });
    const deps: NonNullable<Parameters<typeof runDailyDesktop>[2]> = {
      build: runDesktopBuild,
      sign: context => runDesktopWinSign(context, { run, facts: { hosts: [] } as never }),
      feed: (context, options) => runWindowsFeedNode(context, { ...options, run, trustedKeys, fetchFeed: cdn, verifier, publishGraphDeps: publishGraph(feed) }),
      // The Mac build failed (rc 1 above) and the feed has no darwin row. The Windows publish still ends as a normal publish.
      checkWindowsFeed: v => checkPlatformFeed('win32', v, feed, cdn, trustedKeys),
    };
    const visit = (id: string) => runDailyDesktop([id, version, prepared, cut], join(root, id + '.receipt.json'), deps);
    await assert.rejects(visit(sign), /lease-setup-failed/);
    assert.equal(stops, 1);
    assert.equal(secrets, 0);
    assert.equal(objects.size, 0);
    ready = true;
    for (const id of [sign, stage, publish]) {
      await visit(id);
      writeFileSync(join(root, id + '.rc'), '0');
    }
    assert.equal(builds, 1);
    assert.equal(stops, 2);
    const pointer = JSON.parse(objects.get(feed.feed_prefix + 'pointer.json')!.toString());
    assert.equal(pointer.channels.stable.win32.version, version);
    assert.equal(pointer.channels.stable.win32.sha256, sha256);
    assert.equal(pointer.channels.stable.darwin, undefined);
    assert.equal(feedNodes.at(-1)?.node, 'verify-cdn');
    ctx.recorder.event('release.windows-lease', { version, stops, builds });
    return { ok: true };
  },
}];
