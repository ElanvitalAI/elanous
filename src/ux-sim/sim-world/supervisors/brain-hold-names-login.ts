import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor } from '../../../kit/brain-door/live.js';
import { probeHere, type ProbePorts } from '../../../kit/brain-door/probe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-HOLD-NAMES-LOGIN', title: 'Quota holds follow the observed login',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'brain-login.jsonl');
    const now = Date.parse('2026-12-22T00:00:00Z');
    const door = new BrainDoor({ ledgerPath: path, now: () => now, gradeSteps: () => [],
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }),
      append: fact => appendFileSync(path, JSON.stringify(fact) + '\n') });
    const policy = door.policy().policy!;
    const probe = async (host: string, login: string | null, fail: boolean) => {
      const ports: ProbePorts = { detect: async () => [{ provider: 'claude', available: true, agent: { cli: 'claude', loggedIn: true } }],
        pingModel: () => 'claude:synthetic', ping: async () => fail ? 'You have reached your usage limit until 2026-12-25T00:00:00Z' : null,
        loginHash: () => login, loginBan: () => null };
      await probeHere(door, policy, host, ports, { ping: fail, nowMs: now });
    };
    await probe('device-a', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', true);
    await probe('device-b', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', false);
    await probe('device-c', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', false);
    const facts = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const fail = facts.find(f => f.fact === 'fail');
    const result = [fail?.loginHash, !!door.holdNow('device-a', 'claude', '*'), !!door.holdNow('device-b', 'claude', '*'), !!door.holdNow('device-c', 'claude', '*')];
    const expected = ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', true, false, true];
    if (JSON.stringify(result) !== JSON.stringify(expected)) return { ok: false, reason: 'login-scoped hold mismatch', diff: JSON.stringify(result) };
    await probe('device-d', null, true);
    await probe('device-e', null, false);
    const unknown = [!!door.holdNow('device-d', 'claude', '*'), !!door.holdNow('device-e', 'claude', '*')];
    if (JSON.stringify(unknown) !== JSON.stringify([true, false])) return { ok: false, reason: 'unknown login must be host scoped', diff: JSON.stringify(unknown) };
    ctx.recorder.event('brain.login-hold', { result, unknown });
    return { ok: true };
  },
}];