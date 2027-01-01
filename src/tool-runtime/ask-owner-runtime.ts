// ask_owner — a program of this computer asks its owner, on the phone and on the open page: `POST /v1/tools/ask_owner/call` with `{ args: { question } }`.
// Without `options` it is a yes or no. The question waits as long as a person needs who is not looking at the phone, and it goes away with the program that asked.
// 세 얼굴: 관측 = `program-asks` (no word of the question) / 판단 근거 = `reversible`: not said means the finger / 인계 = `answer: null`, and the program decides.
import { randomUUID } from 'node:crypto';
import { requestConfirmation } from '../hitl/confirm.js';
import { requestQuestion } from '../hitl/question.js';
import type { ToolRuntime } from './types.js';

const MINUTES_MAX = 60; // not-policy: what a program may ask for; it says `minutes` itself
/** `answer`: `yes`, `no`, or the label that was picked. `null`: nobody answered in time. */
export type OwnerSaid = { readonly output: string; readonly answer: string | null; readonly by: string };

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export const askOwnerRuntime: ToolRuntime<Record<string, unknown>, OwnerSaid> = {
  id: 'ask_owner',
  spec: {
    name: 'ask_owner',
    description: 'Ask the owner of this computer. Without options it is a yes or no. Returns answer: yes, no, the picked label, or null when nobody answered in time.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string' }, header: { type: 'string' }, detail: { type: 'string', description: 'What exactly will be done, in full.' },
        options: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'], additionalProperties: false } },
        reversible: { type: 'boolean', description: 'Say true only for what can be taken back. Otherwise a yes on the phone needs the finger.' },
        minutes: { type: 'number', minimum: 1, maximum: MINUTES_MAX, description: `How long the question waits. Not said: ten where it rings a phone, two where it does not.` },
      },
      required: ['question'], additionalProperties: false,
    },
  },
  async run(args, ctx) {
    const question = text(args.question), header = text(args.header), detail = text(args.detail), reversible = args.reversible === true, given = args.minutes;
    if (!question) throw new Error('question: words are needed');
    if (given !== undefined && (typeof given !== 'number' || !(given >= 1 && given <= MINUTES_MAX))) throw new Error(`minutes: 1 to ${MINUTES_MAX}`);
    const options = args.options === undefined ? null : Array.isArray(args.options) ? args.options.map((one) => ({ label: text(one?.label), description: text(one?.description) })) : [];
    if (options && (options.length < 2 || options.length > 4 || options.some((one) => !one.label) || new Set(options.map((one) => one.label)).size < options.length)) throw new Error('options: 2 to 4 with different labels');
    // The program is gone (`signal`): nobody would hear the answer, so the question leaves the phone, the page and every messenger at once.
    // How long: what the program says, else what the place needs where it arrives (ConfirmChannel.waitsMs).
    const how = { requestId: `ask-owner-${randomUUID()}`, ...(given === undefined ? {} : { timeoutMs: given * 60_000 }), ...(ctx?.signal ? { signal: ctx.signal } : {}) };
    const said = (answer: string | null, by: string): OwnerSaid => ({ output: answer ?? 'nobody answered', answer, by });
    if (options) {
      const got = await requestQuestion({ ...how, request: { questions: [{ id: 'answer', header, question: [question, detail].filter(Boolean).join('\n'), options, includeOther: false, ...(reversible ? { impact: 'low' as const } : {}) }] } });
      const picked = got.result.answers.answer;
      return said(typeof picked === 'string' ? picked : null, got.channel);
    }
    const got = await requestConfirmation({ ...how, prompt: question, ...(header ? { header } : {}), ...(detail ? { detail } : {}), reversible });
    return got.channel === 'timeout' || got.channel === 'all-failed' ? said(null, got.channel) : said(got.answer === true ? 'yes' : 'no', got.channel);
  },
};
