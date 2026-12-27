import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setupCase } from '../release/desktop-win-sign-rail.js';
import { runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SOURCE-ARCHIVE-TRIES-AGAIN', title: 'Windows signing retries timed-out source packing',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, `archive-${ctx.seed}`); mkdirSync(root, { recursive: true });
      const policy = windowsSignPolicy();
      const facts = { hosts: [{ host: 'fake-win', roles: [], tags: [policy.host_role, 'os:windows'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'sim' }], source: 'sim', loadedAt: '2026-12-16T00:00:00Z' } as unknown as ResourceFacts;
      const execute = async (mode: 'retry' | 'twice' | 'error') => {
        const fx = setupCase(root, mode, '0.4.28', 'release-loop', 'desktop-win-sign');
        fx.context.outputs['version-release'] = { commit: 'c'.repeat(40) };
        const calls: string[] = [], limits: (number | undefined)[] = [];
        const run: WinSignCommandRunner = (program, args, _cwd, timeout) => {
          calls.push(program);
          if (program === 'eln') return { status: 0, stdout: policy.secret_names.map(n => `export ${n}='fixture'`).join('\n'), stderr: '' };
          if (program === 'git') {
            limits.push(timeout);
            const path = args[args.indexOf('-o') + 1]!;
            if (limits.length === 1 || mode !== 'retry') {
              writeFileSync(path, 'partial');
              return { status: mode === 'error' ? 1 : 124, stdout: '', stderr: mode === 'error' ? 'failure' : 'ETIMEDOUT' };
            }
            if (existsSync(path)) throw new Error('C1 partial archive survived retry');
            writeFileSync(path, 'complete'); return { status: 0, stdout: '', stderr: '' };
          }
          if (program === 'ssh') return { status: 1, stdout: '', stderr: 'fake prep failure' };
          throw new Error(`unexpected command ${program}`);
        };
        const result = await runDesktopWinSign(fx.context, { run, facts, policy });
        return { result, calls, limits };
      };
      const retry = await execute('retry');
      if (JSON.stringify(retry.limits) !== '[300000,300000]' || retry.calls.join(',') !== 'eln,git,git,ssh' || retry.result.fallbackReason !== 'remote-prep-failed') throw new Error(`C1 expected two immediate 300000ms archives then prep, observed ${JSON.stringify(retry)}`);
      const twice = await execute('twice');
      if (twice.calls.join(',') !== 'eln,git,git' || twice.result.fallbackReason !== 'source-archive-failed' || !/durations \d+ms, \d+ms; machine load average [\d., ]+/.test(twice.result.summary)) throw new Error(`E1 expected two timeout durations and load, observed ${JSON.stringify(twice)}`);
      const error = await execute('error');
      if (error.calls.join(',') !== 'eln,git' || error.result.fallbackReason !== 'source-archive-failed') throw new Error(`non-timeout error retried or passed: ${JSON.stringify(error)}`);
      ctx.recorder.event('archive.retry', { attempts: retry.limits.length });
      return { ok: true };
    } catch (e) { const message = e instanceof Error ? e.message : String(e); return { ok: false, reason: message, diff: message }; }
  },
}];
