'use client';

import type { ReactElement } from 'react';
import type { OpenDecision } from '@/lib/decisions-api';
import { useKorean, useWords } from '@/lib/screen-words';

type DecisionCardProps = {
  decision: OpenDecision;
  onChoose: (option: OpenDecision['options'][number]) => void;
  busy: boolean;
  background?: string[];
  deadline?: string;
  recorded?: string;
  /** A page of its own (not a line in a chat): touch targets of 44 px and larger words. */
  large?: boolean;
};

export function DecisionCard(props: DecisionCardProps): ReactElement {
  const { decision, onChoose, busy, large } = props;
  const t = useWords(), korean = useKorean();
  return (
    <article className="rounded border border-border bg-card p-3" data-decision-card={decision.id}>
      <h3 className={large ? 'break-words text-base font-semibold' : 'text-sm font-semibold'}>{decision.title}</h3>
      <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{decision.situation}</p>
      {props.background?.map((line, i) => <p key={i} className="mt-1 text-sm text-muted-foreground">{line}</p>)}
      {props.deadline && <span data-decision-deadline="" className="mt-2 inline-block rounded bg-muted px-2 py-0.5 text-xs">{Date.parse(props.deadline) < Date.now() ? t('Overdue') : t('Due {when}', { when: new Intl.DateTimeFormat(korean ? 'ko' : 'en', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(props.deadline)) })}</span>}
      <div className="mt-3 flex flex-wrap gap-2">
        {decision.options.map(option => (
          <button key={option.id} type="button" disabled={busy} onClick={() => onChoose(option)}
            className={large ? 'min-h-11 min-w-36 max-w-full flex-1 break-words rounded-xl border border-border px-3 py-2 text-left text-sm font-medium hover:bg-muted disabled:opacity-50' : 'rounded-md border border-border px-2 py-1 text-sm hover:bg-muted disabled:opacity-50'}>
            {option.label}{'option' in decision.recommendation && decision.recommendation.option === option.id && <span className="ml-1 text-primary">{t('Recommended')}</span>}
            {option.consequence && <span className="block text-xs text-muted-foreground">{option.consequence}</span>}
          </button>
        ))}
      </div>
      {'why' in decision.recommendation && <p className="mt-2 text-xs text-muted-foreground">{decision.recommendation.why}</p>}
      {props.recorded && <p role="status" className="mt-2 text-xs text-muted-foreground">{props.recorded}</p>}
    </article>
  );
}
