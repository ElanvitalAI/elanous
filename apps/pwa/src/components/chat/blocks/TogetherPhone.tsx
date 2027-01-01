'use client';

import { useState } from 'react';
import type { TogetherCardData } from '@/lib/together-card';
import { togetherWords as words } from '@/lib/words/together';
import { useWords } from '@/lib/screen-words';
import { answerSays, openSays } from '@/lib/stage-says';

export function TogetherPhone({ card }: { card: TogetherCardData }) {
  const t = useWords();
  const [open, setOpen] = useState(false);
  return <article data-elanous-together-card data-together-phone className="my-2 min-w-0 w-full max-w-xl rounded-xl border border-border bg-card text-card-foreground">
    {card.running ? <button type="button" data-together-progress onClick={() => setOpen(true)} className="block w-full truncate px-4 py-3 text-left text-sm">{card.members.length ? `${card.members.length} members talking · ${card.members.filter(member => member.status === 'working').length} working${card.round ? ` · ${card.round}번째 차례` : ''}` : 'Debate in progress'}</button> : <div className="min-w-0 px-4 py-3">
      <section data-together-answer><h2 className="text-xs font-semibold text-muted-foreground">{t(words.answer)}</h2><p className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm">{card.answer}</p></section>
      <section data-together-open className="mt-3"><h2 className="text-xs font-semibold text-muted-foreground">{t(words.openQuestions)}</h2><p className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm">{card.open ? openSays(card.open, t) : t(words.noWords)}</p></section>
      <button type="button" className="mt-3 text-sm underline" onClick={() => setOpen(true)}>{t(words.members)}</button>
    </div>}
    {open && <div className="fixed inset-0 z-50 flex items-end bg-black/50" onClick={() => setOpen(false)}>
      <section role="dialog" aria-modal="true" aria-label={t(words.members)} className="max-h-[85vh] w-full min-w-0 overflow-y-auto rounded-t-xl bg-card p-4 text-card-foreground" onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
        <header className="flex items-center justify-between gap-4"><h2 className="font-semibold">{t(words.members)}</h2><button type="button" onClick={() => setOpen(false)}>{t('Close')}</button></header>
        <div data-together-members className="mt-3 divide-y divide-border">{card.members.map((member, index) => <section key={`${member.name}-${member.role}-${index}`} data-together-member={member.name} className="min-w-0 py-3 [overflow-wrap:anywhere]">
          <h3 className="break-words font-medium">{member.name}</h3><p className="break-words text-xs text-muted-foreground">{member.role} · {member.status === 'missing' ? t(words.didNotReturn) : member.status === 'working' ? t(words.working) : member.status === 'waiting' ? t(words.waiting) : t('Done')}</p>
          <p data-together-words className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm">{answerSays(member.words) || t(member.status === 'missing' ? words.didNotReturn : words.noWords)}</p>
        </section>)}</div>
      </section>
    </div>}
  </article>;
}
