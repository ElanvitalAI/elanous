// SPOT-GATE-PTY-SPAWN-REQUIRES-DEPS — a gate spot with no bun install (no node_modules / no node-pty)
// must not enter a gate lane. Drives the REAL judge (judgeReadiness) on the SHIPPED host-readiness policy.
// Fakes = the probe lines only. Expected values are literals.
//   U1  no node_modules → pty_spawn=missing:node_modules → not-ready, failed includes pty_spawn
//   E1  node_modules present but node-pty does not load → missing:node-pty → not-ready
//   E1b pty_spawn=ok → that check passes (ready, given the rest of a good probe)
//   M1  mutation: native list without node-pty → the missing line is not a required check (the old admit)
import { judgeReadiness, loadReadinessPolicy, type ReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOOD = {
  os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0', tailnet: 'ok',
  repo: '/srv/w/source/elanous-agent', modules: '/srv/w/source/elanous-agent', native: 'ok',
  disk_free_kb: String(200 * 1048576), mem_total_kb: String(32 * 1048576), epoch: '1797627893',
};

export function depsInstalledScene(policy: ReadinessPolicy = loadReadinessPolicy()) {
  const bare = judgeReadiness({ ...GOOD, modules: '', native: 'skip' }, policy, 0);
  const noPty = judgeReadiness({ ...GOOD, pty_spawn: 'missing:node-pty' }, policy, 0);
  const fixed = judgeReadiness({ ...GOOD, pty_spawn: 'ok' }, policy, 0);
  // The mutation drops only the pty_spawn requirement. node_modules itself stays required, so the probe still has modules.
  const mutant: ReadinessPolicy = { ...policy, native: policy.native.filter(m => m !== 'node-pty') };
  const off = judgeReadiness({ ...GOOD }, mutant, 0);
  return {
    bare: { verdict: bare.verdict, pty: bare.checks.find(c => c.id === 'pty_spawn') },
    noPty: { verdict: noPty.verdict, pty: noPty.checks.find(c => c.id === 'pty_spawn') },
    fixed: { verdict: fixed.verdict, pty: fixed.checks.find(c => c.id === 'pty_spawn') },
    off: { verdict: off.verdict, pty: off.checks.find(c => c.id === 'pty_spawn') },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-GATE-PTY-SPAWN-REQUIRES-DEPS',
    title: 'a gate spot with no node_modules or node-pty is not-ready; the check passes only when pty_spawn=ok',
    async run(ctx) {
      const r = depsInstalledScene();
      ctx.recorder.event('deps.installed.readiness', r);
      const want: [string, boolean][] = [
        [`U1 no node_modules is not-ready on pty_spawn: ${r.bare.verdict} ${r.bare.pty?.value}`, r.bare.verdict === 'not-ready' && r.bare.pty?.ok === false && r.bare.pty.required === true && r.bare.pty.value === 'unmeasured (node_modules or node-pty missing)'],
        [`E1 node-pty missing is not-ready: ${r.noPty.verdict} ${r.noPty.pty?.value}`, r.noPty.verdict === 'not-ready' && r.noPty.pty?.ok === false && r.noPty.pty.value === 'missing:node-pty'],
        [`E1b pty_spawn=ok is ready: ${r.fixed.verdict}`, r.fixed.verdict === 'ready' && r.fixed.pty?.ok === true],
        [`M1 native without node-pty does not require pty_spawn and admits the host: ${r.off.verdict} required=${r.off.pty?.required}`, r.off.pty?.required === false && r.off.verdict === 'ready'],
      ];
      const bad = want.filter(([, ok]) => !ok).map(([m]) => m);
      ctx.recorder.event('deps.installed.checks', { checks: want.map(([m, ok]) => ({ m, ok })) });
      return bad.length ? simWorldFailure(bad.join(' | '), 'SPOT-GATE-PTY-SPAWN-REQUIRES-DEPS') : { ok: true };
    },
  },
];
