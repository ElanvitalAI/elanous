'use client';

// PHONE-APP-B — a markdown task list («- [x] Step — state») at phone width: one card, a round mark, the step, and its state at the right.
import { Children, isValidElement, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { usePhoneLook } from '@/lib/phone-look';
import { useWords } from '@/lib/screen-words';

const isBox = (node: ReactNode): boolean => isValidElement<{ type?: string }>(node) && node.type === 'input' && node.props.type === 'checkbox';

/** Only a flat line is a step; a line with a list or a paragraph under it stays as it is written. */
export function StepLine({ className, children }: { className?: string; children?: ReactNode }) {
  const phone = usePhoneLook();
  const t = useWords();
  const kids = Children.toArray(children).filter((kid) => kid !== '\n');
  const box = kids[0];
  const flat = kids.every((kid) => typeof kid === 'string' || (isValidElement(kid) && ['input', 'strong', 'em', 'code', 'a'].includes(String(kid.type))));
  if (!phone || !className?.includes('task-list-item') || !isBox(box) || !flat) return <li className={className}>{children}</li>;
  const done = isValidElement<{ checked?: boolean }>(box) && box.props.checked === true;
  // Markdown leaves the space between the box and the first word.
  const words = kids.slice(1).map((kid, at) => at === 0 && typeof kid === 'string' ? kid.trimStart() : kid);
  const last = words[words.length - 1];
  const cut = typeof last === 'string' ? /^(.*?)\s+[—–]\s+(\S[^—–]{0,23})$/su.exec(last.trimEnd()) : null;
  const name = cut ? [...words.slice(0, -1), cut[1]] : words;
  return <li data-elanous-step={done ? 'done' : 'open'}>
    <span role="img" aria-label={t(done ? 'Done' : 'Not done yet')} className={`flex size-6 shrink-0 items-center justify-center rounded-full ${done ? 'bg-primary text-primary-foreground' : 'border-2 border-[#aeb7cc]'}`}>{done && <Check className="size-4" strokeWidth={2.5} aria-hidden />}</span>
    <span className="min-w-0 flex-1 font-semibold">{name}</span>
    {cut && <span className={`shrink-0 ${done ? 'text-muted-foreground' : 'text-[color:var(--link)]'}`}>{cut[2]}</span>}
  </li>;
}
