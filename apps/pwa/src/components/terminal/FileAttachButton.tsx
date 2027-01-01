'use client';

// WT-N-2 — Files.app multi-file attach.
//
// `<input type="file" multiple>` (no `capture` attr) opens:
//   - iOS Safari: Files.app picker with iCloud Drive · Locations · etc.
//   - desktop: native OS file dialog
// The user can pick N files at once; each is uploaded in parallel via
// `uploadAttachments`. Toast summarises N successes / failures.
//
// Sibling to WT-N-1's CameraAttachButton — same toolbar, different
// affordance. Camera: single image from sensor. Files: multi-file
// from any source the OS exposes.

import { useRef, useState } from 'react';
import { FilePlus2, Loader2 } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { toast } from 'sonner';
import { debugLog } from '@/lib/debug';
import { useWords } from '@/lib/screen-words';
import { uploadAttachments, type AttachmentMeta } from '@/lib/upload-attachment';
import { NEXUS_URL_MISSING } from '@/lib/nexus-url-missing';
import { LOCAL_NOTE_LIMIT_NOTICE } from '@/lib/local-note-attach';
import { extractPickedFiles } from '@/lib/chat-paste-drop';
import { takePickedFiles } from '../../../../../src/domains/picked-files';

interface Props {
  onAttached?: (entries: AttachmentMeta[]) => void;
  chatLimits?: boolean;
  /** Bare webchat: hand raw files to the caller (browser-side read, no upload). */
  onLocalFiles?: (files: File[]) => void;
  /** The chat sends the files up itself, so that a message can wait for them. */
  onPicked?: (files: File[]) => void;
  /** With its name next to the picture, as a line of a menu. */
  named?: boolean;
}

export function FileAttachButton({ onAttached, chatLimits = false, onLocalFiles, onPicked, named = false }: Props) {
  const { config } = useDaemon();
  const t = useWords();
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const onPick = async (ev: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const picked = takePickedFiles(ev.target);
    if (picked.length === 0) return;
    if (onLocalFiles) { onLocalFiles(picked); return; }
    if (onPicked) { onPicked(picked); return; }
    if (!config.baseUrl) {
      toast.error(NEXUS_URL_MISSING);
      return;
    }
    const selected = chatLimits ? extractPickedFiles(picked) : { files: picked.map(file => ({ file, filename: file.name })), tooLarge: 0, tooMany: 0 };
    if (selected.tooLarge) toast.error(`파일당 최대 10MiB입니다 · ${selected.tooLarge}개 제외`);
    if (selected.tooMany) toast.error(`한 번에 최대 10개입니다 · ${selected.tooMany}개 제외`);
    if (!selected.files.length) return;
    setBusy(true);
    const files = selected.files.map(entry => entry.file);
    debugLog('webterm.files.pick', {
      count: files.length,
      totalBytes: files.reduce((acc, f) => acc + f.size, 0),
    });
    try {
      const results = await uploadAttachments(
        files.map((file) => ({ file, filename: file.name })),
        {
          baseUrl: config.baseUrl,
          ...(config.token ? { token: config.token } : {}),
        },
      );
      const successes = results.filter((r) => r.ok);
      const failures = results.filter((r) => !r.ok);
      if (successes.length > 0) {
        toast.success(
          successes.length === 1
            ? `📎 ${(successes[0] as { meta: AttachmentMeta }).meta.filename}`
            : `📎 ${successes.length} files attached`,
        );
        onAttached?.(successes.map((r) => (r as { meta: AttachmentMeta }).meta));
      }
      if (failures.length > 0) {
        toast.error(
          failures.length === 1
            ? `업로드 실패: ${(failures[0] as { reason: string }).reason.slice(0, 80)}`
            : `${failures.length} 파일 업로드 실패`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        aria-label={t('attach files')}
        title={onLocalFiles ? t('attach notes ({limit})', { limit: t(LOCAL_NOTE_LIMIT_NOTICE) }) : t('Attach files')}
        className="flex min-h-11 min-w-11 items-center justify-center rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePlus2 className="h-3.5 w-3.5" />}
        {named && <span>{t('Files and photos')}</span>}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        {...(onLocalFiles ? { accept: '.txt,.md,text/plain,text/markdown' } : {})}
        className="hidden"
        onChange={onPick}
      />
    </>
  );
}
