// DESIGN-PICTURES-MANY — what a person drops, pastes or chooses, as pictures the board can keep: several at once, photos of an iPhone too.
import { DESIGN_IMAGE_MAX_BYTES } from '../../../../../src/design/design-model';
import { pictureText } from './capture-start';

const KINDS = 'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif', IPHONE = ',image/heic,image/heif,.heic,.heif';
const PICTURE = /\.(?:png|jpe?g|webp|gif|heic|heif)$/iu;

/** An iPhone or iPad that is not asked for HEIC hands its photos over as JPEG by itself, which every computer can read. */
export const pictureChoice = (device: { readonly userAgent?: string; readonly maxTouchPoints?: number } = navigator): string =>
  /iPhone|iPad|iPod/u.test(device.userAgent ?? '') || (/Macintosh/u.test(device.userAgent ?? '') && (device.maxTouchPoints ?? 0) > 1) ? KINDS : KINDS + IPHONE;

export const isBoardPicture = (file: Pick<File, 'name' | 'type'>): boolean => /^image\/(?:png|jpe?g|webp|gif|heic|heif)$/u.test(file.type) || (!file.type && PICTURE.test(file.name));

export interface KeptPicture { readonly name: string; readonly dataUrl: string; readonly width: number; readonly height: number }
type Keep = (name: string, dataUrl: string) => Promise<{ readonly dataUrl: string; readonly width: number; readonly height: number }>;

/** One after the other, so that ten photos do not stand in memory at once. One that cannot be kept is named with the reason; the others come in. */
export async function keepPictures(files: readonly File[], keep: Keep, onTurn: (n: number) => void = () => {}): Promise<{ readonly kept: readonly KeptPicture[]; readonly left: readonly { readonly name: string; readonly why: string }[] }> {
  const kept: KeptPicture[] = [], left: { name: string; why: string }[] = [];
  for (const [i, file] of files.entries()) {
    onTurn(i + 1);
    try {
      if (!isBoardPicture(file)) throw new Error('That is not a supported picture file.');
      if (file.size > DESIGN_IMAGE_MAX_BYTES) throw new Error('The picture is larger than 8 MB.');
      const text = await pictureText(file), kind = /\.(heic|heif)$/iu.test(file.name) && !/^data:image\//u.test(text) ? 'heic' : undefined; // Windows and Linux have no name for this kind
      const { dataUrl, width, height } = await keep(file.name || 'picture.png', kind ? text.replace(/^data:[^,]*,/u, `data:image/${kind};base64,`) : text);
      kept.push({ name: file.name.replace(/\.\w+$/u, ''), dataUrl, width, height });
    } catch (error) { left.push({ name: file.name, why: error instanceof Error ? error.message : String(error) }); }
  }
  return { kept, left };
}

const TOGETHER = 32 * 1024 * 1024; // not-policy: characters of pictures in one message to the board
/** One message when it is small enough, so that one undo takes them all back. */
export function inMessages<T>(ops: readonly T[], size: (op: T) => number, most = TOGETHER): readonly (readonly T[])[] {
  const out: T[][] = []; let filled = 0;
  for (const op of ops) { const n = size(op); if (!out.length || filled + n > most) { out.push([]); filled = 0; } out.at(-1)!.push(op); filled += n; }
  return out;
}
