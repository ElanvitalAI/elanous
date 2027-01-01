import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

// Windows PowerShell 5.1 falls back to the ANSI code page without a BOM.
// Leave line endings alone, including CRLF and downloaded installer content.
export function writePs1File(path: string, text: string, flag: 'w' | 'wx' = 'w', mode?: number): void {
  // ps1-encoding: not-ps1 common script writer enforces UTF-8 BOM
  writeFileSync(path, text.startsWith('\uFEFF') ? text : '\uFEFF' + text, { flag, mode });
}

// Keep the original bytes for backup. A BOM-less profile can be either ANSI or
// UTF-8, so only append ASCII to it (see the PATH expression in doctor-fix).
export function readPs1Profile(path: string) {
  const bytes = readFileSync(path);
  const bigEndian = bytes[0] === 0xfe && bytes[1] === 0xff;
  const wide = bigEndian || (bytes[0] === 0xff && bytes[1] === 0xfe);
  const encoding = wide ? 'utf16le' : 'utf8';
  const text = (bigEndian ? Buffer.from(bytes).swap16() : bytes).toString(encoding);
  return {
    bytes,
    text: text.replace(/^\uFEFF/, ''),
    asciiOnly: !text.startsWith('\uFEFF'),
    append(block: string) {
      const data = Buffer.from(block, encoding);
      // ps1-encoding: not-ps1 preserve existing profile byte order and encoding
      appendFileSync(path, bigEndian ? data.swap16() : data);
    },
  };
}

export function isPs1EncodingSafe(bytes: Buffer): boolean {
  return bytes.subarray(0, 3).toString('hex') === 'efbbbf' || bytes.every(byte => byte <= 0x7f);
}
