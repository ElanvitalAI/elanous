import type { DaemonToolSurface } from './types.js';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { lookupPreviewTerminal } from '../../web-terminal/preview-tap-registry.js';
import { HELD_SAYS, writeLine } from '../../terminal-hand/write-line.js';
import { requestConfirmation } from '../../hitl/confirm.js';

type Cell = { id: string; terminalId: string; body: string; state: string; lastLine: string; position?: number };
type Conductor = { cells: Cell[]; more: number };

/** Accept only terminal registrations attached to this conversation. */
export function scopedConductor(meta: Readonly<Record<string, unknown>> | undefined, sessionId: string): Conductor | undefined {
  const e = meta?.elanous;
  const c = e && typeof e === 'object' && !Array.isArray(e) ? (e as Record<string, unknown>).conductor : undefined;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return undefined;
  const value = c as Record<string, unknown>;
  if (!Array.isArray(value.cells)) return undefined;
  const cells: Cell[] = [];
  for (const item of value.cells) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.terminalId !== 'string' || typeof row.body !== 'string'
      || typeof row.state !== 'string' || typeof row.lastLine !== 'string') continue;
    if (!lookupPreviewTerminal(sessionId, row.terminalId)?.isAlive) continue;
    if (cells.some((cell) => cell.id === row.id || cell.terminalId === row.terminalId)) return undefined;
    cells.push({ id: row.id, terminalId: row.terminalId, body: row.body, state: row.state, lastLine: row.lastLine,
      ...(typeof row.position === 'number' && Number.isSafeInteger(row.position) && row.position >= 0 ? { position: row.position } : {}) });
  }
  return cells.length ? { cells, more: typeof value.more === 'number' && Number.isSafeInteger(value.more) && value.more >= 0 ? value.more : 0 } : undefined;
}

export function withConductorMeta<T extends { promptMeta?: Readonly<Record<string, unknown>> }>(turn: T, conductor: Conductor | undefined): T {
  const meta = turn.promptMeta;
  const e = meta?.elanous;
  if (!e || typeof e !== 'object' || Array.isArray(e) || !('conductor' in e)) return turn;
  const { conductor: _ignored, ...rest } = e as Record<string, unknown>;
  return { ...turn, promptMeta: { ...meta, elanous: { ...rest, ...(conductor ? { conductor } : {}) } } };
}

const specs: LLMToolSpec[] = [
  { name: 'cells_send', description: 'Send one line to an open cell after the person confirms. It is written only when the terminal waits for a line; otherwise the answer says why not.', parameters: { type: 'object', properties: { cellId: { type: 'string' }, line: { type: 'string' } }, required: ['cellId', 'line'] } },
  { name: 'cells_summary', description: 'Summarize the open cells, one line each.', parameters: { type: 'object', properties: {} } },
  { name: 'cells_suggest', description: 'Suggest an open cell to inspect; this does not execute anything.', parameters: { type: 'object', properties: {} } },
];

export function withConductorTools(
  surface: DaemonToolSurface,
  conductor: Conductor | undefined,
  sessionId: string,
  requestApproval?: (args: { cellId: string; line: string }) => Promise<boolean>,
): DaemonToolSurface {
  if (!conductor) return surface;
  return {
    ...surface,
    specs: [...surface.specs, ...specs],
    async dispatch(name, args, ctx) {
      if (name === 'cells_summary') return { cells: conductor.cells.map(({ id, body, state, lastLine }) => ({ id, summary: [body, state, lastLine].filter(Boolean).join(' · ') })), more: conductor.more };
      if (name === 'cells_suggest') return { cell: conductor.cells.find((cell) => ['needs-approval', 'asks-update', 'needs-reply', 'error-loop'].includes(cell.state)) ?? conductor.cells.find((cell) => cell.state === 'idle' || cell.state === 'done') ?? conductor.cells[0] };
      if (name !== 'cells_send') return surface.dispatch(name, args, ctx);
      const cell = conductor.cells.find((row) => row.id === args.cellId);
      const line = typeof args.line === 'string' ? args.line.trim() : '';
      if (!cell || !line || /[\r\n]/.test(line)) return { error: 'invalid cell or single line' };
      if (!ctx.surfaceHitlChannels?.length && !requestApproval) return { error: 'confirmation unavailable' };
      const approved = ctx.surfaceHitlChannels?.length
        ? (await requestConfirmation({ prompt: `Send to ${cell.body}: ${line}`, channels: ctx.surfaceHitlChannels })).answer
        : await requestApproval!({ cellId: cell.id, line });
      if (!approved || ctx.signal.aborted) return { error: 'not approved' };
      const terminal = lookupPreviewTerminal(sessionId, cell.terminalId);
      if (!terminal?.isAlive) return { error: 'cell no longer open' };
      const answer = await writeLine(terminal, line, { hint: cell.body, aborted: () => ctx.signal.aborted });
      if (answer.state === 'sent') return { sent: cell.id };
      // Said as it is: a line that was not taken is never told as sent.
      return answer.state === 'held' ? { sent: false, cell: cell.id, error: `Nothing was written: ${HELD_SAYS[answer.why]}.` }
        : { sent: false, cell: cell.id, error: 'The line was written, but the terminal did not visibly take it. Ask the person to look; do not send it again.' };
    },
  };
}
