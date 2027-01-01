// WIDGET-SUMS — the last reading of an answer with a table, a bill, a chart or a calculator in it (src/widget-sums): sums are made again as
// soon as a block is whole; what cannot be put right from its parts is asked of the same model once, that block only; what stays open says so
// in one line. An answer without such a block goes through as it comes, with no wait and no request.
import { AsyncLocalStorage } from 'node:async_hooks';
import { debug } from '../debug/log.js';
import type { LLMMessage } from '../llm.js';
import { checkAnswer, mayHoldWidget, repairedBody, repairQuestion, writtenSoFar, type CheckedWidget } from '../widget-sums/check-answer.js';
import { drawsInChat } from './chat-shows.js';

export type AskAgain = (question: { readonly system: string; readonly user: string }, signal: AbortSignal, model?: string) => Promise<string>;
const MOST_ASKED = 6; // not-policy: one question for each block, all at the same time; an answer with more of them keeps the line under the rest
const ASK_MS = 25_000; // not-policy: a block is short; later than this the line is the better answer

/** The model of the turn, without tools: the one chosen for it, or the configured one when the turn chose none. */
export const askSameModel: AskAgain = async (question, signal, model) => {
  const { streamLLM } = await import('../llm.js');
  return streamLLM([{ role: 'system', content: question.system }, { role: 'user', content: question.user }], () => {}, { maxTokens: 4_000, signal, ...(model ? { model } : {}) }); // not-policy: one block of an answer
};

/** The model's second try for the blocks that stayed open: what it wrote for each. A failed or late question leaves the block as it is. */
export async function askForOpenBlocks(widgets: readonly CheckedWidget[], ask: AskAgain, stopped: () => boolean, model?: string): Promise<Map<string, string>> {
  const answers = new Map<string, string>();
  const open = widgets.filter((one) => one.state === 'unsure').slice(0, MOST_ASKED);
  await Promise.all(open.map(async (widget) => {
    const ctrl = new AbortController();
    let late: ReturnType<typeof setTimeout> | undefined, watch: ReturnType<typeof setInterval> | undefined;
    try {
      const answer = await Promise.race([ask(repairQuestion(widget), ctrl.signal, model), new Promise<string>((done) => {
        late = setTimeout(() => done(''), ASK_MS); // wait-reason: the model has this long for one block, then the line stays
        watch = setInterval(() => { if (stopped()) done(''); }, 250); // interval: a person who stops the answer does not wait for this
      })]);
      const body = stopped() ? null : repairedBody(widget.kind, answer);
      if (body !== null) answers.set(widget.raw, body);
    } catch (error) {
      debug.log('acp.turn', 'answer-sums-ask-failed', { kind: widget.kind, error: String(error).slice(0, 160) }, { level: 'warn' });
    } finally { clearTimeout(late); clearInterval(watch); ctrl.abort(); }
  }));
  return answers;
}

function textsOf(messages: readonly LLMMessage[], change: (text: string) => string): LLMMessage[] {
  return messages.map((message) => {
    if (message.role !== 'assistant') return message;
    if (typeof message.content === 'string') { const next = change(message.content); return next === message.content ? message : { ...message, content: next }; }
    if (!Array.isArray(message.content)) return message;
    return { ...message, content: message.content.map((block) => (block.type === 'text' ? { ...block, text: change(block.text) } : block)) } as LLMMessage;
  });
}

/** The messages of a finished turn with their sums read again; `answers` are kept so that the screen and the saved answer say the same. */
export async function settleMessages(messages: LLMMessage[], opts: SettleOptions): Promise<Settled> {
  try { return await settled(messages, opts); } catch (error) {
    // The answer is worth more than its check: it is saved as it was written.
    debug.log('acp.turn', 'answer-sums-failed', { sessionId: opts.sessionId, error: String(error).slice(0, 160) }, { level: 'warn' });
    return { messages, answers: new Map() };
  }
}
interface Settled { messages: LLMMessage[]; answers: Map<string, string> }
interface SettleOptions { readonly sessionId: string; readonly ask: AskAgain; readonly model?: string; readonly stopped: () => boolean; readonly marked?: () => void }
async function settled(messages: LLMMessage[], opts: SettleOptions): Promise<Settled> {
  const widgets: CheckedWidget[] = [];
  let answers = new Map<string, string>();
  textsOf(messages, (text) => { if (mayHoldWidget(text)) widgets.push(...checkAnswer(text, { ended: true }).widgets); return text; });
  if (!widgets.length) return { messages, answers };
  if (widgets.some((one) => one.state === 'unsure') && !opts.stopped()) { opts.marked?.(); answers = await askForOpenBlocks(widgets, opts.ask, opts.stopped, opts.model); }
  const states: string[] = [];
  const next = textsOf(messages, (text) => { const checked = checkAnswer(text, { ended: true, answers }); states.push(...checked.widgets.map((one) => `${one.kind}:${one.state}`)); return checked.text; });
  debug.log('acp.turn', 'answer-sums', { sessionId: opts.sessionId, blocks: states, wrong: widgets.reduce((sum, one) => sum + one.wrong, 0), asked: Math.min(MOST_ASKED, widgets.filter((one) => one.state === 'unsure').length) });
  return { messages: next, answers };
}

interface TurnLike {
  readonly sessionId: string; readonly promptMeta?: Readonly<Record<string, unknown>>; isAborted(): boolean; push(chunk: string): Promise<void>;
  pushWithMeta(chunk: string, meta?: Record<string, unknown>): Promise<void>;
}
/** true when a message holds a block with sums; without one nothing below runs and the answer is saved at once. */
export const holdsSums = (messages: readonly LLMMessage[]): boolean => {
  let found = false;
  textsOf(messages, (text) => { found ||= mayHoldWidget(text); return text; });
  return found;
};
type Keep = (messages: LLMMessage[]) => void;
const running = new AsyncLocalStorage<{ readonly settle: (messages: LLMMessage[], keep: Keep) => void; model?: string }>();
/** The model that was chosen for the running turn; the bridge says it, a later question about a block goes to the same one. */
export function noteTurnModel(model: string | undefined): void { const turn = running.getStore(); if (turn && model) turn.model = model; }
/** Saves the finished messages of a turn, their sums read again. The core does not wait for its hook, so the turn itself waits (below). */
export function keepWithSums(messages: LLMMessage[], keep: Keep): void {
  const turn = running.getStore();
  if (turn && holdsSums(messages)) turn.settle(messages, keep); else keep(messages);
}

export function withAnswerSums<T extends TurnLike>(run: (turn: T) => Promise<void>, ask: AskAgain = askSameModel): (turn: T) => Promise<void> {
  return async (turn) => {
    if (!drawsInChat(turn.promptMeta)) return run(turn);
    let said = '', sent = '', answers: ReadonlyMap<string, string> = new Map(), state: 'writing' | 'marked' | 'ended' = 'writing';
    const known = new Map<string, unknown>();
    const show = async (): Promise<void> => {
      const next = checkAnswer(state === 'writing' ? writtenSoFar(said) : said, { ended: state !== 'writing', writing: state === 'writing', answers, known }).text;
      if (next === sent || (state === 'writing' && sent.startsWith(next))) return;
      const more = next.startsWith(sent) ? next.slice(sent.length) : null;
      sent = next;
      if (more !== null) await turn.push(more);
      else await turn.pushWithMeta(next, { elanous: { textOperation: 'replace' } });
    };
    const watched: T = Object.assign(Object.create(turn) as T, {
      push: (chunk: string): Promise<void> => {
        said += chunk;
        if (!chunk || (sent.length + chunk.length === said.length && !mayHoldWidget(said))) { sent += chunk; return turn.push(chunk); }
        return show();
      },
      pushWithMeta: (chunk: string, meta?: Record<string, unknown>): Promise<void> => {
        if ((meta?.elanous as Record<string, unknown> | undefined)?.textOperation !== 'replace') return turn.pushWithMeta(chunk, meta);
        said = chunk;
        sent = mayHoldWidget(chunk) ? checkAnswer(writtenSoFar(chunk), { writing: true, known }).text : chunk;
        return turn.pushWithMeta(sent, meta);
      },
    });
    let saving: Promise<void> | undefined;
    const settle = (messages: LLMMessage[], keep: Keep): void => {
      saving = settleMessages(messages, { sessionId: turn.sessionId, ask, model: store.model, stopped: () => turn.isAborted(), marked: () => { state = 'marked'; void show(); } }).then(async (done) => {
        answers = done.answers;
        state = 'ended';
        keep(done.messages);
        if (mayHoldWidget(said)) await show();
      });
    };
    const store: { settle: typeof settle; model?: string } = { settle };
    try { await running.run(store, () => run(watched)); } finally {
      await saving;
      // A stopped or failed answer: what was held back is shown, checked.
      if (state === 'writing' && said !== sent && mayHoldWidget(said)) { state = 'ended'; await show(); }
    }
  };
}

/** The prompt road's words: `(delta, full)`, where an empty delta with another `full` replaces what is shown. A total waits for its table. */
export function sumsOnText(emit: (delta: string, full: string) => void): { onText(delta: string, full: string): void; end(text: string, answers?: ReadonlyMap<string, string>): void } {
  const known = new Map<string, unknown>();
  let sent = '', raw = '';
  const show = (next: string): void => {
    if (sent.startsWith(next)) return; // the start of a table is held until its next row is whole
    const more = next.startsWith(sent) ? next.slice(sent.length) : '';
    sent = next;
    emit(more, next);
  };
  return {
    onText(delta, full) {
      const other = !full.startsWith(raw);
      raw = full;
      if (!mayHoldWidget(full)) { sent = full; emit(delta, full); return; }
      const next = checkAnswer(writtenSoFar(full), { writing: true, known }).text;
      if (other) { sent = next; emit(delta && next, next); return; } // the next answer of the turn, or this one written anew
      show(next);
    },
    end(text, answers) { if (raw && mayHoldWidget(text)) show(checkAnswer(text, { ended: true, known, ...(answers ? { answers } : {}) }).text); },
  };
}
