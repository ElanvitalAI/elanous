import assert from 'node:assert/strict';
import { createHash, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../../../../apps/desktop/src/doctor-remedy.js';
import { fixtureFeedKey } from '../../../../scripts/release-loop/desktop-win-feed-key.fixture.js';
import { readWindowsFeedSecrets, runWindowsFeedNode } from '../../../../scripts/release-loop/desktop-win-feed-stage.js';
import { loadFeedPolicy, planFeedPublish } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import type { WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import { finishNode } from '../../../../scripts/release-loop/node-verdict.js';
import { loadGraphPluginFromDir } from '../../../graph-runner/graph-manifest-loader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FEED-SIGNING-KEY-WIRING',
  title: 'Only a trusted desktop update key can sign a Windows feed',
  async run(ctx) {
    const release = loadGraphPluginFromDir(join(import.meta.dir, '../../../../graphs/release')).graphs['release-loop']!;
    const stage = release.template.nodes.find(node => node.recipe === 'cmd:desktop-win-feed-stage');
    assert.ok(stage);
    const version = '0.4.23';
    const commit = 'c'.repeat(40);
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
      let result: Record<string, unknown> = {};
      const rc = await runWindowsFeedNode({
        graphId: release.template.graphId, nodeId: stage.nodeId, input: { version, previousVersion: '0.4.22', app: 'elanous' },
        outputs: { verify: { outcome: 'ok' }, prepare: { out, commit }, 'version-release': { commit },
          'desktop-win-sign': { outcome: 'ok', verdict: 'pass', signed: true, version, commit, assetsDir, assets: [{ name, sha256 }],
            verification: { signature: 'valid', timestamped: true, publisherCn: publisher, sha256 } } },
      }, {
        run, trustedKeys,
        fetchFeed: async () => new Response('', { status: 404 }),
        verifier: { platform: 'darwin', caBundle, run: () => ({ status: 0, stderr: '', stdout:
          "Signature Index: 0\nSigner's certificate:\n    Signer #0:\n    Subject: CN=Fixture Publisher\n" +
          "Timestamp Server Signature verification: ok\nSignature verification: ok\nNumber of verified signatures: 1\nSucceeded" }) },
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
