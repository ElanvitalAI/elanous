import { validateRemoteChildUniverse } from '../../../task-agent/remote-child-universe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMOTE-CHILD-TEST-UNIVERSE-1',
  title: 'Remote child envelopes preserve and validate the parent universe',
  async run(ctx) {
    const cases = [
      { universe: 'test', configDir: '/sandbox/test', treeSha: '0123456789abcdef0123456789abcdef01234567' },
      { universe: 'sim', configDir: '/sandbox/sim', treeSha: '123456789abcdef0123456789abcdef012345678' },
      { universe: 'prod', configDir: '/srv/elanous', treeSha: 'abcdef0123456789abcdef0123456789abcdef01' },
    ];
    const expected = [
      { universe: 'test', configDir: '/sandbox/test', treeSha: '0123456789abcdef0123456789abcdef01234567' },
      { universe: 'sim', configDir: '/sandbox/sim', treeSha: '123456789abcdef0123456789abcdef012345678' },
      { universe: 'prod', configDir: '/srv/elanous', treeSha: 'abcdef0123456789abcdef0123456789abcdef01' },
    ];
    for (const [index, parent] of cases.entries()) {
      const child = validateRemoteChildUniverse(parent, { ...parent });
      const literal = expected[index]!;
      if (child.universe !== literal.universe || child.configDir !== literal.configDir || child.treeSha !== literal.treeSha) {
        return { ok: false, reason: 'Envelope values changed', diff: parent.universe };
      }
      for (const field of ['universe', 'configDir', 'treeSha'] as const) {
        for (const bad of [{ ...parent, [field]: undefined }, { ...parent, [field]: cases[(cases.indexOf(parent) + 1) % 3]![field] }]) {
          try { validateRemoteChildUniverse(parent, bad); return { ok: false, reason: `Accepted invalid ${field}`, diff: parent.universe }; }
          catch { /* rejection is required */ }
        }
      }
      ctx.recorder.event('envelope-validated', { universe: parent.universe });
    }
    return { ok: true, reason: 'Literal parent values preserved; missing and inconsistent fields rejected' };
  },
}];
