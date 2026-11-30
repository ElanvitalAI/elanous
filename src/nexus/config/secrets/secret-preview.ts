/**
 * Masked confirmation for a just-saved secret: enough for a person to recognise which key went in,
 * never enough to reuse it. 8+ characters → first 3 … last 2; 5–7 → first 1 … last 1; 4 or fewer → `…` only (a short
 * value would otherwise be printed whole or nearly whole — 1 and 2 characters are the whole value).
 * Characters are counted by code point so a non-ASCII value is never split mid-character.
 * The result is for the terminal only — never log it, store it or mail it.
 */
export function maskSecretPreview(value: string): string {
  const chars = Array.from(value);
  if (chars.length === 0) return '';
  if (chars.length < 5) return '…';
  const head = chars.length >= 8 ? 3 : 1;
  const tail = chars.length >= 8 ? 2 : 1;
  return `${chars.slice(0, head).join('')}…${chars.slice(-tail).join('')}`;
}

/** One stderr line after `secret set`, e.g. `Saved connector.linear.apiKey: lin…x9 (48 chars)`. */
export function savedSecretConfirmation(id: string, value: string): string {
  return `Saved ${id}: ${maskSecretPreview(value)} (${Array.from(value).length} chars)`;
}

/** First line of the interactive `secret set` prompt. */
export function secretSetInputGuide(id: string): string {
  return `Paste the value for ${id} and press Enter (input is hidden)`;
}
