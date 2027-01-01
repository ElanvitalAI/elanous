import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setupCase } from '../release/desktop-win-sign-rail.js';
import { runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import { simWorldScenarios as core } from './source-archive-tries-again.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SOURCE-ARCHIVE-TRIES-AGAIN-EDGE-E4',
  title: 'Source archive fails while the signing PC starts',
  async run(ctx) {
    const coreResult = await core[0]!.run(ctx);
    if (!coreResult.ok) return coreResult;
    const root = join(ctx.universeRoot, `archive-startup-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const fx = setupCase(root, 'pending', '0.4.28', 'release-loop', 'desktop-win-sign');
    fx.context.outputs['version-release'] = { commit: 'c'.repeat(40) };
    const calls: string[] = [];
    const policy = windowsSignPolicy();
    const run: WinSignCommandRunner = (bin, args) => {
      if (bin === 'git') {
        calls.push('archive');
        return { status: 1, stdout: '', stderr: 'archive failed' };
      }
      if (bin !== 'eln') throw new Error(`unexpected command ${bin}`);
      if (args.includes('request')) {
        calls.push('request');
        return { status: 0, stdout: JSON.stringify({ ok: true, lease: { id: 'V1' } }), stderr: '' };
      }
      if (args.includes('vm-tick')) calls.push('startup');
      if (args.includes('stop')) calls.push('stop');
      if (args.includes('list')) {
        return { status: 0, stdout: JSON.stringify({ vms: [{ id: 'V1', state: args.includes('--all') ? 'stopped' : 'pending' }] }), stderr: '' };
      }
      if (args.includes('secret')) return { status: 0, stdout: policy.secret_names.map(name => `export ${name}='fixture'`).join('\n'), stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    let result: Awaited<ReturnType<typeof runDesktopWinSign>> | undefined;
    let error = '';
    try {
      result = await runDesktopWinSign(fx.context, {
        run, policy, facts: { hosts: [] } as unknown as ResourceFacts,
        startLeaseTick: () => { calls.push('startup'); return new Promise<void>(() => {}); },
        leaseWait: { now: () => 0, sleep: async () => { throw new Error('signing PC remains pending'); }, log: () => {} },
      });
    } catch (e) { error = String(e); }
    ctx.recorder.event('archive.startup', { calls, fallback: result?.fallbackReason ?? null, error });
    if (calls.join(',') !== 'request,startup,archive,stop' || result?.fallbackReason !== 'source-archive-failed' || result.signed !== false || !result.summary.includes('git archive exited 1')) {
      return simWorldFailure('archive failure was not reported while the signing PC was pending', 'archive failure was not reported while the signing PC was pending');
    }
    return { ok: true };
  },
}];