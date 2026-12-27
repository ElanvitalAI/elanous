// Scope evidence only: synthetic failures do not establish the live minih root cause.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge } from '../../../loop-agent/v3/state-converge.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-451460',
  title: 'Distinguish baseline scope from a failed worker mesh probe',
  async run(ctx) {
    const compiled = lintAgentDir(resolve(import.meta.dir, '../../../../graphs/loop-agents/guardian')).compiled;
    const spec = compiled?.subs.find(s => s.id === 'host-baseline')?.stateConverge;
    const item = spec?.items.find(i => i.id === 'worker-ssh-mesh');
    if (!spec || !item) return { ok: false, diff: 'worker SSH baseline missing' };
    for (const host of ['mshq', 'minih']) {
      const bin = join(ctx.universeRoot, host, '.local/share/elanous/bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'elanous'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    const report = runStateConverge({ ...spec, items: [item] }, {
      at: '2026-12-24T00:00:00.000Z', nowMs: Date.parse('2026-12-24T00:00:00.000Z'),
      stateRoot: ctx.universeRoot, selfHost: () => 'mshq', ledgerHosts: () => ['minih'], sent: {},
      mark: () => {}, post: () => 1,
      exec: (target, program) => {
        const r = spawnSync('python3', ['-'], { input: program, encoding: 'utf8', timeout: 20000,
          env: { ...process.env, HOME: join(ctx.universeRoot, target.id) } });
        return r.status === 0 ? r.stdout : null;
      },
    });
    ctx.recorder.event('baseline-scope', { results: report.results, unreachable: report.unreachable });
    const remote = report.results.find(r => r.target === 'minih' && r.item === 'worker-ssh-mesh');
    if (remote?.before !== false || (remote.status !== 'no-fix' && remote.status !== 'fix-failed')) return { ok: false, diff: 'synthetic failed remote probe must be false and failed' };
    if (report.results.some(r => r.target === 'mshq' && r.item === 'worker-ssh-mesh')) return { ok: false, diff: 'self must not have a remote-only mesh measurement' };
    return { ok: true };
  },
}];
