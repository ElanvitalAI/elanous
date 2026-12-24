import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49636',
  title: 'UAC handoff retains host preparation and step evidence',
  async run(ctx) {
    const hosts = [0, 1].map(i => ({ host: `sim-${ctx.seed}-${i}`,
      tags: ['os:windows', 'role:win-test', i === 0 ? 'arch:x86_64' : 'arch:arm64'],
      roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const }));
    const head = 'a'.repeat(40);
    const failures: string[] = [];
    for (const mode of ['fallback', 'ordinary'] as const) {
      const root = join(ctx.universeRoot, mode);
      const deployed: string[] = [], executed: string[] = [];
      const result = await runScenario({ root, store: winStore(root, () => head), head, pr: ctx.seed,
        scenario: 'first-run-no-wsl', hosts,
        transport(host) { return {
          async deploy() { deployed.push(host); if (mode === 'fallback' && host === hosts[0]!.host)
            throw Object.assign(Error('unreachable'), { code: 'ECONNREFUSED' }); },
          async *run() { executed.push(host); yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 }); },
          async stop() { return true; },
          async fetch() { throw Error('no frames expected'); },
        }; },
      });
      let log: { attempts?: unknown; rows?: unknown; reason?: string } | undefined;
      try {
        const runs = join(root, winPolicy().receipt_dir, String(ctx.seed), head);
        const dirs = readdirSync(runs);
        if (dirs.length === 1) log = JSON.parse(readFileSync(join(runs, dirs[0]!, 'steps.json'), 'utf8'));
      } catch { /* missing evidence */ }
      const expectedAttempts = mode === 'fallback'
        ? [{ host: hosts[0]!.host, status: 'unavailable' }, { host: hosts[1]!.host, status: 'ready' }]
        : [{ host: hosts[0]!.host, status: 'ready' }];
      const expectedHosts = mode === 'fallback' ? hosts.map(h => h.host) : [hosts[0]!.host];
      const expectedRun = [mode === 'fallback' ? hosts[1]!.host : hosts[0]!.host];
      const evidence = JSON.stringify({ attempts: log?.attempts ?? null, rows: log?.rows ?? null, reason: log?.reason ?? null });
      const expectedEvidence = JSON.stringify({ attempts: expectedAttempts,
        rows: [{ id: 'install', result: 'needs-human', ms: 1 }], reason: 'uac' });
      const actual = JSON.stringify({ result: result.result, reason: result.reason, deployed, executed, evidence: JSON.parse(evidence) });
      const expected = JSON.stringify({ result: 'needs-human', reason: 'uac', deployed: expectedHosts, executed: expectedRun,
        evidence: JSON.parse(expectedEvidence) });
      for (const part of mode === 'fallback' ? ['C1', 'E1', 'U1'] : ['E1', 'U1']) {
        if (actual !== expected) failures.push(`${part}: ${mode} UAC handoff expected ${expected}, observed ${actual}`);
      }
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
