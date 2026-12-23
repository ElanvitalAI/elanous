import { captainCodeStart, type CaptainCodePorts } from '../../../kit/elan-organ/captain-code.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'UNION-SPREADS-MEMBERS-OVER-HOSTS',
  title: 'Concurrent union members spread across eligible hosts',
  async run(ctx) {
    const hosts: string[] = [];
    const ports: CaptainCodePorts = {
      code: () => true,
      source: () => ({ branch: 'member', base: 'a'.repeat(40) }),
      room: () => ({ slots: { large: 5, small1: 2, small2: 2 }, skipped: [] }),
      localHost: 'captain', sleep: async () => {},
      remote: { leaseMs: 1, ready: async host => { hosts.push(host); return true; }, run: () => new Promise(() => {}) },
    };
    const start = captainCodeStart(async () => { throw new Error('unexpected local start'); }, ports);
    const req = { template: 'code', goal: 'make it', units: [{ id: 'unit', verb: 'make' }], brain: { model: 'codex:test' } } as any;
    for (let i = 0; i < 3; i++) {
      const result = await start(req);
      if ('refused' in result) return { ok: false, reason: 'member-refused', diff: result.refused };
    }
    ctx.recorder.event('union:placement', { hosts });
    if (hosts.join(',') !== 'large,small1,small2') return { ok: false, reason: 'members-not-spread', diff: JSON.stringify(hosts) };
    return { ok: true };
  },
}];
