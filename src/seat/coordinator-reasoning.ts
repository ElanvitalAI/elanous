import type { UserConfig } from '../user-config/types.js';
import { seatReasoningLevel, seatRole, type SeatReasoningLevel } from './seat-role.js';
import { registeredSeats, type SeatEntry } from '../seat-address/seat-address.js';

/** A turn-local default, never a persisted config change or an override.
 *  `seatLevel` = the seat ledger's per-seat level; without one a coordinator keeps the legacy `high`. */
export function coordinatorReasoningConfig(cfg: UserConfig, coordinator: boolean, seatLevel?: SeatReasoningLevel | null): UserConfig {
  const level = seatLevel ?? (coordinator ? 'high' : undefined);
  if (level === undefined || cfg.llm.reasoningLevel !== undefined || cfg.llm.codexReasoning?.effort !== undefined) return cfg;
  return { ...cfg, llm: { ...cfg.llm, reasoningLevel: level } };
}

/** The one door the REPL turn uses: seat id → ledger role + ledger level → turn-local config (no second implementation). */
export function seatTurnReasoningConfig(cfg: UserConfig, seat: string | null | undefined, seats: readonly SeatEntry[] = registeredSeats()): UserConfig {
  const coordinator = seatRole(seat, seats) === 'coordinator';
  const level = seatReasoningLevel(seat, seats);
  // The level of one seat goes before the general level, but «off» was chosen to turn it off everywhere and stays off.
  if (coordinator && level !== null && cfg.llm.reasoningLevel !== undefined && cfg.llm.reasoningLevel !== 'off' && cfg.llm.codexReasoning?.effort === undefined) {
    return { ...cfg, llm: { ...cfg.llm, reasoningLevel: level } };
  }
  return coordinatorReasoningConfig(cfg, coordinator, level);
}
