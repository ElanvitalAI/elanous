import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupCase } from '../release/desktop-win-sign-rail.js';
import { runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import { simWorldScenarios as edgeE4 } from './source-archive-tries-again-edge-e4.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66246-PROOF',
  title: 'Windows signing prepares source during lease startup and reuses or fails cleanly with main',
  async run(ctx) {
    const edgeResult = await edgeE4[0]!.run(ctx);
    if (!edgeResult.ok) return edgeResult;

    const root = join(ctx.universeRoot, `land-repair-66246-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const fx = setupCase(root, 'active', '0.4.28', 'release-loop', 'desktop-win-sign');
    fx.context.outputs['version-release'] = { commit: 'c'.repeat(40) };
    const policy = windowsSignPolicy();
    let archives = 0;
    const run: WinSignCommandRunner = (program, args) => {
      if (program === 'git') {
        archives++;
        writeFileSync(args[args.indexOf('-o') + 1]!, 'archive');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args.includes('request')) return { status: 0, stdout: '{"ok":true,"lease":{"id":"V1"}}', stderr: '' };
      if (args.includes('list')) {
        return {
          status: 0,
          stdout: JSON.stringify({
            vms: [args.includes('--all') ? { id: 'V1', state: 'stopped' } : {
              id: 'V1', state: 'active', provider: 'azure', os: 'windows11', reason: 'desktop-win-sign', adminUser: 'signer',
              adminSources: ['192.0.2.0/24'], subscription: 'test', resourceGroup: 'test', resources: { ip: '192.0.2.1', vm: 'vm', nsg: 'nsg' },
            }],
          }),
          stderr: '',
        };
      }
      if (program === 'ssh-keygen') writeFileSync(args[args.indexOf('-f') + 1]! + '.pub', 'ssh-ed25519 QUJD');
      if (program === 'az' && args.includes('invoke')) return { status: 0, stdout: 'SIGN_READY ssh-ed25519 QUJD', stderr: '' };
      if (program === 'eln' && args.includes('secret')) {
        return { status: 0, stdout: policy.secret_names.map(name => `export ${name}='fixture'`).join('\n'), stderr: '' };
      }
      if (program === 'ssh' && !args.includes('Get-Command bun,node -ErrorAction Stop')) {
        return { status: 1, stdout: '', stderr: 'fake prep failure' };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    const result = await runDesktopWinSign(fx.context, {
      run,
      policy,
      facts: { hosts: [] } as unknown as ResourceFacts,
      startLeaseTick: async () => {},
      leaseWait: { now: () => 0, sleep: async () => {}, log: () => {} },
    });
    ctx.recorder.event('land-repair.66246.checked', { archives, fallbackReason: result.fallbackReason ?? null });
    if (archives !== 1 || result.fallbackReason !== 'remote-prep-failed' || result.signed !== false) {
      return simWorldFailure(`Expected 1 prepared archive reused on active lease with remote-prep-failed; got archives=${archives} fallback=${result.fallbackReason}`);
    }
    return { ok: true };
  },
}];