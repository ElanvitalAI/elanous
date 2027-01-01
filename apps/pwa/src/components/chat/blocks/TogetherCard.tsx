'use client';

import { useState } from 'react';
import { togetherWords as words } from '@/lib/words/together';
import { useWords, type Words } from '@/lib/screen-words';
import { answerSays, openSays } from '@/lib/stage-says';
import type { TogetherCardData, TogetherMember } from '@/lib/together-card';
import { usePhoneDebateLook, usePhoneLook } from '@/lib/phone-look';
import { TogetherPhone } from './TogetherPhone';

function statusLabel(member: TogetherMember, t: Words): string {
  if (member.status === 'working') return t(words.working);
  if (member.status === 'waiting') return t(words.waiting);
  if (member.status === 'missing') return t(words.didNotReturn);
  return '';
}

export function TogetherCard({ card, onSummary }: { card: TogetherCardData; onSummary?: () => void }) {
  const t = useWords();
  const [open, setOpen] = useState<number | null>(null);
  const phone = usePhoneLook();
  const phoneDebate = usePhoneDebateLook();
  if (phone || phoneDebate) return <TogetherPhone card={card} />;
  return <article data-elanous-together-card className="my-2 w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-sm">
    <header className="border-b border-border bg-muted/30 px-4 py-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{card.stopped ? '멈춤 · 여기까지' : t(words.title)}</p>
      {card.running && <p data-together-progress className="mt-1 text-xs text-muted-foreground">
        {card.members.filter(member => member.status === 'working').map(member => member.name).join(', ') || t(words.waiting)}
        {card.members.some(member => member.status === 'working') && card.members.some(member => member.status === 'waiting') ? ` · ${t(words.waiting)}: ${card.members.filter(member => member.status === 'waiting').map(member => member.name).join(', ')}` : ''}
      </p>}
    </header>
    <div className="px-4 py-3">
      {/* A stopped team has no answer of its own; the head says that already. */}
      {!card.stopped && <section data-together-answer>
        <h2 className="text-xs font-semibold text-muted-foreground">{t(words.answer)}</h2>
        <p className="mt-1 whitespace-pre-wrap text-sm">{card.answer}</p>
      </section>}
      <section data-together-open className={card.stopped ? '' : 'mt-4'}>
        <h2 className="text-xs font-semibold text-muted-foreground">{t(words.openQuestions)}</h2>
        <p className="mt-1 whitespace-pre-wrap text-sm">{card.open ? openSays(card.open, t) : t(words.noWords)}</p>
      </section>
      <section data-together-members className="mt-4">
        <h2 className="mb-1 text-xs font-semibold text-muted-foreground">{t(words.members)}</h2>
        <div className="divide-y divide-border rounded-lg border border-border">
          {card.members.map((member, index) => <div key={`${member.name}-${member.role}`} data-together-member={member.name}>
            <button type="button" className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm" aria-expanded={open === index} onClick={() => setOpen(open === index ? null : index)}>
              <span className="min-w-0 flex-1"><span className="font-medium">{member.name}</span><span className="ml-2 text-xs text-muted-foreground">{member.role}</span></span>
              {statusLabel(member, t) && <span className="shrink-0 text-xs text-muted-foreground">{statusLabel(member, t)}</span>}
              <span aria-hidden="true" className="text-muted-foreground">{open === index ? '▾' : '▸'}</span>
            </button>
            {(card.stopped || open === index) && <p data-together-words className="border-t border-border bg-muted/20 px-3 py-2.5 text-sm whitespace-pre-wrap">{answerSays(member.words) || t(member.status === 'missing' ? words.didNotReturn : words.noWords)}</p>}
          </div>)}
        </div>
      </section>
      {card.stopped && onSummary && <button type="button" data-together-summary onClick={onSummary} className="mt-4 rounded border px-3 py-2 text-sm">여기까지로 정리해 줘</button>}
    </div>
  </article>;
}
