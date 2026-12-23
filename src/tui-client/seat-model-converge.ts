// SEAT-MODEL-DESIRED — the seat TUI's side of the world ledger's `model` field (src/seat/seat-model-desired.ts).
// At each turn boundary (turn start · the idle wake from `eln seat model` · boot) the seat reads its desired model,
// applies it through the same session selection `/model` and `/provider use` set (no relaunch · the transcript and the
// child's context stay), and reports what it now runs as observed. Never mid-turn: the turn-start call runs before the
// turn is built, and the wake path is held by the seat-model driver while a turn runs (src/tui/seat-model-port.ts).
// This never marks the seat as human-driven — it is not input, it is the seat converging on its own ledger row.
//
// 세 얼굴: 관측 = world observed row ⊕ `seat.model-desired-applied|refused|reported` log rows ·
//          인지 = the ledger revision this session already applied (per session) · a newer seat directive (DSP claim) wins ·
//          수복과 인계 = cannot run (CLI missing · not signed in · no credential · unknown id) → keep the old model, report
//          observed = old ⊕ note; retry at the next turn boundary, even without a new revision.
//          Every ledger error is swallowed — a turn never fails here.
import type { ReasoningLevel } from '../user-config/types.js';
import { existsSync, rmSync } from 'node:fs';
import { debug } from '../debug/log.js';
import { worldDbPath, WorldStore } from '../nexus/world/store.js';
import { choiceFromLedger, seatModelWriter, writeSeatModelDesired, type SeatModelChoice } from '../seat/seat-model-desired.js';

export interface SeatModelConvergeDeps {
  readonly seat?: string;
  /** World ledger root (default elanousStateRoot — the root `eln world` / `eln seat model` write). */
  readonly stateRoot?: string;
  /** Instance root of the seat directive and the seat /model tier file (default effectiveInstanceRoot). */
  readonly instanceRoot?: string;
  /** Apply a selection to the session (default setSessionProvider). */
  readonly select?: (sessionId: string, selection: { provider: string; model: string; reasoningLevel?: ReasoningLevel }) => void;
  /** What the session runs now (default: the session selection, else the user config). */
  readonly current?: (sessionId: string) => { readonly model?: string; readonly provider?: string };
  /** Why this host cannot run the choice, or null (default: CLI installed ⊕ signed in / provider credential present). */
  readonly preflight?: (choice: SeatModelChoice) => Promise<string | null>;
  readonly now?: () => Date;
}

export type SeatModelConvergeOutcome =
  | { readonly kind: 'none' }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'directive-newer' }
  | { readonly kind: 'applied'; readonly choice: SeatModelChoice; readonly revision: number }
  | { readonly kind: 'refused'; readonly reason: string; readonly revision: number };

/** sessionId → the ledger revision (rev@updatedAt) this session already handled. */
const launchHolds = new Map<string, string>();
const handled = new Map<string, string>();
/** TUI-MODEL-SWITCH-EASY: sessionId → the seat-ledger model that replaced what the session ran (shown once to the person). */
const replacedNotices = new Map<string, string>();

/** The one-line notice for a seat-ledger model that replaced the session's model at a turn boundary (null = none · read once). */
export function takeSeatModelNotice(sessionId: string): string | null {
  const line = replacedNotices.get(sessionId) ?? null;
  replacedNotices.delete(sessionId);
  return line;
}
const revKey = (row: { revision: number; updatedAt: string }): string => `${row.revision}@${row.updatedAt}`;

/** @internal test seam */
export function _resetSeatModelConvergeForTest(): void { launchHolds.clear(); handled.clear(); replacedNotices.clear(); }

function liveSeat(deps: SeatModelConvergeDeps): string | undefined {
  if (deps.seat !== undefined) return deps.seat ? deps.seat.toUpperCase() : undefined;
  try { return (require('../tui/slash/model.js') as typeof import('../tui/slash/model.js')).tuiSeat(); } catch { return undefined; }
}
function stateRootOf(deps: SeatModelConvergeDeps): string {
  return deps.stateRoot ?? (require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js')).elanousStateRoot();
}
function instanceRootOf(deps: SeatModelConvergeDeps): string {
  return deps.instanceRoot ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
}

function defaultSelect(sessionId: string, selection: { provider: string; model: string; reasoningLevel?: ReasoningLevel }): void {
  const sp = require('./session-provider.js') as typeof import('./session-provider.js');
  const parsed = sp.parseSessionProvider(selection.provider, selection.model);
  sp.setSessionProvider(sessionId, selection.reasoningLevel ? { ...parsed, reasoningLevel: selection.reasoningLevel } : parsed);
}

function defaultCurrent(sessionId: string): { model?: string; provider?: string } {
  const sp = require('./session-provider.js') as typeof import('./session-provider.js');
  const { getUserConfig, PROVIDER_DEFAULT_MODEL } = require('../user-config.js') as typeof import('../user-config.js');
  const sel = sp.getSessionProvider(sessionId);
  const provider = sel?.provider ?? getUserConfig().llm.provider;
  const model = sel ? (sel.model ?? PROVIDER_DEFAULT_MODEL[sel.provider]) : getUserConfig().llm.model;
  const acp = (require('../llm/acp-llm/backends.js') as typeof import('../llm/acp-llm/backends.js')).parseAcpModelRef(model);
  return { ...(model ? { model } : {}), provider: acp ? `acp:${acp.backend}` : provider };
}

const PREFLIGHT_MS = 5_000; // not-policy: a detection that hangs must not hold a turn start — unknown = allowed (the turn shows the real error)

async function defaultPreflight(choice: SeatModelChoice): Promise<string | null> {
  const backends = await import('../llm/acp-llm/backends.js');
  const acp = backends.parseAcpModelRef(choice.id);
  if (acp && !backends.acpBackendInstalled(backends.ACP_LLM_BACKENDS[acp.backend])) return `${acp.backend} CLI is not installed on this host`;
  const detect = (await import('../llm/provider-detect.js')).detectProviders().catch(() => []);
  const rows = await Promise.race([detect, new Promise<null>((r) => setTimeout(() => r(null), PREFLIGHT_MS).unref?.())]);
  if (!rows) return null;
  if (acp) {
    const row = rows.find((r) => r.agent?.cli === acp.backend);
    return row?.agent?.loggedIn === false ? `${acp.backend} CLI is not signed in on this host` : null;
  }
  const row = rows.find((r) => r.provider === choice.selection.provider);
  return row && !row.available ? `${choice.selection.provider} has no credential on this host` : null;
}

/** An explicit model choice supersedes the seat's /model tier (a tier would move an ACP ref along its ladder — opus → sonnet). */
function clearTier(sessionId: string, seat: string, deps: SeatModelConvergeDeps): void {
  try {
    (require('../model-tier/session-override.js') as typeof import('../model-tier/session-override.js')).clearSessionTierOverride(sessionId);
    const path = (require('../tui/slash/model.js') as typeof import('../tui/slash/model.js')).seatTierPath(instanceRootOf(deps), seat);
    if (existsSync(path)) { rmSync(path, { force: true }); debug.log('seat', 'seat.model-tier-cleared', { seat, sessionId, why: 'explicit model from the world ledger' }); }
  } catch { /* the tier file is a convenience; the selection still holds */ }
}

function report(store: WorldStore, seat: string, observed: { model?: string; provider?: string }, note?: string): void {
  try {
    store.setObserved(seat, { ...(observed.model ? { model: observed.model } : {}), ...(observed.provider ? { provider: observed.provider } : {}) }, seat, note ? { note } : {});
    debug.log('seat', 'seat.model-desired-reported', { seat, model: observed.model ?? null, provider: observed.provider ?? null, ...(note ? { note } : {}) });
  } catch (error) {
    debug.log('seat', 'seat.model-desired-report-failed', { seat, error: String(error).slice(0, 200) }, { level: 'warn' });
  }
}

function openStore(deps: SeatModelConvergeDeps): WorldStore | null {
  const root = stateRootOf(deps);
  if (!existsSync(worldDbPath(root))) return null;
  return WorldStore.fromStateRoot(root, deps.now ? { now: deps.now } : {});
}

/** Converge this session on the seat's desired model (call only at a turn boundary). Never throws. */
export async function convergeSeatModelForSession(sessionId: string, deps: SeatModelConvergeDeps = {}): Promise<SeatModelConvergeOutcome> {
  const seat = liveSeat(deps);
  if (!seat || !sessionId) return { kind: 'none' };
  let store: WorldStore | null = null;
  try {
    store = openStore(deps);
    let desired = store?.getDesired(seat);
    if (seat !== 'OP' && !desired?.model) return { kind: 'none' };
    const directive = (require('../seat/model-by-difficulty.js') as typeof import('../seat/model-by-difficulty.js')).applicableSeatModelDirective(instanceRootOf(deps), seat);
    let reasoningLevel: ReasoningLevel | undefined;
    if (seat === 'OP' && launchHolds.get(sessionId) !== (desired ? revKey(desired) : 'none')
        && (!directive || (desired && Date.parse(directive.at) <= Date.parse(desired.updatedAt)))) {
      try {
        const brain = require('../seat/op-seat-brain.js') as typeof import('../seat/op-seat-brain.js');
        const result = brain.reconcileOpSeatBrain(stateRootOf(deps), desired, deps.now?.() ?? new Date());
        if (result) {
          store ??= openStore(deps);
          desired = store?.getDesired(seat);
          reasoningLevel = result.reasoningLevel;
        }
      } catch (error) {
        debug.log('seat', 'seat.brain-failed', { sessionId, error: String(error).slice(0, 200) }, { level: 'warn' });
      }
    }
    if (!store || !desired?.model) return { kind: 'none' };
    const key = revKey(desired);
    if (handled.get(sessionId) === key) return { kind: 'unchanged' };
    // A seat directive written after this desired row (a DSP claim for a hand) is the newer choice — newest wins.
    if (directive && Date.parse(directive.at) > Date.parse(desired.updatedAt)) {
      handled.set(sessionId, key);
      debug.log('seat', 'seat.model-desired-skipped', { seat, sessionId, revision: desired.revision, why: 'newer seat directive', directiveAt: directive.at });
      return { kind: 'directive-newer' };
    }
    const current = (deps.current ?? defaultCurrent)(sessionId);
    const choice = choiceFromLedger(desired.model, desired.provider);
    const reason = !choice
      ? `${desired.model} does not resolve in this install's LLM catalog`
      : await (deps.preflight ?? defaultPreflight)(choice).catch(() => null);
    // Host detection can span a newer manual write. Leave that revision for the next boundary.
    if (seat === 'OP' && store.getDesired(seat)?.revision !== desired.revision) return { kind: 'none' };
    if (!choice || reason) {
      const why = reason ?? 'unresolved';
      debug.log('seat', 'seat.model-desired-refused', { seat, sessionId, revision: desired.revision, model: desired.model, reason: why, kept: current.model ?? null }, { level: 'warn' });
      report(store, seat, current, why);
      return { kind: 'refused', reason: why, revision: desired.revision };
    }
    (deps.select ?? defaultSelect)(sessionId, reasoningLevel ? { ...choice.selection, reasoningLevel } : choice.selection);
    handled.set(sessionId, key);
    clearTier(sessionId, seat, deps);
    // The person's /model choice is not silently swapped: the TUI shows who set the seat model (newest wins · 대표 12-14).
    if (current.model && current.model !== choice.id) {
      replacedNotices.set(sessionId, `Seat ${seat} model → ${choice.id} (set by ${desired.writtenBy} · rev ${desired.revision}) — the newest seat model wins · /model <name> to choose again`);
    }
    debug.log('seat', 'seat.model-desired-applied', { seat, sessionId, revision: desired.revision, by: desired.writtenBy, model: choice.id, provider: choice.family, from: current.model ?? null });
    report(store, seat, { model: choice.id, provider: choice.family });
    return { kind: 'applied', choice, revision: desired.revision };
  } catch (error) {
    debug.log('seat', 'seat.model-desired-failed', { seat, sessionId, error: String(error).slice(0, 200) }, { level: 'warn' });
    return { kind: 'none' };
  } finally {
    store?.close();
  }
}

/** A selection applied by another door (the pty wake · `eln seat provider` · a launch flag): report it as observed, and when
 *  it is the desired model, mark this revision handled so the next boundary does not re-apply it. Never throws. */
export function noteSeatModelApplied(sessionId: string, selection: { provider: string; model?: string }, deps: SeatModelConvergeDeps = {}): void {
  const seat = liveSeat(deps);
  if (!seat || !sessionId) return;
  let store: WorldStore | null = null;
  try {
    store = openStore(deps);
    if (!store || !store.getActor(seat)) return;
    const choice = choiceFromLedger(selection.model, selection.provider);
    const desired = store.getDesired(seat);
    if (desired && choice && desired.model === choice.id) handled.set(sessionId, revKey(desired));
    report(store, seat, choice ? { model: choice.id, provider: choice.family } : { ...(selection.model ? { model: selection.model } : {}), provider: selection.provider });
  } catch { /* observation only */ } finally { store?.close(); }
}

/** A launch with an explicit --model keeps it for this session until the ledger is written again (newest wins). */
export function holdLaunchModel(sessionId: string, deps: SeatModelConvergeDeps = {}): void {
  const seat = liveSeat(deps);
  if (!seat || !sessionId) return;
  let store: WorldStore | null = null;
  try {
    store = openStore(deps);
    const desired = store?.getDesired(seat);
    if (seat === 'OP') launchHolds.set(sessionId, desired ? revKey(desired) : 'none');
    if (desired) handled.set(sessionId, revKey(desired));
  } catch { /* nothing to hold */ } finally { store?.close(); }
}

/** A person chose a model in this seat's TUI (`/model <id>` · `/provider use`): the ledger is the single source of truth, so
 *  the choice is written there (as CEO — the person at the seat), then reported as observed. Returns the written id or null. */
export function recordHumanSeatModel(sessionId: string, selection: { provider: string; model?: string }, deps: SeatModelConvergeDeps = {}): string | null {
  const seat = liveSeat(deps);
  if (!seat || !sessionId) return null;
  try {
    const choice = choiceFromLedger(selection.model, selection.provider);
    if (!choice) {
      debug.log('seat', 'seat.model-human-unrecorded', { seat, sessionId, provider: selection.provider, model: selection.model ?? null, why: 'not in the LLM catalog' });
      return null;
    }
    const written = writeSeatModelDesired({ stateRoot: stateRootOf(deps), seat, model: choice.id, by: seatModelWriter(null)!,
      reason: `/model in the ${seat} TUI`, ...(deps.now ? { now: deps.now } : {}) });
    if (!written.ok) {
      debug.log('seat', 'seat.model-human-unrecorded', { seat, sessionId, model: choice.id, why: written.message.slice(0, 200) }, { level: 'warn' });
      return null;
    }
    handled.set(sessionId, revKey(written.row));
    clearTier(sessionId, seat, deps);
    const store = openStore(deps);
    if (store) { try { report(store, seat, { model: choice.id, provider: choice.family }); } finally { store.close(); } }
    debug.log('seat', 'seat.model-human-recorded', { seat, sessionId, revision: written.row.revision, model: choice.id, provider: choice.family });
    return choice.id;
  } catch (error) {
    debug.log('seat', 'seat.model-human-unrecorded', { seat, sessionId, why: String(error).slice(0, 200) }, { level: 'warn' });
    return null;
  }
}

/** The pty wake (`eln seat model` → seat-model request): when it names the seat's desired model, converge from the ledger
 *  (preflight included) instead of trusting the message — the message only wakes. `none` = not a ledger wake (an
 *  `eln seat provider` request): the caller applies it as before and reports it with noteSeatModelApplied. */
export async function convergeFromWake(sessionId: string, selection: { provider: string; model?: string }, deps: SeatModelConvergeDeps = {}): Promise<SeatModelConvergeOutcome> {
  const seat = liveSeat(deps);
  if (!seat || !sessionId) return { kind: 'none' };
  let store: WorldStore | null = null;
  let ledgerWake = false;
  try {
    store = openStore(deps);
    const desired = store?.getDesired(seat);
    const choice = choiceFromLedger(selection.model, selection.provider);
    ledgerWake = !!desired?.model && !!choice && desired.model === choice.id;
  } catch { ledgerWake = false; } finally { store?.close(); }
  return ledgerWake ? convergeSeatModelForSession(sessionId, deps) : { kind: 'none' };
}
