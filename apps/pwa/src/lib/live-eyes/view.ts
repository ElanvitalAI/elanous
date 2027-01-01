/** Accept only a short, plain caption, never an address or a credential-like string. */
export function safeViewTitle(value: string): string | null {
  const title = value.trim();
  if (!title || title.length > 80 || !/^[\p{L}\p{N} ]+$/u.test(title)) return null;
  if (/\b(?:password|passcode|secret|token|key|credential|api)\b/iu.test(title)) return null;
  if (title.split(/\s+/u).some((word) => word.length > 20 || /\d{4}/u.test(word))) return null;
  return title;
}
