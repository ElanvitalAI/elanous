import type { AskUserQuestionRequest, AskUserQuestionResult, Question } from '../../ask-user-question/types.js';
import type { BoundedInterviewCard, BoundedInterviewQuestion, BoundedInterviewReply } from './bounded-interview.js';

/** Translate the planning card to the existing single-sheet question transport. */
export function interviewQuestionRequest(card: BoundedInterviewCard): AskUserQuestionRequest {
  const all = [...card.questions, ...(card.conditionalQuestions ?? []).map(entry => entry.question)];
  function convert(question: BoundedInterviewQuestion, when?: Readonly<Record<string, string>>): Question {
    const conditions = when && Object.fromEntries(Object.entries(when).map(([id, optionId]) => {
      const option = all.find(q => q.id === id)?.options.find(o => o.id === optionId);
      if (!option) throw new Error(`Invalid interview condition: ${id}=${optionId}`);
      return [id, option.label];
    }));
    return {
      id: question.id,
      header: question.id.slice(0, 12),
      question: question.prompt,
      options: question.options.map(option => ({ label: option.label, description: option.rationale ?? option.label })),
      recommendedIndex: question.options.findIndex(option => option.id === question.recommendedOptionId),
      includeOther: false,
      ...(conditions ? { visibleWhen: conditions } : {}),
    };
  }
  return { appInterview: card, questions: [...card.questions.map(q => convert(q)), ...(card.conditionalQuestions ?? []).map(entry => convert(entry.question, entry.when))] };
}

/** The sheet returns labels; map only exact, visible single-choice labels back to ids. */
export function interviewQuestionReply(card: BoundedInterviewCard, answer: AskUserQuestionResult): BoundedInterviewReply {
  if (answer.cancelled) return { kind: 'skip' };
  if (answer.interviewReply?.kind === 'accept-recommended') return { kind: 'accept-recommended' };
  if (answer.answeredBy === 'agent') return { kind: 'skip' };
  if (answer.interviewReply?.kind === 'answered') return answer.interviewReply;
  const selected: Record<string, string> = {};
  const add = (q: BoundedInterviewQuestion) => {
    const value = answer.answers[q.id];
    if (typeof value !== 'string') return;
    const option = q.options.find(o => o.label === value);
    if (option) selected[q.id] = option.id;
  };
  for (const question of card.questions) add(question);
  for (const entry of card.conditionalQuestions ?? []) {
    if (Object.entries(entry.when).every(([id, value]) => selected[id] === value)) add(entry.question);
  }
  return { kind: 'answered', selectedOptions: selected };
}
