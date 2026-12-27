import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse } from 'yaml';
import { Command } from 'commander';
import { registerReleaseGraphCommands } from '../../../cli/release-graph-cli.js';
import { createRun, desktopReleaseWarning, lintDesktopSteps, loadRun, readLedger, resumeFrom, saveRun, stepsFor, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { renderSecretEnvExports } from '../../../nexus/config/secrets/env-import.js';
import { runDailyDesktop, runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { decodePowerShellCommand, runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { fixtureVerifier } from '../../../../scripts/release-loop/desktop-win-feed-key.fixture.js';
import { fakeScp } from '../../../../scripts/release-loop/desktop-win-sign-scp.fixture.js';
import { runWindowsFeedNode } from '../../../../scripts/release-loop/desktop-win-feed-stage.js';
import { loadFeedPolicy, runDesktopFeedGraphNode } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { checkPlatformFeed } from '../../../../scripts/release-loop/release-feed-check.js';
import { finishNode, type CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import { fakeMacSigning } from './mac-sign-fake.js';
import type { SimWorldScenario } from '../types.js';

// The chain comes from the policy (graphs/policies/release-desktop-steps.yaml) — no node id literal in the scene (PLUGIN-ONLY-RATCHET).
const chain = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/release-desktop-steps.yaml'), 'utf8')) as { steps_before: Array<{ id: string }> }).steps_before.map(s => s.id); // the version below keeps the order of its cut
const [, SIGN, , PUBLISH] = chain as [string, string, string, string];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-QUICK-PROFILE-DESKTOP-WIN-SIGN',
  title: 'Daily release visits the Windows signing rail and publishes the verified feed',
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
    const now = new Date('2026-12-17T00:00:00Z');
    const clock = { rehearsalAt: '2026-12-16T00:00Z', cutAt: '2026-12-16T12:00Z', publishAt: now.toISOString() };
    const planOptions = { railHqHost: null, pregateHosts: [], instanceRoot: root };
    const state = createRun(root, { version, quick: true, clock, prepDir: prepared }, now, planOptions);
    const steps = stepsFor(state, planOptions);
    for (const id of chain) {
      assert.throws(() => lintDesktopSteps(steps.filter(s => s.id !== id)), /requires quick/);
      assert.throws(() => lintDesktopSteps(steps.map(s => s.id === id ? { ...s, needs: [] } : s)), /requires quick/);
      assert.throws(() => lintDesktopSteps(steps.map(s => s.id === id ? { ...s, hard: false } : s)), /requires quick/);
    }
    ctx.recorder.step('quick-bypass-refused');
    // Resume at the actual desktop tail. No public release, OS signing service or cloud is contacted.
    for (const [id, step] of Object.entries(state.steps)) if (!chain.includes(id)) step.status = 'done';
    saveRun(root, state);
    const mac = fakeMacSigning(policy.mac_sign);
    const name = `Elanous-${version}-windows-x64-setup.exe`;
    const bytes = 'fixture signed installer';
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const publisher = 'Scene Publisher';
    const env = { ...Object.fromEntries(win.secret_names.map(key => [key, 'scene-' + key])),
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: publisher, [policy.feed_signing_kid_env]: 'scene',
      [policy.feed_signing_key_env]: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    // Synthetic vault behind `eln secret desktop-update-key`: the stage signs through it and never reads the private key.
    const feedPrivate = createPrivateKey(env[policy.feed_signing_key_env]);
    const feedSpki = createPublicKey(feedPrivate).export({ type: 'spki', format: 'der' });
    const feedKid = createHash('sha256').update(feedSpki).digest('hex');
    const trustedKeys = [{ kid: feedKid, spki: feedSpki.toString('base64') }];
    const run: WinSignCommandRunner = (program, args, _cwd, _timeout, input) => {
      if (program === 'eln' && args[1] === 'desktop-update-key') return ok(args.includes('--lookup')
        ? JSON.stringify({ secretId: 'desktop-update-signing-' + feedKid, publicKey: createPublicKey(feedPrivate).export({ type: 'spki', format: 'pem' }), manifest: { kid: feedKid }, verified: true })
        : JSON.stringify({ kid: feedKid, signature: edSign(null, Buffer.from(input!), feedPrivate).toString('base64') }));
      if (program === 'eln') return ok(renderSecretEnvExports(env, args.at(-1)!.split(',')));
      if (program === 'git') writeFileSync(args[args.indexOf('-o') + 1]!, 'archive');
      if (program === 'scp') fakeScp(args.at(-1)!, bytes);
      if (program === 'ssh') {
        const cmd = decodePowerShellCommand(args.at(-1)!);
        if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) return ok(JSON.stringify({ dpapi: true, logonType: 'interactive', next: 'direct' }));
        if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) return ok(JSON.stringify({
          event: 'windows.installer.verified', installer: name, signature: 'valid', timestamped: true, sha256, publisherCn: publisher }));
      }
      return ok();
    };
    const objects = new Map<string, Buffer>();
    const caBundle = join(root, 'fixture.pem');
    writeFileSync(caBundle, 'fixture');
    const verifier = fixtureVerifier(publisher, caBundle, file => file === bytes);
    // The cloud edge only: an in-memory bucket behind a fake `gcloud storage cp` and a CDN that serves it (etag · 304 · generation).
    let generation = 0;
    let rejectWrite = '';
    let rejected = false;
    let lostSignReceipt = true;
    const gcloud: CommandRunner = (program, args) => {
      if (program !== 'gcloud' || args[0] !== 'storage' || args[1] !== 'cp') return { status: 1, stdout: '', stderr: 'scene: only the upload edge is bound' };
      const [file, destination] = args.slice(-2) as [string, string];
      assert.ok(destination.startsWith(feed.bucket + '/'));
      if (rejectWrite && destination.endsWith('/' + rejectWrite)) {
        rejected = true;
        return { status: 1, stdout: '', stderr: 'Injected storage write failure' };
      }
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
    const publishGraph = (policyFor: typeof feed, check: NonNullable<Parameters<typeof runDesktopFeedGraphNode>[0]>['verifier'] = verifier) => ({
      root: join(root, 'feed-graph'),
      runBash: async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
        assert.match(body, /\/scripts\/release-loop\/desktop-feed-publish\.ts"$/, 'only the feed graph\'s own recipe runs');
        const graph = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string; outputs: Record<string, { choice?: unknown }> };
        feedNodes.push({ node: graph.nodeId, route: graph.outputs.route?.choice });
        let stdout = '';
        const exitCode = await runDesktopFeedGraphNode({ env: opts.env, fetchFeed: cdn, run: gcloud, runSecret: run, verifier: check, feedPolicy: () => policyFor,
          finish: (node, v, result) => { stdout = JSON.stringify(result); return finishNode(node, v, result); } });
        return { stdout, stderr: '', exitCode };
      },
    });
    const deps: NonNullable<Parameters<typeof runDailyDesktop>[2]> = {
      build: context => runDesktopBuild(context, (program, args, cwd) => {
        const handled = mac.handle(program, args);
        if (handled) return handled;
        if (program === 'git' && args[0] === 'clone') mkdirSync(args.at(-1)!);
        if (args.includes('dist:mac')) {
          const dir = join(cwd!, policy.builder_output);
          mkdirSync(dir, { recursive: true });
          mac.makeApp(dir);
          for (const ext of ['dmg', 'zip', 'zip.blockmap']) writeFileSync(join(dir, 'fixture.' + ext), ext);
        }
        if (args.includes('dist:win')) writeFileSync(join(cwd!, policy.builder_output, name), 'unsigned');
        return ok();
      }, { runInput: mac.runInput }),
      sign: context => runDesktopWinSign(context, { run, facts: {
        hosts: [{ host: 'scene-' + ctx.seed, roles: [], tags: [win.host_role], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'sim' } as never],
        source: 'sim-world', loadedAt: now.toISOString(),
      } as unknown as import('../../../kit/resource-facts/types.js').ResourceFacts }),
      // The REAL feed node for both stage and publish (runWindowsFeedNode) → the REAL publish graph (route included).
      feed: (context, options) => runWindowsFeedNode(context, { ...options, run, trustedKeys, fetchFeed: cdn, verifier, publishGraphDeps: publishGraph(feed) }),
      checkWindowsFeed: v => checkPlatformFeed('win32', v, feed, cdn, trustedKeys),
    };
    // The fake builder's ZIP is text, so the Mac feed is a receipt here. GOAL-MAC-UPDATE-FEED-PUBLISH-PROOF runs the real one.
    const macFeed: NonNullable<Parameters<typeof runDailyDesktop>[3]> = async (_context, build) =>
      ({ outcome: 'ok', version: build.version, commit: build.commit, macFeedVerified: true });
    const jobs: Array<() => Promise<void>> = [];
    const executor: ExecDeps = {
      now: () => now, stateRoot: root, mode: () => 'live', planOptions, probes: {} as ExecDeps['probes'],
      detect: async () => null, alive: () => false, post: () => 'scene',
      start(step, cmd, _log, rc) {
        assert.ok(cmd.includes('--daily') && cmd.includes(step.id) && cmd.includes(cut));
        jobs.push(async () => {
          const logs = dirname(rc);
          if (step.id === chain[0]) writeFileSync(join(logs, 'verify.rc'), '0');
          const args = [step.id, version, prepared, cut];
          const receipt = join(logs, step.id + '.receipt.json');
          if (step.id === SIGN && lostSignReceipt) {
            await assert.rejects(runDailyDesktop(args, receipt, { ...deps, sign: context =>
              runDesktopWinSign(context, { run: () => ({ ...ok(), status: 1 }), facts: { hosts: [] } as never }) }), /win-sign-lease-/);
            // A broken wrapper reports zero despite the missing signature receipt.
            writeFileSync(rc, '0');
            return;
          }
          if (step.id === PUBLISH && rejectWrite) {
            const code = await runDailyDesktopCli(args, receipt, { ...deps, logError: () => {} });
            assert.equal(code, 1);
            writeFileSync(rc, String(code));
            return;
          }
          if (step.id === PUBLISH) {
            // (a) no standing approval → the real publish node uploads nothing and comes back partial with a warning
            const beforeGrantCheck = generation;
            const noGrant = { ...feed, standing_approvals: [] };
            const side = logs + '-no-grant';
            cpSync(logs, side, { recursive: true });
            const sideReceipt = join(side, step.id + '.receipt.json');
            let blocked: Record<string, unknown> = {};
            await assert.rejects(runDailyDesktop(args, sideReceipt, { ...deps, feed: (context, options) => runWindowsFeedNode(context, {
              ...options, run, trustedKeys, verifier, fetchFeed: cdn, publishGraphDeps: publishGraph(noGrant),
              finish: (node, v, value) => { blocked = value; return options!.finish!(node, v, value); } }) }), /Incomplete desktop visit/);
            assert.equal(generation, beforeGrantCheck, 'no feed write without the standing approval');
            // Without the grant the real plan node fails («No Windows signing grant») and the graph's own route refuses → autopsy →
            // failed. The upload node never ran.
            assert.deepEqual(feedNodes, [{ node: 'plan', route: undefined }, { node: 'autopsy', route: 'refuse' }], JSON.stringify(feedNodes));
            assert.equal(blocked.feedStatus, 'failed');
            feedNodes.length = 0;
            assert.equal(blocked.warning, true);
            assert.match(String(blocked.summary), /pending approval|failure/);
            assert.equal(existsSync(sideReceipt), false, 'a blocked publish leaves no receipt');
            // UNSIGNED-WINDOWS-NEVER-OUT: every receipt says «signed», and the file itself does not. The upload step asks the file, writes nothing and fails.
            await assert.rejects(runDailyDesktop(args, sideReceipt, { ...deps, feed: (context, options) => runWindowsFeedNode(context, {
              ...options, run, trustedKeys, verifier, fetchFeed: cdn, publishGraphDeps: publishGraph(feed, { ...verifier, run: () => ({ ...ok('No signature found'), status: 1 }) }) }) }), /Incomplete desktop visit/);
            assert.equal(generation, beforeGrantCheck, 'nothing of an unsigned installer is public');
            assert.deepEqual(feedNodes.map(n => n.node), ['plan', 'upload', 'autopsy'], JSON.stringify(feedNodes));
            feedNodes.length = 0;
          }
          await runDailyDesktop(args, receipt, deps, macFeed);
          writeFileSync(rc, '0');
        });
        return process.pid;
      },
    };
    const reportFirstLine = async () => {
      const program = new Command();
      registerReleaseGraphCommands(program.command('release'), { stateRoot: root });
      const lines: string[] = [];
      const original = console.log;
      try {
        console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
        await program.parseAsync(['release', 'graph', 'status', version], { from: 'user' });
      } finally { console.log = original; }
      return (lines.join('\n').split('\n')[0] ?? '');
    };
    const retryAfterFailure = async (id: string) => {
      await tickRelease(version, executor);
      const failed = loadRun(root, version)!;
      assert.equal(failed.hardStop, null, 'a Windows failure never stops the release');
      assert.equal(failed.done, id !== SIGN, 'an invalid success receipt keeps the run open');
      assert.ok(desktopReleaseWarning(failed)?.includes(id));
      if (id === SIGN) {
        const first = await reportFirstLine();
        const expected = '⚠ Windows signature unconfirmed; installer not published';
        assert.equal(first.split(' · ')[0], expected,
          `C1 expected the first report line to start with ${JSON.stringify(expected)}; observed ${JSON.stringify(first)}`);
        assert.match(first, /Windows signature unconfirmed; installer not published/,
          `C1 expected the first line to name unsigned Windows and non-publication; observed ${JSON.stringify(first)}`);
      }
      const rows = readLedger(root, version).filter(row => row.step === id);
      assert.equal(rows.filter(row => row.kind === 'step-done').length, 0);
      assert.ok(!rows.some(row => row.feedStatus === 'done'));
      assert.ok(rows.some(row => row.kind === 'step-failed'));
      assert.ok(rows.some(row => row.kind === 'windows-held'), 'missing Windows hold for ' + id);
      resumeFrom(root, version, id, 'scene', now, planOptions);
      await tickRelease(version, executor);
      assert.equal(jobs.length, 1);
    };
    for (const id of chain) {
      await tickRelease(version, executor);
      assert.equal(jobs.length, 1);
      if (id === SIGN) {
        await jobs.shift()!();
        await retryAfterFailure(id);
        lostSignReceipt = false;
      }
      if (id === PUBLISH) {
        for (rejectWrite of [name, feed.windows_manifest]) {
          rejected = false;
          await jobs.shift()!();
          assert.ok(rejected, 'expected a write to ' + rejectWrite);
          assert.ok(!objects.has(feed.feed_prefix + feed.windows_stable_path + feed.windows_manifest));
          await retryAfterFailure(id);
          feedNodes.length = 0;
        }
        rejectWrite = '';
      }
      await jobs.shift()!();
    }
    await tickRelease(version, executor);
    const rows = readLedger(root, version).filter(row => row.kind === 'step-done');
    assert.deepEqual(rows.map(row => row.step), chain);
    const sign = rows.find(row => row.step === SIGN)!;
    assert.equal(sign.signature, 'valid');
    assert.equal(basename(String(sign.assetsDir)), win.signed_assets_dir);
    assert.equal(readFileSync(join(String(sign.assetsDir), name), 'utf8'), bytes);
    // Both installers of this version are on the disk. The unsigned one has another name and ending, and only the signed bytes went out.
    const kept = (readdirSync(prepared, { recursive: true }) as string[]).filter(file => file.includes('.exe')).map(file => [basename(file), readFileSync(join(prepared, file), 'utf8')]);
    assert.ok(kept.some(([file, body]) => file === name + '.unsigned' && body === 'unsigned'), JSON.stringify(kept));
    assert.ok(kept.every(([file, body]) => (body === 'unsigned') === file!.endsWith('.unsigned')), JSON.stringify(kept));
    const out = [...objects].filter(([object]) => object.includes('.exe'));
    assert.ok(out.length === 2 && out.every(([object, body]) => object.endsWith('/' + name) && body.toString() === bytes), JSON.stringify(out.map(([object]) => object)));
    // (b) the graph's route chose publish (standing approval) and only then did its upload and CDN verify nodes run.
    assert.deepEqual(feedNodes, [{ node: 'plan', route: undefined }, { node: 'upload', route: 'publish' }, { node: 'verify-cdn', route: 'publish' }], JSON.stringify(feedNodes));
    const latest = parse(objects.get(feed.feed_prefix + feed.windows_stable_path + feed.windows_manifest)!.toString());
    assert.equal(latest.version, version);
    assert.equal(latest.path, name);
    // (b) the published latest.yml names the SIGNED installer the signing rail left in assetsDir — hash of that file, not of a constant
    assert.equal(latest.sha512, createHash('sha512').update(readFileSync(join(String(sign.assetsDir), name))).digest('base64'));
    assert.equal(desktopReleaseWarning(loadRun(root, version)!), undefined);
    const first = await reportFirstLine();
    const expectedGoodFirstLine = `release graph ${version} · quick · quick-surgery · run by hand · finished`;
    assert.equal(first, expectedGoodFirstLine,
      `E1 expected the successful first report line to carry no warning (${JSON.stringify(expectedGoodFirstLine)}); observed ${JSON.stringify(first)}`);
    assert.doesNotMatch(first, /⚠|warning/i, `E1 expected no warning on the first report line after a good signature; observed ${JSON.stringify(first)}`);
    assert.ok(!JSON.stringify(rows).includes('PRIVATE KEY'));
    ctx.recorder.event('release.windows-feed', { version, visits: chain, synthetic: true, sha256 });
    return { ok: true };
  },
}];
