// Type-only leaf for mid-turn interjection items (CHAIN-CUT-3). chat/interjection.ts re-exports these; src/llm/types.ts
// imports them from here so the LLM type surface never pulls the interjection runtime (mail trust · triage) into a program.

/**
 * SEAT-STEER-PREEMPT JUD security HOLD (8ae6152b): seat mail that lands during a running turn is DATA from another
 * seat, not operator input. It travels as this structured item (never a bare string) and is rendered as an explicitly
 * framed untrusted-data block — never inside `<user_query>`, never with the operator interjection note.
 */
export interface SeatMailInterjection {
  readonly kind: 'seat-mail';
  readonly msgId: number;
  readonly from: string;
  readonly intent?: string | null;
  /** Ledger `crown_directive` (structured) — a crown relay is a work order. */
  readonly crownDirective?: string | null;
  /** Ledger origin kind (structured) — a non-agent origin stays untrusted. */
  readonly originKind?: string | null;
  /** Stamped only by the ledger arrival path (never parsed from text) — the authenticated source. */
  readonly viaLedger?: boolean;
  readonly text: string;
}

/** IMAGE-IN-STEER-FU — one image that travels with a mid-turn operator line (real bytes, not a «[image N]» token). */
export interface InterjectionImage {
  readonly mediaType: string;
  readonly base64: string;
}

/**
 * IMAGE-IN-STEER-FU — operator input typed during a running turn that carries image attachments. The text is operator
 * input exactly like a bare string (it sits in <user_query>); the images become real image parts of the same user
 * message, so every provider encoder (codex input_image · OpenAI-chat image_url · Anthropic image · Gemini inlineData)
 * receives the bytes.
 */
export interface OperatorImageInterjection {
  readonly kind: 'operator';
  readonly text: string;
  readonly images: readonly InterjectionImage[];
}

/** A pending interjection: a bare string is operator (human) input; a structured item carries its provenance. */
export type PendingInterjection = string | SeatMailInterjection | OperatorImageInterjection;
