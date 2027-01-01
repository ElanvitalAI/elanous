import type { RoadResult } from './terminal-picture-road';
import { ATTACHMENT_MAX_BYTES } from '../../../../../src/boot/attachment-policy';

export interface PasteData { types: ArrayLike<string>; files: ArrayLike<File>; getData?: (type: string) => string }

/** Text that only says what the picture is, as Finder («shot.png») and Safari (the picture's address) put it beside the picture. */
function namesOnly(text: string, files: readonly File[]): boolean {
  const lines = text.split(/[\r\n]+/).map((line) => line.trim().normalize('NFC')).filter(Boolean);
  if (lines.every((line) => files.some((file) => file.name.normalize('NFC') === line))) return true;
  return lines.length === 1 && files.length === 1 && /^(?:https?|file|data|blob|webkit-fake-url):\S+$/i.test(lines[0]!);
}

/** What a press of ⌘V brings. Real text wins, `left` then says that a picture stayed behind. Formatted text (html) alone is no text:
 *  a picture copied on a web page always carries it. */
export function readPaste(data: PasteData): { pictures: File[]; left: boolean } {
  const files = Array.from(data.files);
  const isPicture = (file: File): boolean => file.type.startsWith('image/');
  const text = Array.from(data.types).includes('text/plain') ? data.getData?.('text/plain') ?? 'text' : '';
  if (!text.trim()) return { pictures: files, left: false };
  // A copied file that is no picture keeps typing its name, as before.
  if (files.length > 0 && files.every(isPicture) && namesOnly(text, files)) return { pictures: files, left: false };
  return { pictures: [], left: files.some(isPicture) };
}

/** Why els did not take a picture, in the person's words. */
const WHY_NOT: Readonly<Record<string, string>> = {
  'too-large': 'Picture exceeds the attachment size limit.',
  'not-a-picture': 'This picture format cannot be sent. PNG, JPEG, GIF and WebP can.',
  busy: 'The terminal on the other computer cannot take a picture right now. Close the open question or menu there and paste again.',
  moved: 'The picture was sent, but another tab is in front now. Paste again where you need it.',
  'not-saved': 'The other computer could not save the picture.',
  'no-answer': 'A picture cannot be sent here.',
};

function sizeWords(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return mb < 1 ? `${Math.max(1, Math.round(mb * 1024))} KB` : `${mb.toFixed(1)} MB`;
}

export type PictureLineVars = Record<string, string | number>;

export function createTerminalPictureIntake(opts: {
  canType: () => boolean;
  upload: (file: File) => Promise<string>;
  type: (text: string) => void;
  status: (message: string, vars?: PictureLineVars) => void;
  /** Is the program in this terminal working on another computer (ssh)? A path on this one means nothing there. */
  elsewhere?: () => Promise<boolean>;
  /** An els on another computer takes the picture through this terminal (TERMINAL-PICTURE-ROAD). */
  road?: { open: () => boolean; send: (file: File, progress: (percent: number) => void) => Promise<RoadResult> };
}) {
  /** The picture may go; a reason not to is said. */
  const fits = (file: File): boolean => {
    if (!opts.canType()) return false;
    const why = !file.type.startsWith('image/') ? 'Only pictures can be sent.' : file.size > ATTACHMENT_MAX_BYTES ? 'Picture exceeds the attachment size limit.' : !file.size ? 'The picture is empty.' : '';
    if (why) opts.status(why);
    return !why;
  };
  return {
    async picture(file: File, first = true): Promise<void> {
      if (!fits(file)) return;
      if (opts.elsewhere && await opts.elsewhere()) { opts.status('A picture cannot be sent here.'); return; }
      opts.status('Uploading picture…');
      try {
        const path = await opts.upload(file);
        if (!path || /[\r\n\x00]/.test(path)) throw new Error('Invalid attachment path');
        if (!opts.canType()) { opts.status('The terminal is no longer writable.'); return; }
        opts.type(`${first ? '' : ' '}'${path.replace(/'/g, "'\\''")}'`);
        opts.status('');
      } catch (error) {
        opts.status(`Picture upload failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    /** One press may bring several pictures (files chosen in Finder); they go one after the other. */
    async pictures(files: readonly File[]): Promise<void> {
      if (!opts.road?.open()) { for (const [at, file] of files.entries()) await this.picture(file, at === 0); return; }
      let bytes = 0, computer = '';
      for (const file of files) {
        if (!fits(file)) return;
        const progress = (percent: number) => opts.status('Sending the picture… {percent}%', { percent });
        progress(0);
        const sent = await opts.road.send(file, progress);
        if (!sent.ok) { opts.status(WHY_NOT[sent.why] ?? 'The picture did not arrive. Paste it again.'); return; }
        bytes += file.size; computer = sent.computer;
      }
      opts.status(files.length === 1 ? 'Sent 1 picture to {computer} ({size})' : 'Sent {count} pictures to {computer} ({size})', { count: files.length, computer, size: sizeWords(bytes) });
    },
  };
}
