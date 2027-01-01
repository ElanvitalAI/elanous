/**
 * EVERY-QUESTION-RINGS-THE-PHONE — a question of a program, asked through the common door (src/hitl/confirm.ts, question.ts), on the owner's phone. It rings through
 * the one door for notices, with its limits and its night, and is read and answered at `/v1/graph-approvals` like every other question that waits: the sheet of the
 * app and the finger are the ones that are there. It lives as long as the program that asked: after a restart nobody waits for the answer.
 */
import { randomUUID } from 'node:crypto';
import type { AskUserQuestionResult } from '../../ask-user-question/types.js';
import { debug } from '../../debug/log.js';
import { wordsNeedFinger } from '../../graph-runner/needs-finger.js';
import { calledFromHere } from '../../notices/apple-here.js';
import { noticeDoor, noticeHappened, noticeOver, PROGRAM_ASK_KEY } from '../../notices/notice-door.js';
import { noticePolicy } from '../../notices/notice-policy.js';
import type { AppPhoneConfirmationAnswer, AppPhonePrompt, AppPhoneTransport } from './hitl-phone-channel.js';

export const PROGRAM_ASKS = 'program-asks';
const NODE = 'question', KIND = 'event_rule_asks', HOUR = 3_600_000; // not-policy: the unit of «soon_per_hour»

export interface ProgramQuestion {
  readonly runId: string; readonly nodeId: string; readonly since: string; readonly message: string; readonly irreversible: boolean;
  /** Absent: yes or no. Empty: more than a phone can ask at once, so it is read there and answered on the computer. */
  readonly choices?: { readonly key: string; readonly exit: string }[];
}
/** `key`: the key of the phone that answered, for a program that checks who said yes (`authVerify` of confirm.ts). It is never written down. */
type Answer = ({ readonly yes: boolean } | { readonly picked: string }) & { readonly key?: string };
interface Waiting { readonly question: ProgramQuestion; readonly request: string; readonly questionId?: string; readonly done: Promise<Answer | null>; end(answer: Answer | null): void }

const waiting = new Map<string, Waiting>();
let rang: number[] = [];
const byRequest = (request: string): Waiting | undefined => [...waiting.values()].find((one) => one.request === request);

function over(one: Waiting, answer: Answer | null): void {
  if (!waiting.delete(one.question.runId)) return;
  noticeOver(PROGRAM_ASK_KEY + one.question.runId);
  one.end(answer);
}

/** What the person reads is what is signed: all of it stands here. */
function asked(prompt: AppPhonePrompt): Pick<ProgramQuestion, 'message' | 'irreversible' | 'choices'> & { questionId?: string } {
  const irreversible = !prompt.reversible || wordsNeedFinger(prompt.prompt, prompt.detail, prompt.yesLabel, ...(prompt.questions ?? []).flatMap((one) => one.options.flatMap((option) => [option.label, option.description])));
  if (!prompt.questions) return { irreversible, message: [prompt.header, prompt.prompt, prompt.detail].filter((line) => line?.trim()).join('\n') };
  const [only] = prompt.questions, labels = only?.options.map((option) => option.label) ?? [];
  const simple = prompt.questions.length === 1 && !only!.multiSelect && labels.length > 0 && labels.every(Boolean) && new Set(labels).size === labels.length;
  const lines = prompt.questions.flatMap((one) => [one.question, ...one.options.filter((option) => option.description).map((option) => `${option.label}: ${option.description}`)]);
  return { irreversible, message: lines.join('\n'), choices: simple ? labels.map((key) => ({ key, exit: 'answer' })) : [], ...(simple ? { questionId: only!.id } : {}) };
}

export const programQuestions = (): ProgramQuestion[] => [...waiting.values()].map((one) => one.question);
/** false = nobody waits for it any more, or this is no answer to it. */
export function answerProgram(runId: string, yes: boolean, choice?: string, key?: string): boolean {
  const one = waiting.get(runId);
  if (!one || (one.question.choices ? choice === undefined ? yes : !one.question.choices.some(({ key }) => key === choice) : choice !== undefined)) return false;
  over(one, { ...(choice === undefined ? { yes } : { picked: choice }), ...(key ? { key } : {}) });
  return true;
}

export const programPhone: AppPhoneTransport = {
  /** A phone of the owner takes notices of this computer. A headquarters whose notices are closed calls nobody. */
  available: () => { try { return noticeDoor().phonesHere() > 0 && calledFromHere(KIND); } catch { return false; } },
  ring(prompt) {
    // Redelivery of the same in-flight request is not a new question. Replacing it
    // would resolve its original waiter and can ring the phone a second time.
    if (byRequest(prompt.requestId)) return;
    const runId = randomUUID(), now = Date.now(), { questionId, ...what } = asked(prompt);
    let end!: (answer: Answer | null) => void;
    const done = new Promise<Answer | null>((resolve) => { end = resolve; });
    const question: ProgramQuestion = { runId, nodeId: NODE, since: new Date(now).toISOString(), ...what };
    waiting.set(runId, { question, request: prompt.requestId, ...(questionId ? { questionId } : {}), done, end });
    // A program that asks again and again rings a few times in an hour; the rest waits in the lists.
    rang = rang.filter((at) => now - at < HOUR);
    const rings = rang.length < noticePolicy().limits.soon_per_hour;
    if (rings) {
      if (noticeDoor().phoneNight() === 0) rang.push(now); // what is held back for the morning has not rung
      // Its words came from a program: they stand in the app only, never in the notice.
      noticeHappened({ key: PROGRAM_ASK_KEY + runId, kind: KIND, place: `ask:${runId}`, url: '/app/headquarters/', name: prompt.header ?? '', only: 'phone',
        ask: { graphId: PROGRAM_ASKS, runId, nodeId: NODE, since: question.since, irreversible: question.irreversible } });
    }
    debug.log('program-asks', 'asks', { run: runId, kind: prompt.kind, irreversible: question.irreversible, rings });
  },
  async awaitConfirmation(request): Promise<AppPhoneConfirmationAnswer | null> {
    const answer = await byRequest(request)?.done;
    return answer && 'yes' in answer ? { answer: answer.yes, ...(answer.key ? { authToken: answer.key } : {}) } : null;
  },
  async awaitQuestion(request): Promise<AskUserQuestionResult | null> {
    const one = byRequest(request), answer = await one?.done;
    if (!one || !answer) return null;
    return 'picked' in answer ? { answers: { [one.questionId!]: answer.picked }, answeredBy: 'human' } : { answers: {}, cancelled: true, answeredBy: 'human' };
  },
  withdraw(request) { const one = byRequest(request); if (one) over(one, null); },
};
/** Tests and scenes begin with an empty hour. */
export function _forgetProgramAsksForTest(): void { for (const one of waiting.values()) over(one, null); rang = []; }
