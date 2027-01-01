// One question of a request to the person's own model. When no model answers, streamLLM hands that news back as text (or the network throws); a request
// then failed with «JSON Parse error» after three minutes of silence. Here it becomes one sentence the person can act on.
import { debug } from '../debug/log.js';
import { internet } from './internet.js';
import type { Thinking } from './planner.js';
import { allBut, NO_WORDS_ONLY_BRAIN, secondBrains } from '../llm/words-only.js';
import { firstToSpeak, SILENT_AFTER_MS, type Brain } from './two-brains.js';

export const NO_ANSWER = 'AI 가 답하지 않습니다. 인터넷 연결과 AI 구독을 확인한 뒤 다시 시켜 주세요.';
export const INTERNET_AWAY = '인터넷이 잠깐 끊겼어요. 돌아오면 다시 말씀해 주세요.';
/** Why a request failed, in words that fit on any screen. Everything else a request says about its end may be private. */
export const plainWhy = (summary: string): string | undefined => [INTERNET_AWAY, NO_ANSWER, NO_WORDS_ONLY_BRAIN, GUEST_NO_ANSWER, GUEST_TOO_LONG, GUEST_MANY].find((said) => summary.includes(said));
const DEVICE_WAIT_MS = 20_000; // not-policy: somebody stands in front of the device; a brief answer has begun within 5 s in every run measured on 12-29
const NO_WAY = /ENETUNREACH|EHOSTUNREACH|ENETDOWN|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ConnectionRefused|FailedToOpenSocket|Unable to connect|fetch failed/u;

export type Stream = typeof import('../llm.js').streamLLM;

export async function askModel(prompt: string, tier: 'best' | 'better', thinking?: Thinking, stream?: Stream, isAway: () => Promise<boolean> = internet.isAway, soFar?: (written: string) => void, wordsOnly = false): Promise<string> {
  const { tierModel } = await import('../llm/model-defaults.js'), ask = stream ?? (await import('../llm.js')).streamLLM;
  const gone = async (detail: string): Promise<Error> => { debug.log('exec-requests', 'model-gave-no-answer', { tier, detail: detail.slice(0, 300) }); return new Error(await isAway() ? INTERNET_AWAY : NO_ANSWER); };
  let text: string, begun = false;
  try {
    text = await ask([{ role: 'user', content: prompt }], (_part, whole) => { begun ||= !!whole; soFar?.(whole); }, { model: tierModel(tier), ...(wordsOnly ? { wordsOnly } : {}), ...(thinking ? { reasoningEffort: thinking, streamIdleTimeoutMs: DEVICE_WAIT_MS } : {}) });
  } catch (error) {
    const code = String((error as NodeJS.ErrnoException)?.code ?? ''), said = error instanceof Error ? error.message : String(error);
    throw said.startsWith('[LLM PROVIDER ') || NO_WAY.test(code) || NO_WAY.test(said) || (begun && await isAway()) /* cut in the middle: the words of a cut stream are many */ ? await gone(`${code} ${said}`) : error;
  }
  if (text.startsWith('[LLM PROVIDER ')) throw await gone(text);
  return text;
}

/** Said after both brains were silent. */
export const GUEST_NO_ANSWER = '지금은 답이 늦어지고 있어요. 옆에 있는 분께 말씀해 주세요. Please ask one of the hosts.';
/** Said when no turn came in time (guest-turns.ts). */
export const GUEST_MANY = '지금 부탁이 많아요. 조금 뒤에 다시 말씀하시거나 옆에 있는 분께 말씀해 주세요. Please ask one of the hosts.';
/** Said when the time of a wish is over (guest-time.ts). */
export const GUEST_TOO_LONG = '너무 오래 걸려서 여기서 마쳤어요. 한 번 더 말씀하시거나 옆에 있는 분께 말씀해 주세요. Please ask one of the hosts.';

/** The brain that is asked when the first says nothing: ready on this computer, on a login, of another company. */
export async function secondForGuests(first: string): Promise<string | undefined> {
  const { PROVIDERS } = await import('../llm.js'), { testFakeLlmDefaultSelected } = await import('../ux-sim/fake-llm.js');
  if (testFakeLlmDefaultSelected()) return undefined; // a played world never reaches a real login
  return secondBrains(first).find((name) => { try { return PROVIDERS[name]?.available() === true; } catch { return false; } });
}

/** The owner chose an AI that is paid for by a key. That is for his own questions: a guest's goes to a login, or to nobody. */
async function ownerPaysByKey(tier: 'best' | 'better'): Promise<boolean> {
  const [{ decideProviderForConfig }, { getUserConfig }, { tierModel }] = await Promise.all([import('../llm.js'), import('../user-config.js'), import('../llm/model-defaults.js')]);
  return decideProviderForConfig(getUserConfig(), tierModel(tier)).auth === 'apikey';
}

export interface GuestRoad { /** Ends every question of a wish whose time is over. */ readonly signal?: AbortSignal; /** A played network; absent: the real one. */ readonly isAway?: () => Promise<boolean>; readonly stream?: Stream; readonly second?: (first: string) => Promise<string | undefined>; readonly wait?: { readonly second: number; readonly silent: number }; /** The brain that is asked, each time one is. */ readonly onBrain?: (name: string, place: 'first' | 'second') => void }

/** The same question for a guest: the brain gets this text and nothing else, and has no hands (llm/words-only.ts). A silent brain gets a second beside it (two-brains.ts). */
async function guestBrains(prompt: string, tier: 'best' | 'better', thinking: Thinking | undefined, road: GuestRoad): Promise<{ first: Brain; second: Brain; silent: () => Promise<Error> }> {
  const base = road.stream ?? (await import('../llm.js')).streamLLM; let used = '';
  const wait = { streamIdleTimeoutMs: SILENT_AFTER_MS, streamFirstTokenTimeoutMs: SILENT_AFTER_MS };
  const other = road.second ?? (road.stream ? async () => undefined : secondForGuests);
  const brain = (how: () => Promise<Partial<Parameters<Stream>[2] & object>>, place: 'first' | 'second'): Brain => ({ ask: async (tell, signal) => {
    const own = await how(), stream: Stream = (messages, onChunk, opts) => base(messages, onChunk, { ...opts, ...wait, ...own, signal, onResolvedProvider: (name) => { if (place === 'first') used = name; road.onBrain?.(name, place); } });
    return askModel(prompt, tier, thinking, stream, road.isAway, tell, true);
  } });
  const first = brain(async () => { if (!road.stream && await ownerPaysByKey(tier)) throw new Error(GUEST_NO_ANSWER); return { subscriptionOnly: true, skipProviders: secondBrains('') }; }, 'first'), second = brain(async () => {
    const name = await other(used); if (!name) throw new Error(GUEST_NO_ANSWER);
    const { PROVIDERS } = await import('../llm.js'), provider = PROVIDERS[name];
    debug.log('exec-requests', 'second-brain', { first: used, second: name });
    return { ...(provider ? { provider, model: provider.defaultModel } : {}), subscriptionOnly: true, skipProviders: allBut(name) };
  }, 'second');
  const silent = async (): Promise<Error> => new Error(await (road.isAway ?? internet.isAway)() ? INTERNET_AWAY : GUEST_NO_ANSWER);
  return { first, second, silent };
}

export async function askForGuest(prompt: string, tier: 'best' | 'better', thinking?: Thinking, soFar?: (written: string) => void, road: GuestRoad = {}): Promise<string> {
  const { first, second, silent } = await guestBrains(prompt, tier, thinking, road);
  try { return await firstToSpeak(first, () => second, silent, soFar, road.wait, road.signal); } catch (error) {
    throw error instanceof Error && (error.message === NO_ANSWER || error.message.includes('(subscription-only call')) ? new Error(GUEST_NO_ANSWER) : error; // «check your subscription» and «run … login» are no words for a guest
  }
}

export interface WhoAnswers { readonly answer: string; readonly brain: string; readonly behind: string; /** '' = a second one is logged in, and says nothing. */ readonly behindAnswer: string }
const CHECK_WAIT = { second: 14_000, silent: 14_000 }; // not-policy: before the evening nobody waits longer for one word; just under the wait of the check (ready-check.ts)
/** One word from each of the two, asked apart: a login that is used up or shut out still counts as «ready» until it is asked, and the other one would cover it. */
export async function whoAnswersGuests(road: GuestRoad = {}): Promise<WhoAnswers> {
  let brain = '', behind = '', named!: () => void; const known = new Promise<void>((go) => { named = go; });
  const { first, second, silent } = await guestBrains('Reply with one word: ready', 'better', undefined, { ...road, onBrain: (name, place) => { if (place === 'first') { brain = name; named(); } else behind = name; } });
  const alone = (one: Brain): Promise<string> => firstToSpeak(one, () => undefined, silent, undefined, road.wait ?? CHECK_WAIT).catch(() => '');
  const one = alone(first); await Promise.race([known, one]); // the second one is chosen by the name of the first
  const [answer, behindAnswer] = await Promise.all([one, alone(second)]);
  return { answer, brain, behind, behindAnswer };
}
