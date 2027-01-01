'use client';

// CHATS-DRAFT-FOLLOWS — one quiet line over the box: whose words stand in it, or that another device has other words for this chat.
import type { DraftNews } from '../../../../../src/maturity/draft-follows';
import { useKorean, useWords } from '@/lib/screen-words';
import { conversationTime } from './conversation-list-labels';

const PRESS = 'min-h-11 shrink-0 rounded-lg px-2 font-semibold text-primary hover:bg-muted md:min-h-7';

export function DraftFromElsewhere({ news, value, onTake, onClose, onClear }: { news: DraftNews; value: string; onTake: () => void; onClose: () => void; onClear: () => void }) {
  const t = useWords(), korean = useKorean();
  if (!news || (news.kind === 'came' && news.draft.text !== value)) return null;
  const { draft, kind } = news, device = t(draft.device ? `your ${draft.device}` : 'another device'), when = conversationTime(new Date(draft.at).toISOString(), undefined, korean);
  return (
    <div role="status" data-elanous-draft={kind} className="mb-1.5 flex min-h-7 flex-wrap items-center gap-x-2 px-1 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1">{t(kind === 'came' ? 'Begun on {device} · {when}' : 'Other words for this chat are on {device} · {when}', { device, when })}</span>
      {kind === 'came' && <button type="button" onClick={onClear} className={PRESS}>{t('Clear draft')}</button>}
      {kind === 'offered' && <span className="flex">
        <button type="button" onClick={onTake} className={PRESS}>{t('Use those')}</button>
        <button type="button" onClick={onClose} className={PRESS}>{t('Keep mine')}</button>
      </span>}
    </div>
  );
}
