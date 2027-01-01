import { proposeSchedule, type ScheduleProposal } from '../domains/chat-schedule.js';
import type { EventRuleInput } from './store.js';

export interface EventRuleProposal {
  readonly input: Partial<EventRuleInput>;
  readonly summary: string;
  readonly missing: readonly (keyof EventRuleInput)[];
  readonly unsupported?: string;
  readonly schedule?: ScheduleProposal;
}

const textOf = (value: unknown): string => typeof value === 'string' ? value.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 500) : '';
const has = (text: string, terms: readonly string[]): boolean => terms.some((term) => text.toLowerCase().includes(term.toLowerCase()));
const missingFor = (input: Partial<EventRuleInput>): (keyof EventRuleInput)[] => {
  const missing: (keyof EventRuleInput)[] = [];
  if (!input.name) missing.push('name');
  if (!input.trigger) missing.push('trigger');
  if (!input.action) missing.push('action');
  if (input.trigger === 'place' && !input.place) missing.push('place');
  if (input.trigger === 'place' && !input.way) missing.push('way');
  if (input.trigger === 'inside' && !input.inside) missing.push('inside');
  if (input.action === 'work' && !input.sentence) missing.push('sentence');
  return missing;
};

/**
 * Turns a sentence into a proposal only. This is deliberately a small, closed
 * vocabulary: the store remains the authority and no returned property can
 * represent persistence, approval, or activation.
 */
export function proposeEventRule(value: unknown, validate?: (input: EventRuleInput) => void): EventRuleProposal {
  const sentence = textOf(value);
  const unsupported = has(sentence, ['pay', 'payment', 'purchase', '결제', '송금', '돈 보내', '구매'])
    ? 'Payments are not supported yet.' : undefined;
  // Never reinterpret an unsupported request as a different event or action.
  if (unsupported) return { input: {}, summary: unsupported, missing: ['name', 'trigger', 'action'], unsupported };
  if (has(sentence, ['email', 'mail', '메일', '택배'])) {
    const why = 'Mail cannot wake a rule from a sentence yet.';
    return { input: {}, summary: why, missing: ['name', 'trigger', 'action'], unsupported: why };
  }
  const time = sentence.match(/(?:매일|매주|every\s+(?:day|morning|evening))[^0-9]*(\d{1,2})(?::(\d{2}))?\s*(?:시|am|pm)?/i);
  if (time && !unsupported) {
    const hour = Number(time[1]);
    const minute = Number(time[2] ?? 0);
    const scheduled = proposeSchedule({ title: sentence.slice(0, 40), action: { kind: 'prompt', text: sentence }, rule: `${minute} ${hour} * * *` });
    if ('proposal' in scheduled) return { input: {}, summary: 'This is a fixed-time schedule. Review the proposal before setting it.', missing: [], schedule: scheduled.proposal };
    return { input: {}, summary: 'This schedule is not supported yet.', missing: [], unsupported: scheduled.error };
  }

  const input: { -readonly [K in keyof EventRuleInput]?: EventRuleInput[K] } = {};
  if (sentence) input.name = sentence.slice(0, 40);
  if (has(sentence, ['arrive', 'leave', '도착', '떠나', '출발']) && !has(sentence, ['email', 'mail', '메일', 'server', '서버'])) {
    input.trigger = 'place';
    input.place = sentence.match(/(?:at|in|에서)\s+([\p{L}\p{N}][\p{L}\p{N} -]{0,38})/iu)?.[1]?.trim() ?? '';
    input.way = has(sentence, ['leave', '떠나', '출발']) ? 'left' : 'arrived';
  } else if (has(sentence, ['phone', '휴대폰', '전화'])) input.trigger = 'phone';
  else if (has(sentence, ['job', '작업', '일이 끝', '끝나'])) { input.trigger = 'inside'; input.inside = has(sentence, ['failed', '실패']) ? 'job_failed' : 'job_done'; }
  else if (has(sentence, ['mail', 'email', '메일', '택배', 'server', '서버', 'program'])) input.trigger = 'server';

  const saves = has(sentence, ['save', 'saved', 'keep', '갈무리', '저장', '보관']);
  const tells = has(sentence, ['tell', 'notify', '알려', '알림', '말해']);
  const works = has(sentence, ['do', 'run', 'work', '해 줘', '해줘', '실행']);
  if (saves && tells) input.action = 'keep';
  else if (saves) input.action = 'keep';
  else if (tells) input.action = 'notify';
  else if (works) input.action = 'work';
  if (input.action === 'work') input.sentence = sentence;
  if (saves && tells) input.question = 'Tell me about the saved item.';
  if (input.trigger === 'phone' || input.trigger === 'server') input.fields = [];
  if (input.trigger && input.action) input.target = 'here';

  const missing = missingFor(input);
  let explanation: string | undefined = unsupported;
  if (!explanation && !sentence) explanation = 'I need a sentence to understand.';
  else if (!explanation && (!input.trigger || !input.action)) explanation = 'I could not identify a supported event and action yet.';
  // Validate the exact shape without writing a rule. The store is still the
  // authority for all values that are complete enough to check.
  if (!explanation && missing.length === 0 && validate) {
    try { validate(input as EventRuleInput); } catch { explanation = 'This combination is not supported yet.'; }
  }
  return { input, summary: explanation ? `${explanation}` : `I understood this as ${input.trigger} → ${input.action}.`, missing, ...(explanation ? { unsupported: explanation } : {}) };
}
