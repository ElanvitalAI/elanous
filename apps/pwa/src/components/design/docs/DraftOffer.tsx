'use client';

// DOCS-EXCALIDRAW-DRAFT-SURVIVES — a drawing was not saved when the app went away: the person goes on with it or lets it go. When the file was changed
// meanwhile neither writes over the other: the unsaved one becomes a file of its own beside it.
import { useKorean, useWords } from '@/lib/screen-words';

export function DraftOffer({ at, other, busy, onGoOn, onLetGo }: { readonly at: number; readonly other: boolean; readonly busy: boolean; readonly onGoOn: () => void; readonly onLetGo: () => void }) {
  const t = useWords(), korean = useKorean();
  const when = new Date(at).toLocaleString(korean ? 'ko-KR' : 'en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const button = 'h-8 shrink-0 whitespace-nowrap rounded-lg px-3 font-medium disabled:opacity-40 max-sm:h-11';
  return (
    <div role="status" data-el="design.docs.draft" className="flex flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-[13px]">
      <span className="min-w-48 flex-1">{t(other ? 'There is a drawing that was not saved ({when}). The file was changed after that, so both are kept.' : 'There is a drawing that was not saved ({when}).', { when })}</span>
      <button type="button" data-el="design.docs.draft.let-go" disabled={busy} onClick={onLetGo} className={`${button} border border-input bg-card`}>{t('Let it go')}</button>
      <button type="button" data-el="design.docs.draft.go-on" disabled={busy} onClick={onGoOn} className={`${button} bg-foreground text-background`}>{t(other ? 'Save it as its own file' : 'Go on with it')}</button>
    </div>
  );
}
