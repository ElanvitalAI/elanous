'use client';

import { createContext, useContext, useRef, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import type { BoundedInterviewCard, BoundedInterviewReply } from '../../../../../../src/graph-runner/app-build/bounded-interview';

export const AppQuestionSubmit = createContext<(askId: string, reply: BoundedInterviewReply) => boolean>(() => false);

export function AppQuestionBlock({ askId, card, reply }: { askId: string; card: BoundedInterviewCard; reply?: BoundedInterviewReply }) {
  const submit = useContext(AppQuestionSubmit);
  return <AppQuestionCard card={card} reply={reply} onSubmit={value => submit(askId, value)} />;
}

export function AppQuestionCard({ card, reply, onSubmit, draftInProgress = false }: {
  card: BoundedInterviewCard;
  reply?: BoundedInterviewReply;
  onSubmit: (reply: BoundedInterviewReply) => boolean;
  draftInProgress?: boolean;
}) {
  const t = useWords();
  const sent = useRef(false);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState<BoundedInterviewReply>();
  const result = reply ?? submitted;
  const locked = !!result;
  const choices = result?.kind === 'answered' ? { ...result.selectedOptions } : result?.kind === 'accept-recommended' ? Object.fromEntries(card.questions.map(q => [q.id, q.recommendedOptionId])) : result ? {} : selected;
  const conditional = (card.conditionalQuestions ?? []).filter(entry => Object.entries(entry.when).every(([id, value]) => choices[id] === value));
  if (result?.kind === 'accept-recommended') {
    for (const entry of conditional) choices[entry.question.id] = entry.question.recommendedOptionId;
  }
  const questions = [...card.questions, ...conditional.map(entry => entry.question)];
  const ready = questions.every(q => !!choices[q.id]);
  const send = (value: BoundedInterviewReply) => {
    if (sent.current || locked) return;
    sent.current = true;
    if (onSubmit(value)) setSubmitted(value);
    else sent.current = false;
  };
  return <section data-elanous-app-question-card className="my-2 w-full max-w-xl rounded-lg border border-border bg-background p-4">
    {draftInProgress && !locked && <p className="mb-3 text-sm text-muted-foreground">{t('Making a draft with the recommendations')}</p>}
    <div className="flex flex-col gap-4">{questions.map(q => <fieldset key={q.id} disabled={locked}>
      <legend className="mb-2 text-sm font-semibold">{q.prompt}</legend>
      <div className="flex flex-wrap gap-2">{q.options.map(option => <button type="button" key={option.id} aria-pressed={choices[q.id] === option.id} onClick={() => setSelected(previous => ({ ...previous, [q.id]: option.id }))} className={`rounded-full border px-3 py-1 text-sm ${choices[q.id] === option.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>{option.label}{option.id === q.recommendedOptionId && ` · ${t('Recommended')}`}</button>)}</div>
    </fieldset>)}</div>
    {card.assumptions.length > 0 && <details className="mt-4"><summary className="cursor-pointer text-sm font-semibold">{t('These assumptions were made')}</summary><ul className="mt-2 flex flex-col gap-2">{card.assumptions.map(a => <li key={a.id} className="text-sm"><span>{result?.kind === 'answered' ? result.editedAssumptions?.[a.id] ?? a.statement : a.statement}</span>{!locked && <button type="button" className="ml-2 underline" onClick={() => setEditing(previous => ({ ...previous, [a.id]: !previous[a.id] }))}>{t('Edit assumption')}</button>}{!locked && editing[a.id] && <input aria-label={`${t('Edit assumption')}: ${a.statement}`} className="mt-2 w-full rounded-md border border-border p-2" value={edits[a.id] ?? a.statement.replace(/^(assumed|user):\s*/, '')} onChange={event => setEdits(previous => ({ ...previous, [a.id]: event.target.value }))} />}</li>)}</ul></details>}
    {!locked && <div className="mt-4 flex flex-wrap gap-2"><button type="button" disabled={!ready} onClick={() => send({ kind: 'answered', selectedOptions: Object.fromEntries(questions.map(q => [q.id, choices[q.id]!])), ...(Object.keys(edits).length ? { editedAssumptions: edits } : {}) })} className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">{t('Build with these choices')}</button><button type="button" onClick={() => send({ kind: 'accept-recommended' })} className="rounded-md border border-border px-3 py-2 text-sm">{t('Decide for me')}</button></div>}
  </section>;
}
