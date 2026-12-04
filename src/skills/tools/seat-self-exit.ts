import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { requestConfirmation } from '../../hitl/confirm.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { requestSeatStop, type SeatStopResult } from '../../tui/seat-stop-port.js';

export const SEAT_SELF_EXIT_TOOL_NAME = 'SeatSelfExit';
export function buildSeatSelfExitTool(): LLMToolSpec {
  return { name: SEAT_SELF_EXIT_TOOL_NAME, description: 'Request this seat to quit at the turn boundary after its HANDOFF has a nonempty ## 마감 section and a human approves. Unverifiable OP decisions are not accepted.', parameters: { type: 'object', properties: {}, additionalProperties: false } };
}

type Deps = { seat: string; readHandoff: () => Promise<string>; confirm: (text: string) => Promise<boolean>; stop: () => Promise<SeatStopResult> };
type Result = { ok: boolean; status: string };
// A deliberate closure section, not the mere presence of a handoff, is the minimum contract.
export function handoffClosed(text: string): boolean {
  // Ignore comments before parsing headings and stop at *any* next heading. A
  // nested section, comment, or empty list marker is not a handoff line.
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, '');
  const section = /^##[ \t]+마감[ \t]*\r?\n([\s\S]*?)(?=^#{1,6}[ \t]|$(?![\s\S]))/m.exec(withoutComments);
  return !!section && section[1]!.split(/\r?\n/).some(line => /[\p{L}\p{N}]/u.test(line));
}
export async function selfExit(deps: Deps): Promise<Result> {
  try {
    const handoff = await deps.readHandoff();
    if (!handoffClosed(handoff)) return { ok: false, status: 'handoff-not-closed' };
    if (!await deps.confirm(handoff)) return { ok: false, status: 'approval-denied' };
    if (handoff !== await deps.readHandoff()) return { ok: false, status: 'handoff-changed' };
    const status = await deps.stop();
    return { ok: status === 'waiting' || status === 'accepted', status };
  } catch { return { ok: false, status: 'verification-failed' }; }
}
export async function dispatchSeatSelfExit(args: Record<string, unknown>): Promise<Result> {
  if (Object.keys(args).length) return { ok: false, status: 'unexpected-arguments' };
  const seat = process.env.ELANOUS_TRACK;
  if (!seat || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(seat)) return { ok: false, status: 'missing-seat' };
  const path = join(seatStateRoot(), seat, 'HANDOFF.md');
  const requestId = randomUUID();
  return selfExit({ seat, readHandoff: () => readFile(path, 'utf8'),
    confirm: async () => {
      const result = await requestConfirmation({ prompt: `${seat} 자리를 현재 턴 종료 후 닫을까요?`, detail: `인계 마감 확인: ${path}`, requestId, onTimeout: () => false });
      return result.answer === true && result.channel !== 'timeout' && result.channel !== 'all-failed';
    },
    stop: () => requestSeatStop({ requestId, mode: 'quit' }),
  });
}
