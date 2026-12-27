// FEDERATION-ONE-SHOT-UP (대표 11-30 16:0x «원래 구조들을 federation.yaml 설정 한방으로 살아날 수 있게») — the pure planner.
// federation.yaml (src/els/workspace-config.ts) is the ONE declaration; this file turns it ⊕ the observed world into steps.
// Three restore units (대표 16:1x «루프 에이전트가 많이 포함되면서 방식이 달라져야»), in this order:
//   ① services  — resident launchd agents (els server · post office · nexus · train manager): exist ⊕ answer (checked, never started here)
//   ② loop bodies — a loop agent's body is its trigger registration ⊕ the tick driver ⊕ its state home; a dead body (not registered ·
//                   retired) is registered again · its view tab is a side part (opened / moved to the declared space)
//   ③ seat tabs — PTY seats (eln · codex · claude) opened in their declared space: OP → space coordinators → the rest (hands last)
// Idempotent: a live seat is never touched except a move to its declared space; exited rows are closed only when a live one replaces
// them. A seat whose id is a loop's id or address is a loop (loop wins · its old tab rows are closed, never reopened).
// Empty spaces that nothing declares are closed last (대표 16:1x «빈 공간 정리도 up 의 일»).
// FEDERATION-DYNAMIC-HANDS (대표 12-01 22:0x): `dynamic.hands` is the guardian's hand pool — up opens / closes none of it (a static
// HAND-* seat under it is skipped too · lint warns), it only reports the live count · a `tab: false` seat is a role declaration (no tab).
import { isDynamicHandId, type SeatConfig, type WorkspaceConfig } from '../els/workspace-config.js';

export interface ObservedPane {
  readonly host: string; readonly workspace: string; readonly workspaceId?: string; readonly tab: string; readonly pane: string;
  readonly seat?: string | null; readonly state: string; readonly command?: readonly string[] | null; readonly title?: string;
}
export interface ObservedLoop {
  /** The trigger row exists and is live (stage ≠ retired). */
  readonly registered: boolean;
  /** alive · stalled · never · off · unknown (src/loop-agent/v3/loop-view.ts loopLiveness). */
  readonly state: string;
  readonly ageMin: number | null;
  /** identity.address (COS for steward-mail) and old voices — a seat with one of these names is this loop. */
  readonly names: readonly string[];
}
export interface Observed {
  /** The els name of this host (els ls hosts[reach=local]). */
  readonly localHost: string;
  readonly services: Readonly<Record<string, { readonly up: boolean; readonly detail?: string }>>;
  /** The crontab entry that ticks every trigger (`elanous-loop=graph-trigger-tick` or any matching `loop trigger tick`) — no driver = every loop body is dead. */
  readonly tickDriver: boolean;
  readonly tickDriverLine?: string;
  readonly loops: Readonly<Record<string, ObservedLoop>>;
  readonly workspaces: readonly { readonly id: string; readonly name: string; readonly host?: string }[];
  readonly panes: readonly ObservedPane[];
}
export interface UpPolicy {
  /** els spaces up never closes even when empty (the overlay popup space …). */
  readonly keepSpaces: readonly string[];
  /** HQ-SEAT-REOPEN-LAZY (0.4.3 P2): during full HQ promotion, open coordinators & loops immediately and defer hand tabs until assignment. */
  readonly lazyHands?: boolean;
  /** Hand seat IDs explicitly assigned work right now (opened eagerly even when `lazyHands` is true). */
  readonly eagerSeats?: readonly string[];
  /** DR-FED-UP-PARTIAL-SCOPE (0.4.28): partial DR promotion active — do not open seats/loop views without OP full approval. */
  readonly partialPromotion?: boolean;
  /** OP approval marker present — allows full promotion (still refuses slots alive on formerPrimaryHost). */
  readonly fullPromotionApproved?: boolean;
  /** Former primary HQ host name — live seats/loop views on this host are refused from reopening. */
  readonly formerPrimaryHost?: string;
}

export type UpStep =
  | { readonly kind: 'service'; readonly name: string; readonly action: 'ok' | 'down'; readonly detail?: string }
  | { readonly kind: 'tick-driver'; readonly action: 'ok' | 'missing'; readonly line?: string }
  | { readonly kind: 'loop-body'; readonly agent: string; readonly action: 'ok' | 'register' | 'stalled' | 'off' | 'unknown'; readonly detail?: string }
  | { readonly kind: 'loop-view'; readonly agent: string; readonly space: string; readonly action: 'ok' | 'open' | 'move' | 'partial-skip' | 'refused'; readonly tab?: string; readonly close: readonly string[]; readonly reason?: string; readonly liveOnHost?: string }
  | { readonly kind: 'seat'; readonly seat: string; readonly space: string; readonly host: string; readonly runtime: string; readonly command: readonly string[]; readonly cwd: string;
      readonly action: 'ok' | 'open' | 'reopen' | 'defer' | 'move' | 'remote-misplaced' | 'duplicate' | 'role-only' | 'dynamic' | 'partial-skip' | 'refused'; readonly tab?: string; readonly close: readonly string[]; readonly reason?: string; readonly liveOnHost?: string }
  | { readonly kind: 'dynamic-hands'; readonly owner: string; readonly source: string; readonly space?: string; readonly local: number; readonly remote: number; readonly exited: number }
  | { readonly kind: 'loop-shadow'; readonly seat: string; readonly agent: string; readonly close: readonly string[]; readonly live: readonly string[] }
  | { readonly kind: 'space'; readonly name: string; readonly id: string; readonly action: 'close-empty' };

const up = (s: string) => s.trim().toUpperCase();
const live = (p: ObservedPane) => p.state !== 'exited';

/** The agent id a pane runs `… loop view <id>` for (mirrors loop-view.ts loopViewPaneAgent — kept pure here). */
export function viewAgentOf(command: readonly string[] | null | undefined): string | undefined {
  if (!command) return undefined;
  for (let k = 0; k + 2 < command.length; k++) if (command[k] === 'loop' && command[k + 1] === 'view' && command[k + 2] && !command[k + 2]!.startsWith('-')) return command[k + 2];
  return undefined;
}

/** The launch command a declared seat runs (eln provider/model · codex -p profile · claude). */
export function seatCommand(seat: Pick<SeatConfig, 'runtime' | 'provider' | 'model' | 'profile'>): string[] {
  if (seat.runtime === 'eln') return ['eln', ...(seat.provider ? ['--provider', seat.provider] : []), ...(seat.model ? ['--model', seat.model] : [])];
  if (seat.runtime === 'codex') return ['codex', ...(seat.profile ? ['-p', seat.profile] : [])];
  if (seat.runtime === 'claude') return ['claude', ...(seat.model ? ['--model', seat.model] : [])];
  return [seat.runtime];
}

/** OP (hq / escalation parent) → space coordinators → local seats → remote seats; ties by id. */
export function seatOrder(config: WorkspaceConfig, hqSeat = 'OP'): string[] {
  const coordinators = new Set(Object.values(config.spaces).map(s => s.coordinator).filter(Boolean));
  const hq = config.hq?.coordinator ?? hqSeat;
  const rank = (id: string) => (id === hq ? 0 : coordinators.has(id) ? 1 : config.seats[id]!.host === 'local' ? 2 : 3);
  return Object.keys(config.seats).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** Identify hand-pool seats that can be deferred until assignment during HQ promotion (`lazyHands: true`). */
export function isHandPoolSeat(config: WorkspaceConfig, seatId: string, space?: string): boolean {
  const hq = up(config.hq?.coordinator ?? 'OP');
  const idUp = up(seatId);
  if (idUp === hq) return false;
  const coordinators = new Set(Object.values(config.spaces).map((s) => up(s.coordinator)).filter(Boolean));
  if (coordinators.has(idUp)) return false;
  const seat = config.seats[seatId];
  if (!seat) return false;
  if (seat.role?.toLowerCase() === 'hand') return true;
  if (/^HAND-/i.test(seatId)) return true;
  if (space && up(space) === 'HND') return true;
  return false;
}

export function planFederationUp(config: WorkspaceConfig, seen: Observed, policy: UpPolicy = { keepSpaces: [] }): UpStep[] {
  const steps: UpStep[] = [];
  const partialActive = policy.partialPromotion === true && policy.fullPromotionApproved !== true;
  const formerHost = policy.formerPrimaryHost?.trim() || undefined;
  // ① services
  for (const [name, svc] of Object.entries(config.services ?? {})) {
    const s = seen.services[name];
    steps.push({ kind: 'service', name, action: s?.up ? 'ok' : 'down', ...(s?.detail ? { detail: s.detail } : { detail: svc.launchd }) });
  }
  const loops = config.loops ?? {};
  if (Object.keys(loops).length) steps.push({ kind: 'tick-driver', action: seen.tickDriver ? 'ok' : 'missing', ...(seen.tickDriverLine ? { line: seen.tickDriverLine } : {}) });
  // ② loop bodies, then their view tabs
  const spaceOf = (p: ObservedPane) => p.workspace;
  const movedOut = new Set<string>(); const closing = new Set<string>(); const opening = new Set<string>();
  for (const [agent, decl] of Object.entries(loops)) {
    const o = seen.loops[agent];
    const action: 'ok' | 'register' | 'stalled' | 'off' | 'unknown' = !o ? 'unknown' : !o.registered ? 'register' : o.state === 'stalled' ? 'stalled' : o.state === 'off' ? 'off' : 'ok';
    steps.push({ kind: 'loop-body', agent, action, ...(o ? { detail: `${o.state}${o.ageMin === null ? '' : ` · last tick ${o.ageMin}m`}` } : { detail: 'not in graphs/loop-agents' }) });
    const views = seen.panes.filter(p => p.host === seen.localHost && viewAgentOf(p.command) === agent);
    const alive = views.filter(live);
    const keep = alive.find(p => spaceOf(p) === decl.space) ?? alive[0];
    const close = views.filter(p => p !== keep).map(p => p.pane);
    const formerView = seen.panes.find(p => live(p) && viewAgentOf(p.command) === agent && (formerHost ? p.host === formerHost : (partialActive && p.host !== seen.localHost)));
    if (!keep) {
      if (formerView) {
        steps.push({ kind: 'loop-view', agent, space: decl.space, action: 'refused', liveOnHost: formerView.host, reason: `alive on former primary ${formerView.host}`, close: [] });
      } else if (partialActive) {
        steps.push({ kind: 'loop-view', agent, space: decl.space, action: 'partial-skip', reason: 'partial promotion scope (OP approval required)', close: [] });
      } else {
        close.forEach(p => closing.add(p));
        steps.push({ kind: 'loop-view', agent, space: decl.space, action: 'open', close });
        opening.add(decl.space);
      }
    } else if (spaceOf(keep) !== decl.space) {
      if (partialActive) {
        steps.push({ kind: 'loop-view', agent, space: decl.space, action: 'partial-skip', tab: keep.tab, reason: 'partial promotion scope (OP approval required)', close: [] });
      } else {
        close.forEach(p => closing.add(p));
        steps.push({ kind: 'loop-view', agent, space: decl.space, action: 'move', tab: keep.tab, close });
        movedOut.add(keep.pane);
        opening.add(decl.space);
      }
    } else {
      close.forEach(p => closing.add(p));
      steps.push({ kind: 'loop-view', agent, space: decl.space, action: 'ok', tab: keep.tab, close });
    }
  }
  // ③ seat tabs — a seat named like a loop is that loop (loop wins)
  const loopByName = new Map<string, string>();
  for (const agent of Object.keys(loops)) { loopByName.set(up(agent), agent); for (const n of seen.loops[agent]?.names ?? []) loopByName.set(up(n), agent); }
  const seatPanes = (id: string) => seen.panes.filter(p => p.seat && up(p.seat) === up(id) && viewAgentOf(p.command) === undefined);
  // old seat-tab rows of a loop (COS · HAND-STEWARD were tabs before they became loops): exited ones close, live ones are reported
  const shadowed = new Set<string>();
  for (const agent of Object.keys(loops)) {
    const rows = seen.panes.filter(p => p.seat && loopByName.get(up(p.seat)) === agent && viewAgentOf(p.command) === undefined);
    if (!rows.length) continue;
    const close = rows.filter(p => !live(p)).map(p => p.pane); close.forEach(p => closing.add(p));
    steps.push({ kind: 'loop-shadow', seat: rows[0]!.seat!, agent, close, live: rows.filter(live).map(p => p.pane) });
    shadowed.add(agent);
  }
  const hands = config.dynamic?.hands;
  for (const id of seatOrder(config)) {
    const seat = config.seats[id]!;
    const space = Object.entries(config.spaces).find(([, s]) => s.seats.includes(id))?.[0];
    if (!space) continue; // unplaced = a warning of the parser; nothing to open
    const agent = loopByName.get(up(id));
    const rows = seatPanes(id);
    if (agent) {
      if (!shadowed.has(agent)) steps.push({ kind: 'loop-shadow', seat: id, agent, close: [], live: [] });
      continue;
    }
    const host = seat.host === 'local' ? seen.localHost : seat.host;
    const mine = rows.filter(p => p.host === host);
    const alive = mine.filter(live);
    const base = { kind: 'seat' as const, seat: id, space, host: seat.host, runtime: seat.runtime, command: seatCommand(seat), cwd: seat.cwd };
    if (seat.tab === false) { steps.push({ ...base, action: 'role-only', close: [] }); continue; }
    if (hands && isDynamicHandId(id, hands.match)) { steps.push({ ...base, action: 'dynamic', close: [] }); continue; }
    if (alive.length > 1) { steps.push({ ...base, action: 'duplicate', close: [] }); alive.forEach(p => movedOut.add(p.pane)); continue; }
    const exited = mine.filter(p => !live(p)).map(p => p.pane);
    exited.forEach(p => closing.add(p));
    const one = alive[0];
    if (!one) {
      const liveElsewhere = rows.find(p => live(p) && p.host !== host && (formerHost ? p.host === formerHost : partialActive));
      if (liveElsewhere) {
        steps.push({ ...base, action: 'refused', liveOnHost: liveElsewhere.host, reason: `alive on former primary ${liveElsewhere.host}`, close: [] });
        continue;
      }
      if (partialActive) {
        steps.push({ ...base, action: 'partial-skip', reason: 'partial promotion scope (OP approval required)', close: [] });
        continue;
      }
      const eagerSet = new Set((policy.eagerSeats ?? []).map(up));
      const deferHand = policy.lazyHands === true && isHandPoolSeat(config, id, space) && !eagerSet.has(up(id));
      if (deferHand) {
        steps.push({ ...base, action: 'defer', close: exited });
        continue;
      }
      steps.push({ ...base, action: exited.length ? 'reopen' : 'open', close: exited });
      opening.add(space);
      continue;
    }
    if (spaceOf(one) === space) { steps.push({ ...base, action: 'ok', tab: one.tab, close: exited }); continue; }
    if (seat.host !== 'local') { steps.push({ ...base, action: 'remote-misplaced', tab: one.tab, close: exited }); continue; }
    steps.push({ ...base, action: 'move', tab: one.tab, close: exited }); movedOut.add(one.pane); opening.add(space);
  }
  // ③b the hand pool (dynamic): observe only — the guardian's hand-pool graph opens and closes these tabs
  if (hands) {
    const rows = seen.panes.filter(p => p.seat && isDynamicHandId(p.seat, hands.match) && viewAgentOf(p.command) === undefined);
    const alive = rows.filter(live);
    steps.push({ kind: 'dynamic-hands', owner: hands.owner, source: hands.source, ...(hands.space ? { space: hands.space } : {}),
      local: alive.filter(p => p.host === seen.localHost).length, remote: alive.filter(p => p.host !== seen.localHost).length, exited: rows.length - alive.length });
  }
  // ④ empty spaces nothing declares (local only): every pane exited, closing or moving out
  const declared = new Set([...Object.keys(config.spaces), ...Object.values(loops).map(l => l.space), ...policy.keepSpaces, ...(hands?.space ? [hands.space] : [])]);
  for (const ws of seen.workspaces) {
    if ((ws.host && ws.host !== 'local' && ws.host !== seen.localHost) || declared.has(ws.name) || opening.has(ws.name)) continue;
    const staying = seen.panes.filter(p => p.host === seen.localHost && (p.workspaceId ? p.workspaceId === ws.id : p.workspace === ws.name) && live(p) && !movedOut.has(p.pane) && !closing.has(p.pane));
    if (staying.length === 0) steps.push({ kind: 'space', name: ws.name, id: ws.id, action: 'close-empty' });
  }
  return steps;
}

/** One human line per step: `=` nothing to do · `+` open · `↻` register · `~` move · `-` close · `!` needs a person. */
export function stepLine(s: UpStep): string {
  const closes = (c: readonly string[]) => (c.length ? ` · close ${c.length} exited` : '');
  switch (s.kind) {
    case 'service': return s.action === 'ok' ? `= service ${s.name} up` : `! service ${s.name} down (${s.detail ?? ''}) — launchctl kickstart -k gui/$UID/${s.detail ?? s.name}`;
    case 'tick-driver': return s.action === 'ok'
      ? (s.line ? `= loop tick driver (${s.line}) present` : '= loop tick driver (crontab graph-trigger-tick) present')
      : '! loop tick driver missing — every loop body is dead · eln loop trigger install --yes';
    case 'loop-body': return s.action === 'register' ? `↻ register loop ${s.agent} (${s.detail ?? 'dead body'})`
      : s.action === 'ok' ? `= loop ${s.agent} ${s.detail ?? ''}` : `! loop ${s.agent} ${s.action} (${s.detail ?? ''})`;
    case 'loop-view': return s.action === 'open' ? `+ open loop view ${s.agent} in ${s.space}${closes(s.close)}`
      : s.action === 'move' ? `~ move loop view ${s.agent} → ${s.space}${closes(s.close)}`
      : s.action === 'refused' ? `! refused loop view ${s.agent} in ${s.space} — ${s.reason ?? `alive on former primary ${s.liveOnHost ?? 'unknown'}`}`
      : s.action === 'partial-skip' ? `· skip loop view ${s.agent} in ${s.space} — ${s.reason ?? 'partial promotion scope (OP approval required)'}`
      : `= loop view ${s.agent} in ${s.space}${closes(s.close)}`;
    case 'loop-shadow': return `- ${s.seat} is loop ${s.agent} — no seat tab${closes(s.close)}${s.live.length ? ` · ! ${s.live.length} live old tab(s) left (close by hand)` : ''}`;
    case 'seat': {
      const what = `${s.seat} (${s.runtime} · ${s.host})`;
      if (s.action === 'ok') return `= ok ${s.seat} in ${s.space}${closes(s.close)}`;
      if (s.action === 'open') return `+ open ${what} in ${s.space}`;
      if (s.action === 'reopen') return `+ reopen ${what} in ${s.space}${closes(s.close)}`;
      if (s.action === 'defer') return `· defer ${what} in ${s.space} (open on assignment)${closes(s.close)}`;
      if (s.action === 'move') return `~ move ${s.seat} → ${s.space}${closes(s.close)}`;
      if (s.action === 'role-only') return `= ${s.seat} role only (tab: false) — no tab opened or closed`;
      if (s.action === 'dynamic') return `· ${s.seat} skipped — a hand is dynamic (dynamic.hands) · move it out of seats:`;
      if (s.action === 'duplicate') return `! ${s.seat} has more than one live tab — close one by hand`;
      if (s.action === 'refused') return `! refused ${what} in ${s.space} — ${s.reason ?? `alive on former primary ${s.liveOnHost ?? 'unknown'}`}`;
      if (s.action === 'partial-skip') return `· skip ${what} in ${s.space} — ${s.reason ?? 'partial promotion scope (OP approval required)'}`;
      return `! ${s.seat} on ${s.host} sits outside ${s.space} — remote tabs are not moved`;
    }
    case 'space': return `- close empty space ${s.name}`;
    case 'dynamic-hands': return `· hands = ${s.owner}'s hand pool (${s.source}) — ${s.local + s.remote} live (local ${s.local} · remote ${s.remote}${s.exited ? ` · exited ${s.exited}` : ''})${s.space ? ` in ${s.space}` : ''} · up opens/closes none`;
  }
}

/** Steps that change something (the rest only report). */
export const isChange = (s: UpStep): boolean =>
  (s.kind === 'loop-body' && s.action === 'register') || (s.kind === 'loop-view' && (['open', 'move'].includes(s.action) || s.close.length > 0))
  || (s.kind === 'seat' && (['open', 'reopen', 'move'].includes(s.action) || s.close.length > 0)) || (s.kind === 'loop-shadow' && s.close.length > 0) || s.kind === 'space';
export const needsPerson = (s: UpStep): boolean => stepLine(s).startsWith('!') || (s.kind === 'loop-shadow' && s.live.length > 0);
