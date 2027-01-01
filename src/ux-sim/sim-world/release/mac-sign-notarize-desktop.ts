// MAC-SIGN-NOTARIZE-DESKTOP — the release desktop build signs, notarizes and staples the Mac app and dmg with the Developer ID
// identity from the build host's eln secret store, proves it (stapler validate · spctl «Notarized Developer ID»), and writes the
// notarized notice line — or fails closed (no ad-hoc release build). Real code: scripts/release-loop/desktop-build-node.ts and
// desktop-mac-sign.ts; fakes: git/bun/electron-builder output, eln secret env, codesign/stapler/spctl (mac-sign-fake.ts).
// C1/U1 signed path · E1 missing configuration · rejected Gatekeeper source · keychain unlock failure · secrets never printed.
// No shadow mode — the shipped build path is the one run.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { readGraphContext, type CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { FAKE_KEYCHAIN_PASSWORD, fakeMacSigning, type FakeMacSigning } from './mac-sign-fake.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAC-SIGN-NOTARIZE-DESKTOP',
    title: 'Release desktop build signs, notarizes and staples the Mac app and dmg with the Developer ID identity from eln secret, or fails closed',
    async run(ctx) {
      const policy = desktopReleasePolicy();
      const version = `0.4.${17 + ctx.seed}`;
      const commit = 'b'.repeat(40);
      const prepared = join(ctx.universeRoot, 'prepared');
      const distDir = join(prepared, policy.cli_dir);
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(distDir, policy.cli_package), 'candidate CLI');
      writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit, distDir, publicRepo: 'example/elanous' }));
      const contextPath = join(ctx.universeRoot, 'release-context.json');
      // the graph and node ids come from the release graph itself (no identity literals)
      const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as {
        graph_id: string; nodes: Array<{ node_id: string; recipe?: string }>;
      };
      const buildNode = graph.nodes.find(node => node.recipe === 'cmd:desktop-build')!.node_id;
      writeFileSync(contextPath, JSON.stringify({ graphId: graph.graph_id, nodeId: buildNode, input: { version, previousVersion: '0.4.16' },
        outputs: { prepare: { outcome: 'ok', out: prepared, commit }, 'version-release': { commit }, verify: { outcome: 'ok' } } }));
      const context = () => readGraphContext({ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath, ELANOUS_CONFIG_DIR: ctx.universeRoot });

      const runner = (fake: FakeMacSigning, builds: string[][]): CommandRunner => (program, args, cwd) => {
        const signed = fake.handle(program, args);
        if (signed) return signed;
        const ok = { status: 0, stdout: '', stderr: '' };
        if (program === 'git') { if (args[0] === 'clone') mkdirSync(args.at(-1)!); return ok; }
        if (program === 'bun') return ok; // boot smoke
        if (program === 'env') {
          if (args.includes('install')) return ok;
          builds.push(args);
          const dir = join(cwd!, policy.builder_output);
          mkdirSync(dir, { recursive: true });
          if (args.includes('dist:mac')) {
            fake.makeApp(dir);
            for (const ext of ['dmg', 'zip', 'zip.blockmap']) writeFileSync(join(dir, `Elanous-${version}-arm64.${ext}`), `fixture ${ext}`);
          } else writeFileSync(join(dir, `Elanous-${version}-windows-x64-setup.exe`), 'fixture exe');
          return ok;
        }
        throw new Error(`unexpected synthetic command ${program} ${args.join(' ')}`);
      };

      // C1/U1 — the signed path
      const fake = fakeMacSigning(policy.mac_sign);
      const builds: string[][] = [];
      const result = await runDesktopBuild(context(), runner(fake, builds), { runInput: fake.runInput });
      const mac = builds.find(args => args.includes('dist:mac'))!;
      const win = builds.find(args => args.includes('dist:win'))!;
      const notice = readFileSync(join(result.assetsDir, policy.notice_file), 'utf8');
      const everything = JSON.stringify({ result, argv: fake.argv, builds });
      const checks: Array<[string, boolean]> = [
        ['receipt ok', result.macSign.ok === true && result.macSign.dmg.spctlSource === 'Notarized Developer ID' && result.macSign.app.stapled === true],
        ['signing label', result.signing === 'mac-developer-id-notarized/windows-unsigned'],
        ['mac build names the identity', mac.includes('CSC_NAME=Scene Signer (SCENE00001)') && mac.includes('ELANOUS_NOTARY_PROFILE=scene-notary')],
        // the dedicated keychain is outside the search list on a fresh build host: the build names it (CSC_KEYCHAIN · notary --keychain)
        ['mac build names the dedicated keychain', mac.includes('CSC_KEYCHAIN=/scene/keychains/signing.keychain-db') && mac.includes('ELANOUS_NOTARY_KEYCHAIN=/scene/keychains/signing.keychain-db')],
        ['mac dmg is signed (no dmg.sign=false)', !mac.some(arg => arg.includes('dmg.sign'))],
        ['windows build gets no mac identity', !win.some(arg => /^(CSC_NAME|CSC_KEYCHAIN|ELANOUS_NOTARY_PROFILE|ELANOUS_NOTARY_KEYCHAIN)=/.test(arg)) && win.includes('CSC_KEYCHAIN')],
        ['notice says notarized', notice.includes(policy.mac_sign.notice_line) && !notice.includes('ad-hoc')],
        ['keychain unlocked by stdin', fake.unlocks.length === 1 && fake.unlocks[0]!.includes(FAKE_KEYCHAIN_PASSWORD)],
        ['password never in argv or output', !everything.includes(FAKE_KEYCHAIN_PASSWORD)],
        ['gatekeeper checked app and dmg', fake.argv.filter(args => args[0] === 'spctl').length === 2],
      ];
      for (const [name, pass] of checks) {
        ctx.recorder.event('release.mac-sign.check', { name, pass });
        if (!pass) return simWorldFailure(`signed path: ${name}`, `signed path: ${name}`);
      }

      rmSync(join(result.assetsDir, '..'), { recursive: true, force: true }); // the signed run's staging, so refusals start clean
      // E1 — fail closed, names only, nothing staged
      const refusals: Array<[string, FakeMacSigning, RegExp]> = [
        ['missing password', fakeMacSigning(policy.mac_sign, { missing: policy.mac_sign.keychain_password_secret }), new RegExp(`missing: ${policy.mac_sign.keychain_password_secret}`)],
        ['missing identity', fakeMacSigning(policy.mac_sign, { missing: policy.mac_sign.identity_secret }), new RegExp(`missing: ${policy.mac_sign.identity_secret}`)],
        ['keychain unlock fails', fakeMacSigning(policy.mac_sign, { unlockStatus: 1 }), /keychain unlock failed/],
        ['not notarized', fakeMacSigning(policy.mac_sign, { gatekeeperSource: 'Developer ID' }), /Gatekeeper source is not/],
      ];
      for (const [name, refusal, pattern] of refusals) {
        const attempted: string[][] = [];
        let message = '';
        try { await runDesktopBuild(context(), runner(refusal, attempted), { runInput: refusal.runInput }); } catch (error) { message = String(error); }
        const builtMac = attempted.some(args => args.includes('dist:mac'));
        ctx.recorder.event('release.mac-sign.refusal', { name, refused: message !== '', builtMac });
        try {
          assert.match(message, pattern);
          assert.ok(!message.includes(FAKE_KEYCHAIN_PASSWORD) && !message.includes('SCENE00001'));
          // configuration refusals stop before any build; a non-notarized result is caught after the build (verification step)
          if (name !== 'not notarized') assert.equal(builtMac, false);
          // either way nothing is staged: the node's work dir (assets · feed) is gone
          assert.deepEqual(readdirSync(prepared).filter(entry => entry.startsWith('desktop-')), []);
        } catch (error) {
          return simWorldFailure(`${name}: ${String(error)}`, `refusal: ${name}`);
        }
      }
      return { ok: true };
    },
  },
];
