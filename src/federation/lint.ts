// FEDERATION-ONE-SHOT-UP ④ — drift lint: federation.yaml (the one declaration) against the readers that still hold their own
// copy of the organization — org-map (seats · duties) · seat-roles.yaml (hand pool space · coordinator seats) · mail-door
// addresses.yaml (dead addresses) · graphs/loop-agents (loop ids · addresses). Pure: the CLI gathers the inputs.
// S (대표 11-30 16:0x): the 11-30 reorganization (OP space = OP·BRD·TC·MK·UX·ADMIN · HND = hands · JUD · SUP) never reached
// ~/.elanous/federation.yaml (6 lines from 11-26), so a reboot reopened tabs in the old seat-roles home spaces. A: every org
// change that is not in the declaration is an error here; `eln org` changes and the org-change kit call this lint.
import { isDynamicHandId, type WorkspaceConfig } from '../els/workspace-config.js';
import type { OrgMap } from '../org/org-map.js';

export interface LintInput {
  readonly config: WorkspaceConfig;
  readonly org: OrgMap;
  /** org roles held by loop agents (org-map LOOP_AGENT_ROLES) ⊕ the CEO proxy — they are not seat tabs. */
  readonly nonTabRoles: readonly string[];
  /** seat-roles.yaml: exact seat keys (globs excluded) ⊕ the hand pool space ⊕ the hand name prefix. */
  readonly seatRoles: { readonly exact: readonly { readonly seat: string; readonly kind: string }[]; readonly handsHome?: string; readonly handPrefix?: string };
  /** addresses.yaml rows nobody answers (answer: none) or forwarded elsewhere. */
  readonly deadAddresses: readonly string[];
  /** graphs/loop-agents: id → address ⊕ old voices. */
  readonly loopAgents: readonly { readonly id: string; readonly address: string; readonly voices?: readonly string[] }[];
}
export interface LintFinding { readonly level: 'error' | 'warning'; readonly code: string; readonly message: string }

export function lintRemoteHostInventory(config: WorkspaceConfig, selfHost: string, registry: import('../els/hosts.js').HostRegistry, perPeer = false): LintFinding[] {
  const self = selfHost.trim().toLowerCase();
  const expected = Object.entries(config.hosts).filter(([name, host]) => name.toLowerCase() !== self && host.ssh.toLowerCase() !== self).map(([name]) => name.toLowerCase()).sort();
  const actual = registry.hosts.map(host => host.name.toLowerCase()).sort();
  const problems = [registry.problem, ...registry.rejected].filter(Boolean);
  // A transaction compares individual deviations. Fixing one peer must not turn the
  // remaining, unrelated drift into a new error just because the summary changed.
  if (perPeer) return [
    ...problems, ...expected.filter(h => !actual.includes(h)).map(h => 'missing ' + h),
    ...actual.filter(h => !expected.includes(h)).map(h => 'unexpected ' + h),
  ].map(issue => ({ level: 'error', code: 'remote-host-inventory', message: 'els inventory: ' + issue }));
  if (problems.length || JSON.stringify(expected) !== JSON.stringify(actual)) return [{ level: 'error', code: 'remote-host-inventory', message: `els hosts.json differs from federation.yaml: expected [${expected.join(', ')}], actual [${actual.join(', ')}]${problems.length ? `; ${problems.join('; ')}` : ''}` }];
  return [];
}

export function lintFederationDrift(i: LintInput): LintFinding[] {
  const out: LintFinding[] = [];
  const err = (code: string, message: string) => out.push({ level: 'error', code, message });
  const warn = (code: string, message: string) => out.push({ level: 'warning', code, message });
  const up = (s: string) => s.trim().toUpperCase();
  const seats = new Set(Object.keys(i.config.seats).map(up));
  const loops = i.config.loops ?? {};
  const agents = new Map(i.loopAgents.map(a => [a.id, a]));
  const loopNames = new Map<string, string>();
  for (const a of i.loopAgents) for (const n of [a.id, a.address, ...(a.voices ?? [])]) loopNames.set(up(n), a.id);
  const declaredLoopNames = new Set(Object.keys(loops).flatMap(id => { const a = agents.get(id); return a ? [up(id), up(a.address), ...(a.voices ?? []).map(up)] : [up(id)]; }));
  const spaceOf = (seat: string) => Object.entries(i.config.spaces).find(([, s]) => s.seats.some(x => up(x) === up(seat)))?.[0];
  // loops must be real agents · a seat must not shadow a loop · a seat must not be a dead address
  for (const id of Object.keys(loops)) if (!agents.has(id)) err('unknown-loop', `loops.${id}: no graphs/loop-agents/${id}`);
  for (const id of seats) {
    const agent = loopNames.get(id);
    if (agent) err('seat-is-loop', `seats.${id}: ${id} is loop agent ${agent} — declare it under loops: (a loop has no seat tab)`);
    if (i.deadAddresses.map(up).includes(id)) err('dead-address-seat', `seats.${id}: addresses.yaml says nobody answers ${id} (answer: none / forward) — not a seat`);
  }
  // org-map: every duty holder and every tab-role seat is declared (seat or loop)
  const known = (s: string) => seats.has(up(s)) || declaredLoopNames.has(up(s));
  for (const [duty, holder] of Object.entries(i.org.duties)) if (!known(holder)) err('org-duty-undeclared', `org duty ${duty} → ${holder}: ${holder} is neither a seat nor a loop in federation.yaml`);
  for (const [seat, { role }] of Object.entries(i.org.seats)) {
    if (i.nonTabRoles.includes(role)) { if (role !== 'proxy' && !declaredLoopNames.has(up(seat))) warn('org-loop-undeclared', `org seat ${seat} (${role}) is held by a loop agent but no loops: entry names it`); continue; }
    if (!known(seat)) err('org-seat-undeclared', `org seat ${seat} (${role}) is not in federation.yaml seats — remove it from org (org.seats.${seat}: null) or declare it`);
  }
  // seat-roles: hands live in the hand pool space · named coordinators / exact seats are declared (else `els seat` guesses a space)
  const hand = i.seatRoles.handPrefix ? new RegExp(`^${i.seatRoles.handPrefix}-\\d+$`) : null;
  if (hand && i.seatRoles.handsHome) for (const id of seats) {
    if (!hand.test(id)) continue;
    const sp = spaceOf(id);
    if (sp && sp !== i.seatRoles.handsHome) err('hand-outside-pool', `seat ${id} is in space ${sp} — seat-roles.yaml hands.home_workspace is ${i.seatRoles.handsHome}`);
  }
  if (i.seatRoles.handsHome && hand && [...seats].some(s => hand.test(s)) && !i.config.spaces[i.seatRoles.handsHome]) err('hand-pool-space-missing', `seat-roles.yaml hands.home_workspace ${i.seatRoles.handsHome} is not a federation.yaml space`);
  // FEDERATION-DYNAMIC-HANDS (대표 12-01 22:0x): hand tabs are the guardian's hand pool — a HAND-* under seats: is revived by every up
  const handGlobs = i.config.dynamic?.hands?.match ?? (i.seatRoles.handPrefix ? [`${i.seatRoles.handPrefix}-*`] : ['HAND-*']);
  const staticHands = Object.keys(i.config.seats).filter(id => isDynamicHandId(id, handGlobs)).sort();
  if (staticHands.length) warn('hand-in-static', `seats: ${staticHands.length} hand seat(s) (${staticHands.slice(0, 3).join(' · ')}${staticHands.length > 3 ? ' …' : ''}) are in the static section — move them to dynamic.hands (owner GUARDIAN · source hand-pool)${i.config.dynamic?.hands ? ' · up skips them already' : ' · up reopens them every run'}`);
  for (const { seat, kind } of i.seatRoles.exact) {
    if (known(seat)) continue;
    (kind === 'coordinator' ? err : warn)('seat-roles-undeclared', `seat-roles.yaml seats.${seat} (${kind}) is not in federation.yaml — \`els seat ${seat}\` would guess its space`);
  }
  return out;
}
