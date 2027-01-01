// CHAT-EDITS-A-PICTURE — what the tool says about the new picture, read the same way while the answer is written and when the chat is
// opened again. Free of node imports: the page reads it too.
export const PICTURE_EDIT = 'EditPicture';
/** «Save» fetches the whole picture in parts: one answer through the relay holds less than a photo. */
export const PICTURE_PART_BYTES = 512 * 1024; // not-policy: both ends of one wire read it here
export type PictureMaker = 'ChatGPT' | 'Google';
export interface MadePicture { readonly place: string; readonly by: PictureMaker; readonly width: number; readonly height: number }

/** The tool result, however the brain's transport wrapped it (object, JSON text, MCP content list). */
export function madePictureFromOutput(toolName: string, raw: unknown, depth = 0): MadePicture | null {
  if (!/(^|[._])EditPicture$/.test(toolName) || depth > 5 || raw == null) return null;
  if (typeof raw === 'string') { try { return madePictureFromOutput(toolName, JSON.parse(raw), depth + 1); } catch { return null; } }
  if (typeof raw !== 'object') return null;
  const own = Array.isArray(raw) ? null : (raw as { picture?: Partial<MadePicture> }).picture;
  if (own && typeof own === 'object' && typeof own.place === 'string' && own.place.length < 1000 && (own.by === 'ChatGPT' || own.by === 'Google')
    && Number.isSafeInteger(own.width) && Number.isSafeInteger(own.height)) return { place: own.place, by: own.by, width: own.width!, height: own.height! };
  for (const item of Object.values(raw)) { const found = madePictureFromOutput(toolName, item, depth + 1); if (found) return found; }
  return null;
}
