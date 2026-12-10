// COPILOT-ABSORB ④ — the machine's profile comes from elan-captain.yaml: Codex-only → codex captain routes · Codex body only;
// a machine with another provider runs unchanged; the route chain skips an unavailable route and names every miss.
import { expect, test } from 'bun:test';
import { applyCopilotProfile, copilotProfile, routeChainLlm } from './profile.js';
import { loadCaptainPolicy, pickProfile } from '../kit/elan-organ/captain-decompose.js';
import type { CopilotGoalInput, CopilotPorts } from './graph.js';

const policy = loadCaptainPolicy();

test('Codex subscription only (config or the codex CLI alone) → codex-only: captain terra → sol · bodies [codex] · members terra/luna', () => {
  for (const input of [{ configuredProviders: ['openai-codex'], installedBodies: [] as never[] }, { configuredProviders: [], installedBodies: ['codex' as const, 'elanous' as const] }]) {
    const p = copilotProfile(input, policy, pickProfile);
    expect([p.profile, p.captainRoutes, p.bodies, p.memberRoutes['brain-high'], p.memberRoutes['brain-base']])
      .toEqual(['codex-only', policy.profiles['codex-only']!.captain.map((s) => s.route), ['codex'], 'terra-default', 'luna-default']);
  }
});

test('a machine with Claude Code installed too runs unchanged (hq · no narrowing)', () => {
  const p = copilotProfile({ configuredProviders: ['openai-codex'], installedBodies: ['codex', 'claude'] }, policy, pickProfile);
  const ports = { llm: async () => 'own brain' } as unknown as CopilotPorts;
  const input: CopilotGoalInput = { goal: 'g', workdir: '/w', mode: 'auto' };
  const applied = applyCopilotProfile(input, ports, p, { route: () => ({ provider: 'x', modelId: 'y' }), provider: () => null, complete: async () => '' });
  expect([p.profile, p.bodies, applied.ports === ports, applied.input === input]).toEqual(['hq', null, true, true]);
});

test('the route chain: an unavailable route is skipped, the next answers; all missing = one error naming each', async () => {
  const calls: string[] = [];
  const deps = { route: (n: string) => ({ provider: 'openai-codex', modelId: n }), provider: (_p: string, m: string) => (m === 'a' ? null : { m }), complete: async (_p: unknown, m: string) => { calls.push(m); return `from ${m}`; } };
  expect(await routeChainLlm(['a', 'b'], deps)('s', 'u')).toBe('from b');
  expect(calls).toEqual(['b']);
  await expect(routeChainLlm(['a'], deps)('s', 'u')).rejects.toThrow('a: unavailable');
});
