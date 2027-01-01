/** The picture formats the agents take, told by their first bytes (the PNG, JPEG, GIF and WebP format specs). */
export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';
/** Head length covering every signature below (WebP needs 12). */
export const MAGIC_HEAD_BYTES = 12;

const MAGIC_SIGNATURES: ReadonlyArray<{ readonly format: ImageFormat; readonly bytes: readonly number[] }> = [
  { format: 'png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { format: 'jpeg', bytes: [0xff, 0xd8, 0xff] },
  { format: 'gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { format: 'webp', bytes: [0x52, 0x49, 0x46, 0x46] }, // "RIFF" — checked with the WEBP tag below
];
const WEBP_TAG_OFFSET = 8; // "WEBP" follows the RIFF magic + 4-byte size.
const WEBP_TAG_BYTES = [0x57, 0x45, 0x42, 0x50]; // "WEBP"

export function imageFormatOf(head: Uint8Array): ImageFormat | null {
  for (const signature of MAGIC_SIGNATURES) {
    if (signature.bytes.length > head.length || !signature.bytes.every((byte, index) => head[index] === byte)) continue;
    if (signature.format !== 'webp') return signature.format;
    const tagEnd = WEBP_TAG_OFFSET + WEBP_TAG_BYTES.length;
    return head.length >= tagEnd && WEBP_TAG_BYTES.every((byte, index) => head[WEBP_TAG_OFFSET + index] === byte) ? 'webp' : null;
  }
  return null;
}
