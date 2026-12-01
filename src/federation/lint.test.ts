import { describe, expect, test } from 'bun:test';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import { lintFederationDrift, type LintInput } from './lint.js';

// Independent literals: today's org (11-30) — OP space holds OP·TC, hands live in HND, two loop agents.
const decl = (yaml: string) => { const r = parseWorkspaceConfig(yaml, '/h/.elanous/federation.yaml', '/h'); expect(r.errors).toEqual([]); return r.config!; };
const GOOD = `version: 1
loops: { steward-mail: { space: OP }, guardian: { space: SUP } }
seats: { OP: {}, TC: {}, JUD: { tab: false } }
spaces:
  OP: { coordinator: OP, seats: [TC] }
  JUD: { coordinator: JUD }
dynamic:
  hands: { owner: GUARDIAN, source: hand-pool, space: HND }
`;
const base = (yaml = GOOD): LintInput => ({
  config: decl(yaml),
  org: { seats: { OP: { role: 'coo' }, TC: { role: 'cto' }, JUD: { role: 'judge' }, GUARDIAN: { role: 'steward' }, 'CLAUDE-OP': { role: 'proxy' } }, spaces: {}, duties: { board: 'OP', landing: 'JUD', 'resource-supervision': 'GUARDIAN' } },
  nonTabRoles: ['steward', 'proxy'],
  seatRoles: { exact: [{ seat: 'OP', kind: 'coordinator' }, { seat: 'TC', kind: 'coordinator' }], handsHome: 'HND', handPrefix: 'HAND' },
  deadAddresses: ['RES', 'REL', 'STEWARD-MAIL'],
  loopAgents: [{ id: 'steward-mail', address: 'COS', voices: ['STEWARD-MAIL'] }, { id: 'guardian', address: 'GUARDIAN' }],
});
const codes = (i: LintInput) => lintFederationDrift(i).map(f => `${f.level}:${f.code}`);

describe('federation drift lint', () => {
  test('today\'s declaration is clean', () => expect(lintFederationDrift(base())).toEqual([]));

  test('an org change that never reached federation.yaml is an error (MK made a seat, MK not declared)', () => {
    const i = base();
    expect(codes({ ...i, org: { ...i.org, seats: { ...i.org.seats, MK: { role: 'cmo' } }, duties: { ...i.org.duties, brand: 'MK' } } }))
      .toEqual(['error:org-duty-undeclared', 'error:org-seat-undeclared']);
  });

  test('a hand outside the pool space, a seat that is a loop, a dead address seat, an unknown loop', () => {
    const yaml = `version: 1
loops: { nobody: { space: OP }, guardian: { space: SUP } }
seats: { OP: {}, TC: {}, JUD: {}, HAND-01: {}, COS: {}, RES: {} }
spaces:
  OP: { coordinator: OP, seats: [TC, HAND-01, COS, RES] }
  JUD: { coordinator: JUD }
`;
    expect(codes(base(yaml)).sort()).toEqual([
      'error:dead-address-seat', 'error:hand-outside-pool', 'error:hand-pool-space-missing', 'error:seat-is-loop', 'error:unknown-loop', 'warning:hand-in-static',
    ]);
  });

  test('FEDERATION-DYNAMIC-HANDS: hand seats in the static section are a warning that points at dynamic.hands', () => {
    const yaml = `version: 1
loops: { steward-mail: { space: OP }, guardian: { space: SUP } }
seats: { OP: {}, TC: {}, JUD: {}, HAND-01: {}, HAND-02: {}, HAND-AGY-1: { runtime: agy }, HAND-CC-1: { runtime: claude } }
spaces:
  OP: { coordinator: OP, seats: [TC] }
  JUD: { coordinator: JUD }
  HND: { seats: [HAND-01, HAND-02, HAND-AGY-1, HAND-CC-1] }
`;
    const found = lintFederationDrift(base(yaml));
    expect(found.map(f => `${f.level}:${f.code}`)).toEqual(['warning:hand-in-static']);
    expect(found[0]!.message).toBe('seats: 4 hand seat(s) (HAND-01 · HAND-02 · HAND-AGY-1 …) are in the static section — move them to dynamic.hands (owner GUARDIAN · source hand-pool) · up reopens them every run');
  });

  test('a seat-roles coordinator missing from the declaration is an error (els seat would guess its space)', () => {
    const i = base();
    expect(codes({ ...i, seatRoles: { ...i.seatRoles, exact: [...i.seatRoles.exact, { seat: 'UX', kind: 'coordinator' }, { seat: 'MVP-B', kind: 'hand' }] } }))
      .toEqual(['error:seat-roles-undeclared', 'warning:seat-roles-undeclared']);
  });
});
