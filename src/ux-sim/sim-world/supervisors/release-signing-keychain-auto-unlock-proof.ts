// Synthetic-only: every external command (including vault and security) is injected, never executed.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import type { InputRunner } from '../../../../scripts/release-loop/desktop-mac-sign.js';
import type { CommandRunner, GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-SIGNING-KEYCHAIN-FAIL-CLOSED-PROOF',
  title: 'Desktop release unlocks on every visit and stops before builds on either keychain failure',
  async run(ctx) {
    const policy = desktopReleasePolicy();
    const { fixture } = Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/supervisors/release-signing-keychain-auto-unlock-proof.yaml', import.meta.url), 'utf8')) as { fixture: { graph_id: string; node_id: string } };
    const password = 'synthetic-password';
    const keychain = '/synthetic/release.keychain-db';
    const commit = 'a'.repeat(40), version = '1.2.3';
    const cases = ['none', 'none', 'unlock', 'partition'] as const;
    for (const [index, failure] of cases.entries()) {
      const root = join(ctx.universeRoot, `visit-${ctx.seed}-${index}`);
      mkdirSync(join(root, policy.cli_dir), { recursive: true });
      writeFileSync(join(root, policy.cli_dir, policy.cli_package), 'synthetic');
      writeFileSync(join(root, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit,
        distDir: join(root, policy.cli_dir), publicRepo: 'synthetic/release' }));
      const context: GraphContext = { graphId: fixture.graph_id, nodeId: fixture.node_id, input: { version, previousVersion: '1.2.2' },
        outputs: { verify: { outcome: 'ok' }, prepare: { out: root, commit }, 'version-release': { commit } } };
      const sign = policy.mac_sign;
      const exports = [[sign.identity_secret, 'Developer ID Application: Synthetic'], [sign.keychain_secret, keychain],
        [sign.notary_profile_secret, 'synthetic'], [sign.keychain_password_secret, password]]
        .map(([key, value]) => `export ${key}='${value}'`).join('\n');
      const events: string[] = [];
      let invalid = false;
      const run: CommandRunner = (command, args) => {
        if (args.some(arg => arg.includes(password))) invalid = true;
        if (command === 'git' && args[0] === 'clone') mkdirSync(args.at(-1)!, { recursive: true });
        if (command === 'synthetic-eln') { events.push('vault'); return { status: 0, stdout: exports, stderr: '' }; }
        if (command === 'security' && args[0] === 'find-identity') {
          return { status: 0, stdout: `  1) 0000000000000000000000000000000000000000 "Developer ID Application: Synthetic"\n`, stderr: '' };
        }
        if (command === 'env' && args.some(arg => /^dist:(mac|win)$/.test(arg))) {
          events.push('build');
          if (!args.includes(`CSC_KEYCHAIN=${keychain}`)) invalid = true;
          throw new Error('synthetic build boundary');
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      const runInput: InputRunner = (command, args, input) => {
        const lines = input.trim().split('\n');
        const step = lines[0]?.startsWith('unlock-keychain ') ? 'unlock' : lines[0]?.startsWith('set-key-partition-list ') ? 'partition' : 'unknown';
        events.push(step);
        if (command !== 'security' || args.length !== 1 || args[0] !== '-i' || lines.length !== 1 || !input.includes(password) || !input.includes(keychain)) invalid = true;
        // security -i reports its last command's status; a combined script must not mask unlock failure.
        const last = lines.at(-1)?.startsWith('unlock-keychain ') ? 'unlock' : 'partition';
        return { status: failure === last ? 1 : 0 };
      };
      let message = '';
      try { await runDesktopBuild(context, run, { runInput, elnBin: 'synthetic-eln' }); }
      catch (error) { message = error instanceof Error ? error.message : String(error); }
      const expected = failure === 'unlock' ? ['vault', 'unlock'] : failure === 'partition' ? ['vault', 'unlock', 'partition'] : ['vault', 'unlock', 'partition', 'build'];
      const expectedError = failure === 'unlock' ? 'Mac signing keychain unlock failed' : failure === 'partition' ? 'Mac signing keychain key access setup failed' : 'synthetic build boundary';
      if (invalid || JSON.stringify(events) !== JSON.stringify(expected) || !message.includes(expectedError) || message.includes(password)) {
        return { ok: false, diff: `case=${index}:${failure} events=${JSON.stringify(events)} expected=${JSON.stringify(expected)} invalid=${invalid} expectedError=${message.includes(expectedError)}` };
      }
      ctx.recorder.event('release.keychain.synthetic_visit', { case: failure, visit: index, events });
    }
    return { ok: true };
  },
}];
