export type TextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'cp949';

/** BOM-marked UTF-16 must be recognized before the NUL-byte binary check. */
export function hasUtf16Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
}

/** The streaming final chunk suppresses an incomplete character only when the source was cut. */
export function decodeText(bytes: Uint8Array, truncated = false): { text: string; encoding: TextEncoding } {
  if (hasUtf16Bom(bytes)) {
    const encoding = bytes[0] === 0xff ? 'utf-16le' : 'utf-16be';
    return { text: new TextDecoder(encoding).decode(bytes, { stream: truncated }), encoding };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated }), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('euc-kr').decode(bytes, { stream: truncated }), encoding: 'cp949' };
  }
}
