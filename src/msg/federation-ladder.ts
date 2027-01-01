import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { canonicalMessageAddress } from './msg-address.js';

const HAND_CEO = 'CEO';

// ── federation ladder ─────────────────────────────────────────────────────────────────────────

export interface FederationSpace { readonly coordinator?: string | null; readonly seats: readonly string[] }
export interface FederationLadder {
  readonly hq: string;
  /** hand → its space coordinator · coordinator → HQ · HQ → CEO · unknown seat → HQ. */
  parentOf(seat: string): string;
  /** 0 = CEO · 1 = HQ · 2 = space coordinator · 3 = hand (for ordering the board). */
  depthOf(seat: string): number;
}

export const canon = (seat: string): string => { try { return canonicalMessageAddress(seat); } catch { return seat.trim().toUpperCase(); } };

/** HAND-TAB-ONE-CONTRACT ⓐ — the seat contract's declarations (graphs/policies/seat-roles.yaml via kit/seat-area/contract.ts
 *  declaredSeatsOf): a declared coordinator is one whatever els workspace its pane sits in, and a declared `scope` is a hand's
 *  coordinator whatever workspace its pane sits in. Declarations win over the journal (where a pane happens to be). */
export interface DeclaredSeats {
  coordinator(seat: string): boolean;
  /** The declared coordinator of a hand (never the seat itself) · undefined = not declared. */
  scopeOf(seat: string): string | undefined;
}

/** Pure: the ladder from a declared HQ coordinator and the spaces (coordinator ⊕ member seats) ⊕ the seat contract. */
export function buildFederationLadder(input: { readonly hq?: string | null; readonly spaces: readonly FederationSpace[]; readonly declared?: DeclaredSeats }): FederationLadder {
  const hq = canon(input.hq?.trim() ? input.hq : 'OP');
  const coordinators = new Set<string>();
  const memberOf = new Map<string, string>();
  for (const space of input.spaces) {
    const coordinator = space.coordinator?.trim() ? canon(space.coordinator) : null;
    if (!coordinator) continue;
    coordinators.add(coordinator);
    for (const raw of space.seats) {
      const seat = canon(raw);
      if (seat !== coordinator && !memberOf.has(seat)) memberOf.set(seat, coordinator);
    }
  }
  const declaredCoordinator = (seat: string): boolean => { try { return input.declared?.coordinator(seat) === true; } catch { return false; } };
  const declaredScope = (seat: string): string | undefined => { try { const s = input.declared?.scopeOf(seat); return s ? canon(s) : undefined; } catch { return undefined; } };
  const isCoordinator = (seat: string): boolean => coordinators.has(seat) || declaredCoordinator(seat);
  const parentOf = (raw: string): string => {
    const seat = canon(raw);
    if (seat === HAND_CEO) return HAND_CEO;
    if (seat === hq) return HAND_CEO;
    if (isCoordinator(seat)) return hq;
    const declared = declaredScope(seat);
    if (declared && declared !== seat) return declared;
    return memberOf.get(seat) ?? hq;
  };
  const depthOf = (raw: string): number => {
    const seat = canon(raw);
    if (seat === HAND_CEO) return 0;
    if (seat === hq) return 1;
    return isCoordinator(seat) ? 2 : 3;
  };
  return { hq, parentOf, depthOf };
}

interface JournalLike {
  readonly hqCoordinatorSeat?: string;
  readonly workspaces?: readonly { readonly id?: string; readonly coordinatorSeat?: string }[];
  readonly tabs?: readonly { readonly id?: string; readonly workspaceId?: string }[];
  readonly panes?: readonly { readonly tabId?: string; readonly cwd?: string; readonly seatIdentity?: string }[];
}

const seatOfCwd = (cwd: string | undefined): string | null => {
  if (!cwd) return null;
  const i = cwd.lastIndexOf('/seats/');
  if (i < 0) return null;
  const seat = cwd.slice(i + '/seats/'.length).split('/')[0] ?? '';
  return seat.length > 0 ? seat : null;
};

/** Pure: the spaces of an els journal (workspace coordinator ⊕ the seats of its panes). */
export function spacesOfElsJournal(journal: JournalLike): { hq?: string; spaces: FederationSpace[] } {
  const wsOfTab = new Map<string, string>();
  for (const tab of journal.tabs ?? []) if (tab.id && tab.workspaceId) wsOfTab.set(tab.id, tab.workspaceId);
  const seatsOf = new Map<string, string[]>();
  for (const pane of journal.panes ?? []) {
    const ws = pane.tabId ? wsOfTab.get(pane.tabId) : undefined;
    const seat = pane.seatIdentity ?? seatOfCwd(pane.cwd);
    if (!ws || !seat) continue;
    const list = seatsOf.get(ws) ?? [];
    list.push(seat);
    seatsOf.set(ws, list);
  }
  const spaces = (journal.workspaces ?? []).filter((ws) => ws.coordinatorSeat)
    .map((ws) => ({ coordinator: ws.coordinatorSeat!, seats: seatsOf.get(ws.id ?? '') ?? [] }));
  return { ...(journal.hqCoordinatorSeat ? { hq: journal.hqCoordinatorSeat } : {}), spaces };
}

/** The live seat-contract declarations (seat-roles.yaml) · unreadable = none (the workspace ladder alone). */
function liveDeclaredSeats(): DeclaredSeats | undefined {
  try {
    const sa = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
    const roles = sa.liveSeatRoles();
    return roles.source === 'yaml' ? sa.declaredSeatsOf(roles.policy) : undefined;
  } catch { return undefined; }
}

/**
 * The live ladder — ONE coordinator definition (HAND-TAB-ONE-CONTRACT ⓐ): the els journal (`<state>/els/journal.json` — the
 * running federation) ⊕ the workspace declaration (federation.yaml) ⊕ the org map ⊕ the seat contract (seat-roles.yaml:
 * kind coordinator · scope). Unreadable sources contribute nothing; with no declared HQ the root is OP.
 */
export function loadFederationLadder(deps: { journalPath?: string; cwd?: string; home?: string } = {}): FederationLadder {
  const ws = workspaceLadderInputs(deps);
  const declared = liveDeclaredSeats();
  return buildFederationLadder({ ...ws, ...(declared ? { declared } : {}) });
}

function workspaceLadderInputs(deps: { journalPath?: string; cwd?: string; home?: string }): { hq?: string; spaces: FederationSpace[] } {
  const spaces: FederationSpace[] = [];
  let hq: string | undefined;
  try {
    let path = deps.journalPath;
    if (!path) {
      const { elsJournalPath } = require('../els/journal.js') as typeof import('../els/journal.js');
      path = elsJournalPath();
    }
    if (existsSync(path)) {
      const fromJournal = spacesOfElsJournal(JSON.parse(readFileSync(path, 'utf8')) as JournalLike);
      spaces.push(...fromJournal.spaces);
      hq = fromJournal.hq;
    }
  } catch { /* an unreadable journal declares nothing */ }
  try {
    const { dynamicHandSeatIds, readWorkspaceFile } = require('../els/workspace-config.js') as typeof import('../els/workspace-config.js');
    const decl = readWorkspaceFile(deps.cwd ?? process.cwd(), deps.home ?? homedir());
    if (decl.path && decl.config) {
      hq ??= decl.config.hq?.coordinator;
      for (const space of Object.values(decl.config.spaces)) spaces.push({ coordinator: space.coordinator, seats: space.seats });
      // FED-DYNAMIC-HANDS-SEAT-LOOKUP: snapshot hands inherit the coordinator of `dynamic.hands.space` when declared.
      const dynSpace = decl.config.dynamic?.hands?.space;
      const dynCoord = dynSpace ? decl.config.spaces[dynSpace]?.coordinator : undefined;
      const dynSeats = dynamicHandSeatIds(decl.config);
      if (dynCoord && dynSeats.length) spaces.push({ coordinator: dynCoord, seats: dynSeats });
    }
  } catch { /* an unreadable declaration declares nothing */ }
  try {
    // Org map (src/org/org-map.ts): an explicitly declared escalation-parent wins; declared advisors/stewards hang under
    // their space leader. Undeclared org = today's ladder unchanged.
    const orgMod = require('../org/org-map.js') as typeof import('../org/org-map.js');
    const orgDeps = { cwd: deps.cwd ?? process.cwd(), home: deps.home ?? homedir() };
    const declaredHq = orgMod.orgDutyDeclared('escalation-parent', orgDeps);
    if (declaredHq) hq = declaredHq;
    const loaded = orgMod.loadOrgMap(orgDeps);
    if (loaded.declared) for (const sp of Object.values(loaded.org.spaces)) {
      const under = [sp.advisor, sp.steward].filter((s): s is string => Boolean(s));
      if (under.length) spaces.push({ coordinator: sp.leader, seats: under });
    }
  } catch { /* an unreadable org map changes nothing */ }
  return { ...(hq ? { hq } : {}), spaces };
}

/** Capacity decisions cannot use the fail-soft ladder: missing or invalid inputs mean unknown. */
export function loadFederationLadderStrict(deps: { journalPath?: string; cwd?: string; home?: string } = {}): FederationLadder | null {
  try {
    const path = deps.journalPath ?? (require('../els/journal.js') as typeof import('../els/journal.js')).elsJournalPath();
    const journal = JSON.parse(readFileSync(path, 'utf8')) as JournalLike;
    if (!journal || typeof journal !== 'object' || !Array.isArray(journal.workspaces) || !Array.isArray(journal.tabs) || !Array.isArray(journal.panes)) return null;
    const cwd = deps.cwd ?? process.cwd();
    const home = deps.home ?? homedir();
    const { dynamicHandSeatIds, readWorkspaceFile } = require('../els/workspace-config.js') as typeof import('../els/workspace-config.js');
    const workspace = readWorkspaceFile(cwd, home);
    if (!workspace.path || !workspace.config || workspace.errors.length) return null;
    const orgMod = require('../org/org-map.js') as typeof import('../org/org-map.js');
    const org = orgMod.loadOrgMap({ cwd, home });
    if (org.errors.length) return null;
    const fromJournal = spacesOfElsJournal(journal);
    const spaces: FederationSpace[] = [...fromJournal.spaces];
    for (const space of Object.values(workspace.config.spaces)) spaces.push({ coordinator: space.coordinator, seats: space.seats });
    const dynSpace = workspace.config.dynamic?.hands?.space;
    const dynCoord = dynSpace ? workspace.config.spaces[dynSpace]?.coordinator : undefined;
    const dynSeats = dynamicHandSeatIds(workspace.config);
    if (dynCoord && dynSeats.length) spaces.push({ coordinator: dynCoord, seats: dynSeats });
    if (org.declared) for (const space of Object.values(org.org.spaces)) {
      const seats = [space.advisor, space.steward].filter((s): s is string => Boolean(s));
      if (seats.length) spaces.push({ coordinator: space.leader, seats });
    }
    const hq = orgMod.orgDutyDeclared('escalation-parent', { cwd, home }) ?? fromJournal.hq ?? workspace.config.hq?.coordinator;
    const declared = liveDeclaredSeats();
    return buildFederationLadder({ hq, spaces, ...(declared ? { declared } : {}) });
  } catch { return null; }
}

/** seat → its federation.yaml `role` (upper-case seat ids). Unreadable declaration = {} (prefix rules still apply). */
export function loadDeclaredSeatRoles(deps: { cwd?: string; home?: string } = {}): Record<string, string> {
  try {
    const { readWorkspaceFile } = require('../els/workspace-config.js') as typeof import('../els/workspace-config.js');
    const decl = readWorkspaceFile(deps.cwd ?? process.cwd(), deps.home ?? homedir());
    const out: Record<string, string> = {};
    for (const seat of Object.values(decl.config?.seats ?? {}) as { id: string; role?: string }[]) if (seat.role) out[seat.id.toUpperCase()] = seat.role;
    return out;
  } catch { return {}; }
}
