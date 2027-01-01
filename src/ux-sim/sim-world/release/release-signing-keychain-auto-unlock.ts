import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import type { CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { FAKE_KEYCHAIN_PASSWORD, fakeMacSigning } from './mac-sign-fake.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-SIGNING-KEYCHAIN-AUTO-UNLOCK',
  title: 'Background release signing requires vault credentials on each boot',
  async run(ctx) {
    const policy = desktopReleasePolicy();
    const out = ctx.universeRoot;
    const distDir = join(out, policy.cli_dir);
    const version = '0.4.21';
    const commit = 'c'.repeat(40);
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, policy.cli_package), 'fixture');
    writeFileSync(join(out, policy.release_manifest), JSON.stringify({
      version, tag: 'v0.4.21', sourceCommit: commit, distDir, publicRepo: 'example/release',
    }));
    const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as {
      graph_id: string; nodes: Array<{ node_id: string; recipe?: string }>;
    };
    const context = {
      graphId: graph.graph_id, nodeId: graph.nodes.find(node => node.recipe === 'cmd:desktop-build')!.node_id,
      input: { version, previousVersion: '0.4.20' },
      outputs: { prepare: { out, commit }, 'cut-branch': { commit }, verify: { outcome: 'ok' } },
    };
    const keychain = join(out, 'Release Signing.keychain-db');
    const identity = 'Developer ID Application: Scene Signer (SCENE00001)';
    const password = FAKE_KEYCHAIN_PASSWORD;
    const script = `unlock-keychain -p "${password}" "${keychain}"\n` +
      `set-key-partition-list -S apple-tool:,apple:,codesign: -k "${password}" "${keychain}"\n`;

    // Each visit starts locked. A successful security exit alone cannot prove key access.
    for (const scenario of ['denied', 'background', 'reboot', 'empty'] as const) {
      const fake = fakeMacSigning(policy.mac_sign, { keychainPath: keychain });
      const steps: string[] = [];
      let ready = false;
      let leaked = false;
      const inspect = (value: unknown) => { leaked ||= JSON.stringify(value).includes(password); };
      const ok = { status: 0, stdout: '', stderr: '' };
      const run: CommandRunner = (program, args, cwd) => {
        inspect([program, ...args]);
        if (program === 'codesign' && args.includes('--sign')) {
          steps.push('probe');
          if (!ready || scenario === 'denied' || args[args.indexOf('--sign') + 1] !== identity ||
              args[args.indexOf('--keychain') + 1] !== keychain) {
            return { status: 1, stdout: '', stderr: 'errSecInternalComponent' };
          }
          return ok;
        }
        const result = fake.handle(program, args);
        if (program === 'eln' && result) {
          steps.push('vault');
          return scenario === 'empty' ? { ...result, stdout: result.stdout.replace(password, '') } : result;
        }
        if (result) return result;
        if (program === 'git' && args[0] === 'clone') mkdirSync(args.at(-1)!);
        if (program === 'env' && !args.includes('install')) {
          const dir = join(cwd!, policy.builder_output);
          mkdirSync(dir, { recursive: true });
          if (args.includes('dist:mac')) {
            steps.push('mac');
            if (!ready || !args.includes(`CSC_KEYCHAIN=${keychain}`) || !args.includes('CSC_NAME=Scene Signer (SCENE00001)'))
              return { status: 1, stdout: '', stderr: 'errSecInternalComponent' };
            fake.makeApp(dir);
            for (const ext of ['zip', 'zip.blockmap', 'dmg']) writeFileSync(join(dir, `Elanous.${ext}`), 'fixture');
          } else writeFileSync(join(dir, 'Elanous.exe'), 'fixture');
        }
        return ok;
      };
      let signed = false;
      let error = '';
      try {
        const receipt = await runDesktopBuild(context, run, {
          drHistoryDir: join(out, 'history'),
          runInput(command, args, input) {
            inspect([command, ...args]);
            steps.push('security');
            ready = command === 'security' && args.length === 1 && args[0] === '-i' && input === script;
            return { status: 0 };
          },
        });
        inspect(receipt);
        signed = receipt.macSign.ok && receipt.macSign.identity === identity;
      } catch (cause) {
        error = String(cause);
        inspect(error);
      }
      const pass = !leaked && (scenario === 'empty'
        ? steps.join() === 'vault' && error.includes('configuration missing: APPLE_SIGN_KEYCHAIN_PASSWORD')
        : scenario === 'denied'
          ? steps.join() === 'vault,security,probe' && error.includes('probe failed (errSecInternalComponent)')
          : steps.join() === 'vault,security,probe,mac' && signed);
      ctx.recorder.event('release.background-signing', { scenario, steps, signed, leaked, pass });
      if (!pass) return simWorldFailure(`Background signing contract: ${scenario}`, steps.join());
    }
    return { ok: true };
  },
}];
