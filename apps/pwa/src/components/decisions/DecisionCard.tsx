'use client';

import type { ReactElement } from 'react';
import type { OpenDecision } from '@/lib/decisions-api';

type DecisionCardProps = {
  decision: OpenDecision;
  onChoose: (option: OpenDecision['options'][number]) => void;
  busy: boolean;
  background?: string[];
  deadline?: string;
  recorded?: string;
};

export function DecisionCard(props: DecisionCardProps): ReactElement {
  const { decision, onChoose, busy } = props;
  return (
    <article className="rounded border border-border bg-card p-3" data-decision-card={decision.id}>
      <h3 className="text-sm font-semibold">{decision.title}</h3>
      <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{decision.situation}</p>
      {props.background?.map((line, i) => <p key={i} className="mt-1 text-sm text-muted-foreground">{line}</p>)}
      {props.deadline && <span data-decision-deadline="" className="mt-2 inline-block rounded bg-muted px-2 py-0.5 text-xs">{Date.parse(props.deadline) < Date.now() ? 'Overdue' : `Due ${new Intl.DateTimeFormat('en', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(props.deadline))}`}</span>}
      <div className="mt-3 flex flex-wrap gap-2">
        {decision.options.map(option => (
          <button key={option.id} type="button" disabled={busy} onClick={() => onChoose(option)}
            className="rounded-md border border-border px-2 py-1 text-sm hover:bg-muted disabled:opacity-50">
            {option.label}{'option' in decision.recommendation && decision.recommendation.option === option.id && <span className="ml-1 text-primary">Recommended</span>}
            {option.consequence && <span className="block text-xs text-muted-foreground">{option.consequence}</span>}
          </button>
        ))}
      </div>
      {'why' in decision.recommendation && <p className="mt-2 text-xs text-muted-foreground">{decision.recommendation.why}</p>}
      {props.recorded && <p role="status" className="mt-2 text-xs text-muted-foreground">{props.recorded}</p>}
    </article>
  );
}
