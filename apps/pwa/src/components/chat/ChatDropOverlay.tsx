import { MAX_CHAT_FILES } from '@/lib/chat-paste-drop';
import { LOCAL_NOTE_LIMIT_NOTICE } from '@/lib/local-note-attach';
import { useWords } from '@/lib/screen-words';

export function ChatDropOverlay({ local = false }: { local?: boolean } = {}) {
  const t = useWords();
  return (
    <div
      role="status"
      aria-label={t('Drop here to attach')}
      data-elanous-chat-drop-overlay=""
      className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background/80 backdrop-blur-sm"
    >
      <div className="mx-4 rounded-2xl border-2 border-dashed border-primary/60 bg-card/90 px-8 py-6 text-center shadow-lg">
        <p className="text-lg font-semibold text-foreground">{t('Drop here to attach')}</p>
        <p className="mt-2 text-sm text-muted-foreground">{local ? t(LOCAL_NOTE_LIMIT_NOTICE) : t('Up to {count} files · 10 MiB each', { count: MAX_CHAT_FILES })}</p>
      </div>
    </div>
  );
}
