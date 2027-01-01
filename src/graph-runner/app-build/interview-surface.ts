import { AsyncLocalStorage } from 'node:async_hooks';
import { dispatchAskUserQuestion } from '../../ask-user-question/tool.js';
import type { BoundedInterviewCard, BoundedInterviewReply } from './bounded-interview.js';

const sessions = new AsyncLocalStorage<string>();

/** Keep the originating chat attached to the planning call, including concurrent calls. */
export function withInterviewSession<T>(sessionId: string | undefined, run: () => Promise<T>): Promise<T> {
  return sessionId ? sessions.run(sessionId, run) : run();
}

/** A missing session must not accidentally send a card to another person's surface. */
export function currentInterviewSurface(): { askUser: (card: BoundedInterviewCard, signal?: AbortSignal) => Promise<BoundedInterviewReply>; questions: []; selectionAliases: { payments: 'money' } } | undefined {
  const sessionId = sessions.getStore();
  if (!sessionId) return undefined;
  return { questions: [], selectionAliases: { payments: 'money' }, askUser: async (card, signal) => {
    const lines = card.assumptions.map(item => [
      `${item.id}: ${item.statement}`,
      item.why ? `Why: ${item.why}` : '',
      item.leaveWhen ? `Change it when: ${item.leaveWhen}` : '',
    ].filter(Boolean).join('\n')).join('\n\n');
    const response = await dispatchAskUserQuestion({ questions: [{ id: 'assumptions', header: 'Assumptions',
      question: `${lines}\n\nAccept these assumptions, or choose Other and enter changes as one ID=value per line (for example a1=New form).`,
      options: [{ label: 'Accept assumptions', description: 'Use these assumptions in the plan.' },
        { label: 'Cancel', description: 'Stop planning without accepting.' }], includeOther: true }] }, { sessionId, signal });
    const result = response.result;
    if (!result || result.cancelled || signal?.aborted) throw new Error('APP_BUILD_ASSUMPTIONS_NOT_ANSWERED');
    const choice = result.answers.assumptions;
    if (choice === 'Accept assumptions') return { kind: 'accept-recommended' };
    if (choice !== 'Other') throw new Error('APP_BUILD_ASSUMPTIONS_NOT_ACCEPTED');
    const text = result.otherText?.assumptions;
    if (!text?.trim()) throw new Error('APP_BUILD_ASSUMPTION_EDIT_INVALID');
    const editedAssumptions: Record<string, string> = {};
    for (const line of text.split('\n')) {
      const match = /^(a[1-9]\d*)\s*=\s*(\S.*)$/u.exec(line.trim());
      if (!match || !card.assumptions.some(item => item.id === match[1]) || Object.hasOwn(editedAssumptions, match[1]!))
        throw new Error('APP_BUILD_ASSUMPTION_EDIT_INVALID');
      editedAssumptions[match[1]!] = match[2]!.trim();
    }
    return { kind: 'answered', editedAssumptions };
  } };
}
