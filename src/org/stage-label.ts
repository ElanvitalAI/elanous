import { leadName } from '../loop-agent/organ-id.js';

// Presentation only. LEAD-NAMES-CANONICAL (대표 12-21 08:3x «영문 이름만 · -LEAD 접미 없음»): the names come from
// graphs/policies/liaison-map.yaml (one source) — e.g. TRAIN-MANAGER → LAND · GATE-DESK → GATE · PR-LEAD → PR.
// Never pass a rendered title to a command, message store or policy lookup.

/** Accept the address, a «…-LEAD» alias or the lowercase loop id at the point of rendering. */
export function stageLabel(id: string, fallback = id): string {
  try { return leadName(id) ?? fallback; } catch { return fallback; }
}
