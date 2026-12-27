import { ATTACHMENT_MAX_BYTES } from '../../../../../src/boot/attachment-policy';

/** Text always wins, even if the clipboard also has files. */
export function pictureFromPaste(data: { types: ArrayLike<string>; files: ArrayLike<File> }): File | null {
  if (Array.from(data.types).some((type) => type === 'text/plain' || type === 'text/html')) return null;
  return data.files[0] ?? null;
}

export function createTerminalPictureIntake(opts: {
  canType: () => boolean;
  upload: (file: File) => Promise<string>;
  type: (text: string) => void;
  status: (message: string) => void;
}) {
  return {
    async picture(file: File): Promise<void> {
      if (!opts.canType()) return;
      if (!file.type.startsWith('image/')) { opts.status('Only pictures can be sent.'); return; }
      if (file.size > ATTACHMENT_MAX_BYTES) { opts.status('Picture exceeds the attachment size limit.'); return; }
      if (!file.size) { opts.status('The picture is empty.'); return; }
      opts.status('Uploading picture…');
      try {
        const path = await opts.upload(file);
        if (!path || /[\r\n\x00]/.test(path)) throw new Error('Invalid attachment path');
        if (!opts.canType()) { opts.status('The terminal is no longer writable.'); return; }
        opts.type(`'${path.replace(/'/g, "'\\''")}'`);
        opts.status('');
      } catch (error) {
        opts.status(`Picture upload failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}
