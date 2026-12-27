// COEVO-CHAT-CARD-THREE-DOORS — the chat's result card (rtcu.output-card@1) as a chat block and its door / correction requests.
// Types only from the run side: the ledger write happens in the daemon (POST OUTPUT_CARD_ACTION_PATH).
import type { OutputCard } from '../../../../src/rtcu/output-card-types';

export type { OutputCard };
export type OutputCardEvent =
  | { door: OutputCard['buttons'][number]['door']; runId: string }
  | { correction: string }
  | { undo: true; runId: string }
  | { replay: true; runId: string }
  | { recapture: true; runId: string };

const KIND: OutputCard['kind'] = 'rtcu.output-card@1';
export const OUTPUT_CARD_ACTION_PATH = '/v1/rtcu/output-card/action';

const text = (v: unknown): v is string => typeof v === 'string';
/** Every field the card view reads; a partial card-shaped answer is ignored, not drawn. */
function isCard(rec: Record<string, unknown>): boolean {
  const ref = rec.ref as Record<string, unknown> | null;
  const replay = rec.replay as Record<string, unknown> | null;
  const evidence = rec.evidence as Record<string, unknown> | null;
  const blocked = rec.blocked as Record<string, unknown> | null | undefined;
  return !!ref && typeof ref === 'object' && text(ref.run) && text(ref.graph) && text(ref.node)
    && !!evidence && typeof evidence === 'object' && text(evidence.mode)
    && (evidence.stepLines === undefined || (Array.isArray(evidence.stepLines) && evidence.stepLines.every(text)))
    && Array.isArray(evidence.frameHashes) && evidence.frameHashes.every(text)
    && text(rec.title) && text(rec.result) && text(rec.status)
    && !!replay && typeof replay === 'object' && text(replay.href) && !!replay.href.trim() && text(replay.label)
    && (blocked === undefined ? rec.status !== 'failed' && rec.status !== 'needs-human' :
      !!blocked && text(blocked.what) && text(blocked.humanAction)
      && (rec.status !== 'failed' && rec.status !== 'needs-human' || !!blocked.what.trim() && !!blocked.humanAction.trim()))
    && Array.isArray(rec.buttons) && rec.buttons.every(b => !!b && typeof b === 'object'
      && text((b as Record<string, unknown>).door) && text((b as Record<string, unknown>).label)
      && text((b as Record<string, unknown>).runId) && typeof (b as Record<string, unknown>).disabled === 'boolean');
}

/** A tool answer (object, JSON text or MCP content list) that carries a result card → that card. */
export function outputCardFromToolOutput(raw: unknown): OutputCard | null {
  const visit = (value: unknown, depth: number): OutputCard | null => {
    if (depth > 5) return null;
    if (typeof value === 'string') { try { return visit(JSON.parse(value), depth + 1); } catch { return null; } }
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value)) { for (const item of value) { const found = visit(item, depth + 1); if (found) return found; } return null; }
    const rec = value as Record<string, unknown>;
    if (rec.kind === KIND && isCard(rec)) return rec as unknown as OutputCard;
    for (const key of ['card', 'structuredContent', 'content', 'text', 'output']) {
      if (key in rec) { const found = visit(rec[key], depth + 1); if (found) return found; }
    }
    return null;
  };
  return visit(raw, 0);
}

/** The request body a door click or a correction sends. */
export function outputCardActionBody(card: OutputCard, event: OutputCardEvent): string {
  return JSON.stringify({ card, event });
}
