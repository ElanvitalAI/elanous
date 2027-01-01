'use client';

// DOCS-PACK-LOOK-FIRST — a project file is opened by one quiet button beside the ways to start, or dropped anywhere on the Design home.
import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { openPack, PACK_NOT_OPENED, PackOpenError, type OpenPack } from '../../../../../../src/design/docs/pack/pack-open';
import { useWords } from '../../../lib/screen-words';

const holdsFiles = (event: DragEvent): boolean => [...event.dataTransfer.types].includes('Files');

export function usePackOpen(onOpen: (pack: OpenPack) => void): { readonly button: ReactNode; readonly error: ReactNode; readonly drop: { readonly onDragOver: (event: DragEvent) => void; readonly onDrop: (event: DragEvent) => void } } {
  const t = useWords();
  const input = useRef<HTMLInputElement>(null), turn = useRef(0);
  const [why, setWhy] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const open = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    const mine = ++turn.current; // of two files only the last one counts
    setWhy(null); setBusy(true);
    try { const pack = await openPack(file, file.name); if (mine === turn.current) onOpen(pack); }
    catch (reason) { if (mine === turn.current) setWhy(reason instanceof PackOpenError ? reason.message : PACK_NOT_OPENED.notOne); }
    finally { if (mine === turn.current) setBusy(false); }
  };
  return {
    button: (
      <>
        <button type="button" data-el="design.pack.open" disabled={busy} onClick={() => input.current?.click()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-[13px] font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60">{t('Open a project file')}</button>
        <input ref={input} type="file" accept=".elanous,application/zip" className="hidden" data-el="design.pack.file" onChange={(event) => { void open(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
      </>
    ),
    error: why && <p role="alert" data-el="design.pack.error" className="text-sm text-error">{t(why)}</p>,
    drop: {
      onDragOver: (event) => { if (holdsFiles(event)) event.preventDefault(); },
      onDrop: (event) => { if (event.defaultPrevented || !holdsFiles(event)) return; event.preventDefault(); void open(event.dataTransfer.files[0]); },
    },
  };
}
