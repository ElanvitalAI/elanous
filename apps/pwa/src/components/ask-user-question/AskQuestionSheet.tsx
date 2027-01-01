// AskQuestionSheet.tsx — PWA native modal for inbound
// `elanous/ask/request` extMethod (M4 of PLAN-ask-user-question-cross-
// surface-2026-05-13).
//
// shadcn `<Dialog>` 위에 single/multi-select option list + "Other" free-
// form input + Submit / Cancel / "Chat about this" 셋. Sheet 결과 wire
// 는 iOS / TUI 와 동일 — `cancelled: true` 가 cancel + "Chat about this"
// 공통 (composer prefill 은 ChatLayout 의 client-side 헬퍼).

'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { screenWords, useKorean, type Words } from '@/lib/screen-words';
import {
  ASK_OTHER_LABEL,
  type AskQuestion,
  type AskQuestionOption,
  type AskQuestionRows,
  type AskUserQuestionRequest,
  type AskUserQuestionResult,
  type AnswerValue,
} from '@/lib/elanous-ask-extensions';

export interface AskQuestionSheetProps {
  /** Server-pushed request. null while idle (nothing to show). */
  request: AskUserQuestionRequest | null;
  /** Submit handler — result has cancelled:false. */
  onSubmit: (result: AskUserQuestionResult) => void;
  /** Cancel handler — close button / Esc / overlay click. */
  onCancel: () => void;
  /** "Chat about this" handler. Sheet emits cancelled:true via onCancel
   *  AFTER calling this; this hook handles composer focus + prefill. */
  onChatAboutThis: () => void;
  /** Optional override for the submit button label (e.g. "Create as is"). */
  submitLabel?: string;
}

export function AskQuestionSheet({
  request,
  onSubmit,
  onCancel,
  onChatAboutThis,
  submitLabel,
}: AskQuestionSheetProps) {
  return (
    <Dialog open={request !== null && !request.appInterview} onOpenChange={(open: boolean) => { if (!open && !request?.appInterview) onCancel(); }}>
      <DialogContent className="max-w-2xl">
        {request && !request.appInterview ? (
          <AskQuestionSheetBody
            request={request}
            onSubmit={onSubmit}
            onCancel={onCancel}
            onChatAboutThis={onChatAboutThis}
            submitLabel={submitLabel}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** The words around a question: Korean on a Korean screen and also around a Korean question on a screen of another language. */
function useCardWords(questions: readonly AskQuestion[]): Words {
  const korean = useKorean() || questions.some((q) => /[가-힣]/u.test(`${q.header} ${q.question}`));
  return useCallback((text, values) => screenWords(text, korean, values), [korean]);
}

/** How long the ticked rows are together. Rows may overlap: a second is counted once. */
export function tickedLength(rows: AskQuestionRows, ticked: ReadonlySet<string>): number {
  let at = -Infinity, sum = 0;
  for (const [from, to] of rows.items.flatMap((row) => (ticked.has(row.id) && row.span ? [row.span] : [])).sort((a, b) => a[0] - b[0])) {
    sum += Math.max(0, to - Math.max(from, at));
    at = Math.max(at, to);
  }
  return sum;
}

interface InternalProps {
  request: AskUserQuestionRequest;
  onSubmit: (result: AskUserQuestionResult) => void;
  onCancel: () => void;
  onChatAboutThis: () => void;
  submitLabel?: string;
}

/** Exported for its test: the dialog around it draws into a portal. */
export function AskQuestionSheetBody({
  request,
  onSubmit,
  onCancel,
  onChatAboutThis,
  submitLabel,
}: InternalProps) {
  const t = useCardWords(request.questions);
  const sent = useRef(false);
  const recommended = request.questions.map(q => Number.isInteger(q.recommendedIndex) ? q.options[q.recommendedIndex!] : undefined);
  const canRecommend = recommended.length > 0 && recommended.every(option => !!option);
  const useRecommended = () => {
    if (sent.current || !canRecommend) return;
    sent.current = true;
    const answers: Record<string, AnswerValue> = {};
    request.questions.forEach((q, i) => { answers[q.id] = q.multiSelect ? [recommended[i]!.label] : recommended[i]!.label; });
    onSubmit({ answers, answeredBy: 'agent' });
  };
  /** question.id → selected labels. multi-select 시 Set 처럼 다중 · single
   *  은 1 원소. Other 선택은 `ASK_OTHER_LABEL` sentinel 로 표현. */
  const [selections, setSelections] = useState<Record<string, Set<string>>>(() =>
    Object.fromEntries(request.questions.map((q) => [q.id, new Set<string>()])),
  );
  /** question.id → 자유 입력 텍스트. Other row 가 active 일 때만 의미. */
  const [otherTexts, setOtherTexts] = useState<Record<string, string>>({});
  /** multi-select 의 Other toggle (single 은 selections 안에 ASK_OTHER_LABEL 으로 표현). */
  const [otherActive, setOtherActive] = useState<Record<string, boolean>>({});

  /** question.id → ids of the ticked rows, for a question with a table to press. */
  const [ticked, setTicked] = useState<Record<string, ReadonlySet<string>>>(() =>
    Object.fromEntries(request.questions.flatMap((q) => (q.rows ? [[q.id, new Set(q.rows.items.filter((row) => row.ticked).map((row) => row.id))]] : []))),
  );
  const pressRow = (q: AskQuestion, id: string): void => setTicked((prev) => {
    const next = new Set(prev[q.id]);
    if (!next.delete(id)) next.add(id);
    return { ...prev, [q.id]: next };
  });
  const headOf = (q: AskQuestion): string => (q.rows ? `${q.rows.lead}\n${tallyOf(q.rows, ticked[q.id]!)}` : q.question.split('\n', 1)[0]!);

  const visibleQuestions = request.questions.filter((q) => !q.visibleWhen ||
    Object.entries(q.visibleWhen).every(([id, label]) => selections[id]?.has(label)));
  const navigationTitle = visibleQuestions.length === 1
    ? visibleQuestions[0]!.header
    : t('Pick options');

  const canSubmit = useMemo(() => {
    for (const q of visibleQuestions) {
      const sel = selections[q.id] ?? new Set();
      const other = isOtherActive(q, selections, otherActive);
      if (sel.size === 0 && !other) return false;
    }
    return true;
  }, [visibleQuestions, selections, otherActive]);

  function isSelected(qId: string, label: string): boolean {
    return selections[qId]?.has(label) ?? false;
  }

  function toggle(q: AskQuestion, label: string): void {
    setSelections((prev) => {
      const next = { ...prev };
      const set = new Set(next[q.id] ?? []);
      if (q.multiSelect) {
        if (set.has(label)) set.delete(label);
        else set.add(label);
      } else {
        // single-select — replace + deactivate Other
        set.clear();
        set.add(label);
        setOtherActive((p) => ({ ...p, [q.id]: false }));
      }
      next[q.id] = set;
      return next;
    });
  }

  function toggleOther(q: AskQuestion): void {
    if (q.multiSelect) {
      setOtherActive((prev) => ({ ...prev, [q.id]: !(prev[q.id] ?? false) }));
    } else {
      setSelections((prev) => {
        const next = { ...prev };
        next[q.id] = new Set([ASK_OTHER_LABEL]);
        return next;
      });
    }
  }

  function handleSubmit(): void {
    const answers: Record<string, AnswerValue> = {};
    const otherText: Record<string, string> = {};
    for (const q of visibleQuestions) {
      const sel = Array.from(selections[q.id] ?? []);
      const other = isOtherActive(q, selections, otherActive);
      if (other && !sel.includes(ASK_OTHER_LABEL)) sel.push(ASK_OTHER_LABEL);
      if (sel.length === 0) continue;
      if (q.multiSelect) {
        answers[q.id] = sel;
      } else {
        answers[q.id] = sel[0]!;
      }
      if (sel.includes(ASK_OTHER_LABEL)) {
        const text = (otherTexts[q.id] ?? '').trim();
        if (text.length > 0) otherText[q.id] = text;
      }
    }
    const result: AskUserQuestionResult = { answers };
    if (Object.keys(otherText).length > 0) result.otherText = otherText;
    const rows = visibleQuestions.filter((q) => q.rows).map((q) => [q.id, q.rows!.items.filter((row) => ticked[q.id]!.has(row.id)).map((row) => row.id)] as const);
    if (rows.length) result.ticked = Object.fromEntries(rows);
    onSubmit(result);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{navigationTitle}</DialogTitle>
        {visibleQuestions.length === 1 ? (
          <DialogDescription className="whitespace-pre-line" aria-live="polite">{headOf(visibleQuestions[0]!)}</DialogDescription>
        ) : (
          <DialogDescription>{t('{count} questions', { count: visibleQuestions.length })}</DialogDescription>
        )}
      </DialogHeader>

      <div className="max-h-[60vh] overflow-y-auto pr-2">
        <div className="flex flex-col gap-6 py-2">
          {visibleQuestions.map((q) => (
            <QuestionSection
              key={q.id}
              question={q}
              // The first line of one question stays above; a table under it scrolls with the choices.
              shown={q.rows ? (visibleQuestions.length > 1 ? headOf(q) : '') : visibleQuestions.length > 1 ? q.question : q.question.split('\n').slice(1).join('\n').trim()}
              ticked={ticked[q.id]}
              onRow={(id) => pressRow(q, id)}
              t={t}
              isSelected={(label) => isSelected(q.id, label)}
              onToggle={(label) => toggle(q, label)}
              otherActive={isOtherActive(q, selections, otherActive)}
              onToggleOther={() => toggleOther(q)}
              otherText={otherTexts[q.id] ?? ''}
              onOtherText={(text) => setOtherTexts((prev) => ({ ...prev, [q.id]: text }))}
            />
          ))}
        </div>
      </div>

      <DialogFooter className="flex-wrap gap-2 sm:justify-between">
        <Button
          variant="ghost"
          onClick={onChatAboutThis}
          aria-label={t('Chat about this')}
        >
          💬 {t('Chat about this')}
        </Button>
        <div className="flex gap-2">
          {canRecommend && <Button variant="outline" onClick={useRecommended}>{t('Use recommended answers')}</Button>}
          <Button variant="outline" onClick={onCancel}>{t('Cancel')}</Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>{t(submitLabel ?? 'Submit')}</Button>
        </div>
      </DialogFooter>
    </>
  );
}

interface QuestionSectionProps {
  question: AskQuestion;
  shown: string;
  ticked?: ReadonlySet<string>;
  onRow: (id: string) => void;
  t: Words;
  isSelected: (label: string) => boolean;
  onToggle: (label: string) => void;
  otherActive: boolean;
  onToggleOther: () => void;
  otherText: string;
  onOtherText: (t: string) => void;
}

function QuestionSection(props: QuestionSectionProps) {
  const { question: q, t } = props;
  return (
    <section className="flex flex-col gap-2">
      {/* Per-question header — chip + question text. Single-question
          mode 에서는 DialogHeader 의 description 과 중복되지만 multi-
          question wizard 진입 시 visual consistency 를 위해 둠. */}
      {props.question.id !== '' ? (
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
            {q.header}
          </span>
          {q.multiSelect ? (
            <span className="text-xs text-muted-foreground">{t('Choose one or more')}</span>
          ) : null}
        </div>
      ) : null}
      {props.shown && <p className="text-sm whitespace-pre-line">{props.shown}</p>}
      {q.rows && (
        <div className="flex flex-col divide-y divide-border rounded-md border border-border">
          {q.rows.items.map((row) => {
            const on = props.ticked?.has(row.id) ?? false;
            return (
              <button key={row.id} type="button" role="checkbox" aria-checked={on} onClick={() => props.onRow(row.id)}
                className="flex min-h-11 items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/40">
                <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40'}`}>{on ? '✓' : null}</span>
                <span className={on ? '' : 'text-muted-foreground'}>{row.text}</span>
              </button>
            );
          })}
        </div>
      )}
      {q.rows?.after && <p className="text-xs text-muted-foreground whitespace-pre-line">{q.rows.after}</p>}
      <div className="flex flex-col gap-1.5">
        {q.options.map((opt, index) => (
          <OptionRow
            key={opt.label}
            t={t}
            multi={q.multiSelect ?? false}
            option={opt}
            recommended={index === q.recommendedIndex}
            selected={props.isSelected(opt.label)}
            onToggle={() => props.onToggle(opt.label)}
          />
        ))}
        {(q.includeOther ?? true) ? (
          <>
            <OptionRow
              t={t}
              multi={q.multiSelect ?? false}
              option={{ label: t('Other'), description: t('Type your own response') }}
              selected={props.otherActive}
              onToggle={props.onToggleOther}
            />
            {props.otherActive ? (
              <Input
                value={props.otherText}
                onChange={(e) => props.onOtherText(e.target.value)}
                placeholder={t('Type your own response')}
                aria-label={t('Type your own response')}
                className="ml-8"
              />
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

interface OptionRowProps {
  multi: boolean;
  option: AskQuestionOption;
  selected: boolean;
  recommended?: boolean;
  t: Words;
  onToggle: () => void;
}

function OptionRow({ multi, option, selected, recommended, t, onToggle }: OptionRowProps) {
  return (
    <button
      type="button"
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={selected}
      onClick={onToggle}
      className={`
        flex items-start gap-3 rounded-md border p-3 text-left
        transition-colors
        ${selected ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/40'}
      `}
    >
      <span
        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center ${
          multi ? 'rounded' : 'rounded-full'
        } border ${
          selected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40'
        }`}
        aria-hidden="true"
      >
        {selected ? (multi ? '✓' : '●') : null}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{option.label}{recommended ? ` (${t('Recommended')})` : null}</span>
        <span className="text-sm text-muted-foreground">{option.description}</span>
        {option.preview ? (
          <span className="mt-1 rounded bg-muted/40 px-2 py-1 text-xs font-mono text-muted-foreground">
            {option.preview}
          </span>
        ) : null}
      </span>
    </button>
  );
}

const tallyOf = (rows: AskQuestionRows, ticked: ReadonlySet<string>): string =>
  rows.tally.replace('{count}', String(ticked.size)).replace('{length}', tickedLength(rows, ticked).toFixed(1));

function isOtherActive(
  q: AskQuestion,
  selections: Record<string, Set<string>>,
  otherActive: Record<string, boolean>,
): boolean {
  if (q.multiSelect) return otherActive[q.id] ?? false;
  return selections[q.id]?.has(ASK_OTHER_LABEL) ?? false;
}
