// CHAT-EDITS-A-PICTURE — the copy of a made picture that the chat shows. The whole picture stays on the computer; «Save» fetches that one.
import pack from '../../graphs/policies/chat-picture-edit.yaml';

const limit = (pack as { screen_max_kb: number }).screen_max_kb * 1024;
if (!(limit > 0)) throw new Error('Invalid chat-picture-edit policy');
const STEPS = [[2048, 85], [2048, 65], [1400, 70], [1000, 60]] as const; // not-policy: long side and quality, until the copy is under the limit

/** null = small enough as it is. */
export async function screenCopy(bytes: Buffer): Promise<Buffer | null> {
  if (bytes.length <= limit) return null;
  const { default: sharp } = await import('sharp');
  let copy = bytes;
  for (const [side, quality] of STEPS) {
    copy = await sharp(bytes).rotate().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer();
    if (copy.length <= limit) break;
  }
  return copy;
}
