// LAND-PREFLIGHT-HOST-FROM-LEDGER scene — the land preflight used to run only on one host named in code (`--remote` refused anything
// else). Now the host is the placement door's (real hostsFor · hostAllowed over a world ledger, purpose tsc):
//   C1 no --remote → the routable tsc host of the ledger
//   C2 --remote naming a host the ledger holds not-ready (readiness row) → refused with the ledger's reason
//   C3 the ledger has no routable tsc host → refused (never a fallback name)
import { pickPreflightHost } from '../../../../scripts/land-preflight.js';
import { hostAllowed, hostsFor } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { permFact, roomy, world } from './host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function landPreflightHostScene() {
  const at = new Date().toISOString();
  const ready = permFact('gate-ready-sim', { readiness: { verdict: 'ready', at, failed: [] } } as Partial<HostFact>);
  const broken = permFact('gate-broken-sim', { readiness: { verdict: 'not-ready', at, failed: ['node'] } } as Partial<HostFact>);
  const route = (hosts: readonly HostFact[]) => ({
    hosts: () => hostsFor('tsc', { facts: world(hosts), capacity: null, probe: roomy }),
    allowed: (h: string) => hostAllowed(h, 'tsc', world(hosts)),
  });
  const tryPick = (given: string | null, hosts: readonly HostFact[]): { host?: string; refused?: string } => {
    try { return { host: pickPreflightHost(given, route(hosts)) }; } catch (e) { return { refused: (e as Error).message }; }
  };
  return { c1: tryPick(null, [broken, ready]), c2: tryPick('gate-broken-sim', [broken, ready]), c3: tryPick(null, [broken]) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LAND-PREFLIGHT-HOST-FROM-LEDGER', title: 'The land preflight host is the ledger\'s routable host · a not-ready --remote is refused with the ledger reason · no routable host = refused, never a name in code', async run(ctx) {
    const r = landPreflightHostScene();
    ctx.recorder.event('land.preflight.host', r);
    const want: [string, boolean][] = [
      [`C1 routed host: ${JSON.stringify(r.c1)}`, r.c1.host === 'gate-ready-sim'],
      [`C2 not-ready --remote refused: ${JSON.stringify(r.c2)}`, !!r.c2.refused?.includes('not-ready')],
      [`C3 nothing routable refused: ${JSON.stringify(r.c3)}`, !!r.c3.refused],
    ];
    const bad = want.filter(([, ok]) => !ok).map(([d]) => d);
    return bad.length ? simWorldFailure(bad.join('\n'), bad[0]) : { ok: true };
  } },
];
