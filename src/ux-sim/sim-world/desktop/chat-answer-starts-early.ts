// CHAT-ANSWER-STARTS-EARLY — the ordinary answer begins together with the decision whether the question needs outside facts. Nothing of it is seen
// and no tool runs before that decision; when it says «look outside», nothing of it is seen or kept at all. Real: the whole chat turn.
// Synthetic: the AI's stream and the decision (both held open here, so the order is exact and no clock is read).
import assert from 'node:assert/strict';
import { runCoreTurn, type ResearchRunHooks } from '../../../core-turn/run-core-turn.js';
import type { ResearchRouteFields } from '../../../core-turn/research-route.js';
import type { LLMMessage, StreamWithToolsHandlers } from '../../../llm.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'CHAT-ANSWER-STARTS-EARLY', QUESTION = '회의실 이름을 다섯 개 지어줘', URL = 'https://example.org/fact';
const spec = (name: string): LLMToolSpec => ({ name, description: `${name} does one thing.`, parameters: { type: 'object', properties: {} } });
const INSIDE: ResearchRouteFields = { needsFreshFacts: false, needsCitations: false, localOnly: true, reason: 'words' };
const UNSURE: ResearchRouteFields = { needsFreshFacts: false, needsCitations: false, localOnly: false, reason: 'unsure' };
const OUTSIDE: ResearchRouteFields = { needsFreshFacts: true, needsCitations: true, localOnly: false, reason: 'fresh' };
const settle = async (): Promise<void> => { for (let i = 0; i < 50; i += 1) await new Promise(resolve => setImmediate(resolve)); };

/** Loading the chat's parts takes a different number of steps each time, so what must come is waited for by itself. */
const until = async (there: () => boolean, what: string): Promise<void> => { for (let i = 0; i < 20_000 && !there(); i += 1) await new Promise(resolve => setImmediate(resolve)); assert.ok(there(), what); };

interface Call { messages: LLMMessage[]; handlers: StreamWithToolsHandlers; signal?: AbortSignal; end(text: string): void; fail(): void }

/** One chat turn whose AI and whose decision answer only when told to. */
function turn(early: boolean, turnOrigin: 'human' | 'machine' = 'human') {
  const calls: Call[] = [], seen: string[] = [], tools: string[] = [], kept: LLMMessage[][] = [], usage: number[] = [];
  const person = new AbortController();
  let hooks: ResearchRunHooks | undefined, finish = (_: { ok: boolean; output: string; sourceUrls?: string[] }): void => {};
  const result = runCoreTurn({
    sessionId: CELL, messages: [{ role: 'user', content: QUESTION }], userText: QUESTION, tools: [spec('Read'), spec('WebSearch')], signal: person.signal, turnOrigin,
    dispatchTool: async (name) => { tools.push(name); return `${name} ran`; },
    callbacks: {
      onText: (_delta, full) => { seen.push(full); }, onReplaceText: full => { seen.push(full); },
      onTurnComplete: messages => { kept.push(messages); }, onUsage: row => { usage.push(row.outputTokens ?? 0); },
    },
  }, {
    earlyAnswer: early, stallSeat: null,
    stream: (messages, handlers, opts) => new Promise<string>((resolve, reject) => {
      opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      calls.push({ messages, handlers, ...(opts?.signal ? { signal: opts.signal } : {}), end: text => {
        handlers.onTurnComplete?.([{ role: 'assistant', content: text, phase: 'final_answer' }]);
        resolve(text);
      }, fail: () => reject(new Error('the connection broke')) });
    }),
    runResearch: (_request, signal, _admit, _routing, received) => {
      hooks = received;
      return new Promise(resolve => { finish = resolve; signal.addEventListener('abort', () => resolve({ ok: false, output: '' }), { once: true }); });
    },
  });
  return { calls, seen, tools, kept, usage, person, result, asked: () => hooks !== undefined, decide: (route: ResearchRouteFields) => hooks!.onRoute!(route), found: (text: string) => finish({ ok: true, output: text, sourceUrls: [URL] }) };
}
const said = (rows: unknown): string => JSON.stringify(rows);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'The answer begins together with the look-outside decision; before it nothing is shown and no tool runs, and a stopped one leaves nothing',
  async run(ctx) {
    // No look outside: what was ready is shown with the decision, the tool it had asked for runs only then, and there is no second request.
    const a = turn(true); await until(() => a.calls.length === 1 && a.asked(), 'the answer did not begin with the decision');
    a.calls[0]!.handlers.onText('다온, ', '다온, ');
    const read = a.calls[0]!.handlers.dispatchTool('Read', {}, { callId: 'one' }); await settle();
    const before = { seen: [...a.seen], tools: [...a.tools] };
    a.decide(INSIDE); await until(() => a.tools.length === 1, 'the tool did not run after the decision');
    const atDecision = { seen: [...a.seen], tools: [...a.tools] };
    assert.equal(await read, 'Read ran');
    a.calls[0]!.handlers.onText('마루', '다온, 마루'); a.calls[0]!.end('다온, 마루');
    const shown = await a.result;
    ctx.recorder.event('no-look-outside', { before, atDecision, requests: a.calls.length, final: shown.finalText });
    assert.deepEqual([before, atDecision, a.seen, a.calls.length, a.kept.length, shown.finalText, shown.stopReason],
      [{ seen: [], tools: [] }, { seen: ['다온, '], tools: ['Read'] }, ['다온, ', '다온, 마루'], 1, 1, '다온, 마루', 'end_turn']);

    // Look outside: it is stopped; its words, its tool and its messages are nowhere, its cost is counted.
    const b = turn(true); await until(() => b.calls.length === 1 && b.asked(), 'the answer did not begin with the decision');
    b.calls[0]!.handlers.onText('GUESS', 'GUESS'); b.calls[0]!.handlers.onUsage?.({ inputTokens: 5, outputTokens: 7 });
    const refused = b.calls[0]!.handlers.dispatchTool('Read', {}, { callId: 'two' }).then(() => 'ran', () => 'refused'); await settle();
    b.decide(OUTSIDE); await settle();
    const stopped = b.calls[0]!.signal?.aborted;
    b.found(`A fact (${URL})`); await until(() => b.calls.length === 2, 'no answer from what was found');
    const answer = b.calls.at(-1)!;
    answer.handlers.onText(`확인한 답 (${URL})`, `확인한 답 (${URL})`); answer.end(`확인한 답 (${URL})`);
    const outside = await b.result;
    ctx.recorder.event('look-outside', { stopped, tool: await refused, seen: b.seen, usage: b.usage });
    assert.deepEqual([stopped, await refused, b.tools, b.usage], [true, 'refused', [], [7]]);
    assert.ok(outside.finalText.includes('확인한 답'), outside.finalText);
    assert.ok(!/GUESS/u.test(said([b.seen, b.kept, outside, b.calls.slice(1).map(c => c.messages)])), 'a stopped answer left something');

    // Not sure: it answers with one more instruction, so the begun one is put away and the usual request is sent.
    const c = turn(true); await until(() => c.calls.length === 1 && c.asked(), 'the answer did not begin with the decision');
    c.calls[0]!.handlers.onText('GUESS', 'GUESS'); c.decide(UNSURE); await until(() => c.calls.length === 2, 'the usual request was not sent');
    c.calls.at(-1)!.handlers.onText('답', '답'); c.calls.at(-1)!.end('답');
    const unsure = await c.result;
    assert.deepEqual([c.calls[0]!.signal?.aborted, c.calls.length, c.seen, unsure.finalText], [true, 2, ['답'], '답']);

    // The person stops while it is still held: nothing appears. After it is shown: what was seen stays.
    const d = turn(true); await until(() => d.calls.length === 1 && d.asked(), 'the answer did not begin with the decision');
    d.calls[0]!.handlers.onText('GUESS', 'GUESS'); d.person.abort();
    const held = await d.result;
    assert.deepEqual([held.stopReason, d.seen, d.calls[0]!.signal?.aborted], ['aborted', [], true]);
    const e = turn(true); await until(() => e.calls.length === 1 && e.asked(), 'the answer did not begin with the decision');
    e.calls[0]!.handlers.onText('반쯤', '반쯤'); e.decide(INSIDE); await settle(); e.person.abort();
    const half = await e.result;
    assert.deepEqual([half.stopReason, half.finalText, e.seen], ['aborted', '반쯤', ['반쯤']]);

    // Its request fails while held: the usual request is sent after the decision.
    const f = turn(true); await until(() => f.calls.length === 1 && f.asked(), 'the answer did not begin with the decision');
    f.calls[0]!.fail(); await settle(); f.decide(INSIDE); await until(() => f.calls.length === 2, 'the usual request was not sent after a failed one');
    f.calls.at(-1)!.handlers.onText('다시', '다시'); f.calls.at(-1)!.end('다시');
    assert.deepEqual([(await f.result).finalText, f.calls.length, f.seen], ['다시', 2, ['다시']]);

    const off = turn(false); await until(() => off.asked(), 'the decision was not asked for'); await settle();
    assert.equal(off.calls.length, 0, 'switched off, the answer must begin after the decision');
    off.decide(INSIDE); await until(() => off.calls.length === 1, 'no answer after the decision');
    off.calls[0]!.handlers.onText('늦은 답', '늦은 답'); off.calls[0]!.end('늦은 답');
    assert.equal((await off.result).finalText, '늦은 답');
    ctx.recorder.event('off', { requests: off.calls.length });

    // Nobody waits for an automatic turn (an Automation, a notice): it begins after the decision, so nothing is ever paid for and thrown away.
    const auto = turn(true, 'machine'); await until(() => auto.asked(), 'the decision was not asked for'); await settle();
    assert.equal(auto.calls.length, 0, 'an automatic turn began a second answer');
    auto.decide(UNSURE); await until(() => auto.calls.length === 1, 'no answer after the decision');
    auto.calls[0]!.handlers.onText('돌았다', '돌았다'); auto.calls[0]!.end('돌았다');
    assert.deepEqual([(await auto.result).finalText, auto.calls.length], ['돌았다', 1]);
    return { ok: true };
  },
}];
