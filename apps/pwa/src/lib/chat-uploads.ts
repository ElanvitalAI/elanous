// WORDS-WAIT-FOR-THE-PHOTO — the files on their way from the chat box to the computer. A message sent meanwhile waits for them
// (ChatLayout), so a photo never misses its words and never joins the next message instead.
import { useCallback, useRef, useState } from 'react';
import type { AttachmentMeta, UploadAttachmentResult } from './upload-attachment';

export interface ChatUpload { readonly id: number; readonly file: Blob; readonly filename: string; readonly state: 'going' | 'failed'; readonly why?: string }
type Picked = { readonly file: Blob; readonly filename?: string };

export function useChatUploads(send: (file: Blob, filename: string) => Promise<UploadAttachmentResult>, attached: (meta: AttachmentMeta, file: Blob) => void) {
  const [list, setList] = useState<readonly ChatUpload[]>([]);
  const now = useRef(list), next = useRef(0), calls = useRef({ send, attached });
  calls.current = { send, attached };
  const set = useCallback((change: (list: readonly ChatUpload[]) => readonly ChatUpload[]): void => { now.current = change(now.current); setList(now.current); }, []);
  const go = useCallback((one: ChatUpload): void => {
    void calls.current.send(one.file, one.filename).catch((error): UploadAttachmentResult => ({ ok: false, status: 0, reason: String(error) })).then((result) => {
      if (!now.current.some((entry) => entry.id === one.id)) return; // taken away meanwhile
      if (!result.ok) { set((all) => all.map((entry) => entry.id === one.id ? { ...entry, state: 'failed', why: result.reason } : entry)); return; }
      // Both in one step: a message that waits is sent when the list is empty, and by then the file is with it.
      calls.current.attached(result.meta, one.file);
      set((all) => all.filter((entry) => entry.id !== one.id));
    });
  }, [set]);
  const start = useCallback((files: readonly Picked[]): void => {
    const added = files.map(({ file, filename }): ChatUpload => ({ id: ++next.current, file, filename: filename ?? (file instanceof File ? file.name : 'file'), state: 'going' }));
    set((all) => [...all, ...added]);
    added.forEach(go);
  }, [go, set]);
  const again = useCallback((): void => {
    const failed = now.current.filter((entry) => entry.state === 'failed').map((entry): ChatUpload => ({ id: entry.id, file: entry.file, filename: entry.filename, state: 'going' }));
    set((all) => all.map((entry) => failed.find((one) => one.id === entry.id) ?? entry));
    failed.forEach(go);
  }, [go, set]);
  const drop = useCallback((which: number | 'failed' | 'all'): void => set((all) => which === 'all' ? [] : all.filter((entry) => which === 'failed' ? entry.state !== 'failed' : entry.id !== which)), [set]);
  return { list, start, again, drop };
}
