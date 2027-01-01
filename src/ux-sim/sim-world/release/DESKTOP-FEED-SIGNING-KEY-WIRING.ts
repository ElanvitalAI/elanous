import assert from 'node:assert/strict';
import { createHash, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../../../../apps/desktop/src/doctor-remedy.js';
import { fixtureFeedKey } from '../../../../scripts/release-loop/desktop-win-feed-key.fixture.js';
import { readWindowsFeedSecrets, runWindowsFeedNode, type Verifier } from '../../../../scripts/release-loop/desktop-win-feed-stage.js';
import { loadFeedPolicy, planFeedPublish, runDesktopFeedGraphNode } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import type { WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { finishNode, type CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import { loadGraphPluginFromDir } from '../../../graph-runner/graph-manifest-loader.js';
import { TRIAL_NAME, trialCommit } from '../../../kit/customer-name-guard/trial-commit.fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FEED-SIGNING-KEY-WIRING',
  title: 'Only a trusted desktop update key can sign a Windows feed',
  async run(ctx) {
    const release = loadGraphPluginFromDir(join(import.meta.dir, '../../../../graphs/release')).graphs['release-loop']!;
    const stage = release.template.nodes.find(node => node.recipe === 'cmd:desktop-win-feed-stage');
    assert.ok(stage);
    const publishNode = release.template.nodes.find(node => node.recipe === 'cmd:desktop-feed-publish');
    assert.ok(publishNode);
    const version = '0.4.23';
    const trial = trialCommit(join(ctx.universeRoot, 'names')), commit = trial.commit;
    const vault = fixtureFeedKey();
    const publisher = 'Fixture Publisher';
    const name = 'Elanous-0.4.23-windows-x64-setup.exe';
    const sha256 = createHash('sha256').update('installer').digest('hex');

    for (const mode of ['missing', 'matching', 'mismatch'] as const) {
      const out = join(ctx.universeRoot, mode);
      const assetsDir = join(out, 'assets');
      const distDir = join(out, 'dist');
      mkdirSync(assetsDir, { recursive: true });
      mkdirSync(distDir);
      writeFileSync(join(out, 'release.json'), JSON.stringify({ version, tag: 'v0.4.23', sourceCommit: commit, distDir, publicRepo: 'example/elanous' }));
      writeFileSync(join(assetsDir, name), 'installer');
      const caBundle = join(out, 'ca.pem');
      writeFileSync(caBundle, 'fixture CA');
      const calls: string[][] = [];
      const run: WinSignCommandRunner = (command, args, cwd, timeout, input) => {
        calls.push([command, ...args]);
        if (command === 'eln' && args[0] === 'secret' && args[1] === 'desktop-update-key') {
          if (mode === 'missing' || (args.includes('--lookup') && args.includes('--existing') &&
              !args.includes('desktop-update-signing-' + vault.kid))) return { status: 3, stdout: '', stderr: '' };
          return vault.run(command, args, cwd, timeout, input);
        }
        if (args[0] === 'decisions') return { status: 0, stdout: '{"id":"fixture"}', stderr: '' };
        return { status: 0, stdout: "export ELANOUS_WINDOWS_SIGNING_PUBLISHER='Fixture Publisher'\n", stderr: '' };
      };
      // Keep the public key constant so checking SPKI alone cannot pass the mismatched-kid case.
      const trustedKeys = mode === 'mismatch' ? [{ kid: '0'.repeat(64), spki: vault.trusted[0]!.spki }] : vault.trusted;
      // The stage and the publish graph share the authenticode verifier (osslsigncode output fixture).
      const verifier: Verifier = { platform: 'darwin', caBundle, run: () => ({ status: 0, stderr: '', stdout:
        "Signature Index: 0\nSigner's certificate:\n    Signer #0:\n    Subject: CN=Fixture Publisher\n" +
        "Timestamp Server Signature verification: ok\nSignature verification: ok\nNumber of verified signatures: 1\nSucceeded" }) };
      let result: Record<string, unknown> = {};
      const rc = await runWindowsFeedNode({
        graphId: release.template.graphId, nodeId: stage.nodeId, input: { version, previousVersion: '0.4.22', app: 'elanous' },
        outputs: { verify: { outcome: 'ok' }, prepare: { out, commit }, 'version-release': { commit },
          'desktop-win-sign': { outcome: 'ok', verdict: 'pass', signed: true, version, commit, assetsDir, assets: [{ name, sha256 }],
            verification: { signature: 'valid', timestamped: true, publisherCn: publisher, sha256 } } },
      }, {
        run, trustedKeys,
        fetchFeed: async () => new Response('', { status: 404 }),
        verifier,
        finish(node, v, receipt) { result = receipt; return finishNode(node, v, receipt); },
      });
      assert.equal(rc, 0);
      const cards = calls.filter(c => c[1] === 'decisions');
      const lookups = calls.filter(c => c.includes('--lookup'));
      assert.ok(lookups.length > 0);
      for (const c of lookups) {
        assert.deepEqual(c.slice(0, 4), ['eln', 'secret', 'desktop-update-key', '--lookup']);
        if (c.length > 4) assert.deepEqual(c.slice(4), ['--existing', 'desktop-update-signing-' + trustedKeys[0]!.kid]);
      }
      const other = calls.filter(c => !cards.includes(c) && !lookups.includes(c));
      assert.deepEqual(result.deferred, mode === 'missing' ? [{ app: 'elanous', reason: 'feed-key-missing' }] : []);
      if (mode === 'mismatch' && calls.some(c => c.includes('--sign'))) {
        return simWorldFailure('The vault signed a pointer despite a mismatched client kid');
      }
      assert.deepEqual(result.refused, mode === 'mismatch' ? ['elanous'] : []);
      assert.deepEqual(result.decisions, mode === 'missing' ? [{ action: 'issue-key', raised: true }] : []);
      assert.equal(cards.length, mode === 'missing' ? 1 : 0);
      if (mode === 'missing') {
        const card = cards[0]!;
        assert.deepEqual(card.slice(0, 5), ['eln', 'decisions', 'raise', '--title', '서명 키 없음 · 발급 문 = 👑 결정 카드']);
        assert.equal(card[card.indexOf('--once-ref') + 1], 'windows-feed-key-issuance');
        assert.doesNotMatch(JSON.stringify([calls, result]), /credential lookup failed/i);
      }
      if (mode === 'matching') {
        assert.deepEqual(other, [
          ['eln', 'secret', 'env', '--names', 'ELANOUS_WINDOWS_SIGNING_PUBLISHER'],
          ['eln', 'secret', 'desktop-update-key', '--existing', 'desktop-update-signing-' + vault.kid, '--sign'],
        ]);
        assert.equal(result.outcome, 'ok');
        assert.equal(result.verdict, 'pass');
        assert.equal(result.warning, false);
        assert.deepEqual(result.feeds, [{ app: 'elanous', stagedDir: result.stagedDir }]);
        const { signature, ...pointer } = JSON.parse(readFileSync(join(String(result.stagedDir), 'pointer.json'), 'utf8'));
        assert.equal(pointer.kid, vault.kid);
        assert.equal(pointer.channels.stable.win32.version, '0.4.23');
        assert.ok(verify(null, Buffer.from(canonicalJson(pointer)), vault.publicPem, Buffer.from(signature, 'base64')));
        const policy = loadFeedPolicy();
        const credentials = readWindowsFeedSecrets(policy, run, 'elanous', { kid: vault.kid, publicKey: vault.publicPem });
        const plan = planFeedPublish(String(result.stagedDir), policy, undefined, credentials, 'elanous');
        assert.equal(plan.manifests.length, 1);
        assert.equal(plan.manifests[0]?.fullInstaller, true);
        assert.equal(plan.pointer.channels.stable?.win32?.version, '0.4.23');
        assert.equal(plan.approvalId, 'crown-1216-0820-win-signed-feed');
        assert.equal(plan.rollback, false);
        assert.ok(plan.uploads.some(upload => upload.file === join(String(result.stagedDir), 'pointer.json') && upload.object === 'feed/pointer.json'));
        assert.ok(plan.uploads.some(upload => upload.object === 'releases/0.4.23/Elanous-0.4.23-windows-x64-setup.exe'));
        // CORE-FINDINGS-OTHER-7 (0.4.32): the generated artifacts go to the ACTUAL publish verification path. The
        // shipped desktop-feed-publish step runs the real child graph (plan → route → upload → verify-cdn) with only
        // the cloud edge (gcloud · CDN · secret store) bound to memory — the scenario's own verify() and the
        // hand-fed planner above stay as checks; acceptance by the real path is what proves the feed publishable.
        const objects = new Map<string, Buffer>();
        let generation = 0;
        const gcloud: CommandRunner = (program, args) => {
          if (program !== 'gcloud' || args[0] !== 'storage' || args[1] !== 'cp') return { status: 1, stdout: '', stderr: 'scene: only the upload edge is bound' };
          const [file, destination] = args.slice(-2) as [string, string];
          assert.ok(destination.startsWith(policy.bucket + '/'));
          objects.set(destination.slice(policy.bucket.length + 1), readFileSync(file));
          generation += 1;
          return { status: 0, stdout: '', stderr: '' };
        };
        const cdn = async (target: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const url = new URL(target instanceof Request ? target.url : target);
          const base = new URL(policy.public_feed_base).href;
          assert.ok(url.href.startsWith(base), 'the CDN read stays on the feed base');
          const body = objects.get(policy.feed_prefix + decodeURIComponent(url.href.slice(base.length)));
          if (!body) return new Response(null, { status: 404 });
          const etag = '"' + createHash('md5').update(body).digest('hex') + '"';
          if (new Headers(init?.headers).get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { etag } });
          return new Response(Uint8Array.from(body), { status: 200, headers: { etag, 'x-goog-generation': String(generation) } });
        };
        const feedNodes: Array<{ node: string; route?: unknown }> = [];
        let published: Record<string, unknown> = {};
        const publishNow = (attempt: string): Promise<number> => runWindowsFeedNode({
          graphId: release.template.graphId, nodeId: publishNode.nodeId, input: { version, previousVersion: '0.4.22', app: 'elanous' },
          outputs: { verify: { outcome: 'ok' }, prepare: { out, commit }, 'version-release': { commit },
            'desktop-win-sign': { outcome: 'ok', verdict: 'pass', signed: true, version, commit, assetsDir, assets: [{ name, sha256 }],
              verification: { signature: 'valid', timestamped: true, publisherCn: publisher, sha256 } },
            'desktop-win-feed-stage': result },
        }, {
          run, fetchFeed: cdn, verifier,
          publishGraphDeps: {
            root: join(out, attempt),
            runBash: async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
              assert.match(body, /\/scripts\/release-loop\/desktop-feed-publish\.ts"$/, 'only the feed graph\'s own recipe runs');
              const graph = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string; outputs: Record<string, { choice?: unknown }> };
              feedNodes.push({ node: graph.nodeId, route: graph.outputs.route?.choice });
              let stdout = '';
              const exitCode = await runDesktopFeedGraphNode({ env: opts.env, fetchFeed: cdn, run: gcloud, runSecret: run, verifier, feedPolicy: () => policy, from: trial.from,
                finish: (node, v, value) => { stdout = JSON.stringify(value); return finishNode(node, v, value); } });
              return { stdout, stderr: '', exitCode };
            },
          },
          finish(node, v, receipt) { published = receipt; return finishNode(node, v, receipt); },
        });
        // A listed name in a file of the release commit: nothing leaves, the published feed stays as it was.
        trial.list(TRIAL_NAME);
        await publishNow('feed-graph-named');
        assert.deepEqual([published.outcome, published.feedStatus, objects.size, feedNodes.map(n => n.node)], ['partial', 'failed', 0, ['plan', 'upload', 'autopsy']]);
        feedNodes.length = 0;
        trial.list('Acmeco');
        assert.equal(await publishNow('feed-graph'), 0);
        assert.equal(published.feedStatus, 'done');
        assert.deepEqual(feedNodes, [{ node: 'plan', route: undefined }, { node: 'upload', route: 'publish' }, { node: 'verify-cdn', route: 'publish' }]);
        assert.ok(objects.has(policy.feed_prefix + 'pointer.json'));
        ctx.recorder.event('windows-feed.publish-acceptance', { route: 'publish', nodes: feedNodes.map(n => n.node), feedStatus: String(published.feedStatus) });
        writeFileSync(join(String(result.stagedDir), 'pointer.json'), JSON.stringify({ ...pointer, signature: Buffer.alloc(64).toString('base64') }));
        assert.throws(() => planFeedPublish(String(result.stagedDir), policy, undefined, credentials, 'elanous'), /Invalid signed Windows feed evidence/);
      } else {
        assert.deepEqual(other, []);
        assert.equal(result.outcome, 'partial');
        assert.equal(result.warning, true);
        assert.deepEqual(result.feeds, []);
      }
      ctx.recorder.event('windows-feed', { mode, outcome: result.outcome, cards: cards.length, rc });
    }
    return { ok: true };
  },
}];
