// COUNCIL-ROOM-VIEW — one redactor for every council-room surface: the minutes file and the speech bubbles read the SAME
// redacted text, so a secret or a customer name that slipped into a ledger row is hidden everywhere or nowhere.
import { redactSecretText } from '../debug/secret-redaction.js';

export const CUSTOMER_MASK = '[customer]';

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Mask known secret shapes (shared secret rules) and every listed customer name (case-insensitive, literal match). */
export function redactCouncilText(text: string, customers: readonly string[] = []): string {
  let out = redactSecretText(String(text ?? ''));
  for (const name of customers.map(n => n.trim()).filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escape(name), 'giu'), CUSTOMER_MASK);
  }
  return out;
}
