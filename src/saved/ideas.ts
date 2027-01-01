/** SAVED-THINGS — ideas out of kept things: the person's own AI reads the chosen ones as material and answers with a few cards. A card stands
 *  only on things that were chosen, and shows the very words it came from; what cannot be shown is not shown. */
import { asMaterial } from './ask.js';
import type { SavedPiece } from './store.js';

export const IDEA_THINGS = 30, IDEAS = 5;
export interface IdeaSource { /** The kept thing. */ id: string; /** Its own words, when the AI named words that are really there. */ words: string }
export interface Idea { title: string; body: string; /** The first small thing to do. */ first: string; way: 'chat' | 'design' | 'build'; from: IdeaSource[] }

export function ideaPrompt(things: readonly SavedPiece[], language: 'ko' | 'en' = 'ko', wish = ''): string {
  const each = Math.min(6000, Math.floor(60_000 / Math.max(1, things.length)));
  const material = things.map((one, n) => `#${n + 1}\n${asMaterial(one, each)}`).join('\n\n');
  const ask = language === 'en' ? `Above are ${things.length} things one person kept, numbered. Find new ideas this person could really make: a product, a feature, a page, a tool, an event.
Rules:
- 1 to ${IDEAS} ideas, the strongest first. Two good ones beat five: leave out what is weak or obvious.
- The first one is large: a whole product or service somebody would come back to every day, not one more feature. Its first step is still small.
- Each idea joins two or more of the things in a way none of them says alone. Do not summarise a thing and call it an idea.
- body: the first sentence says who has what trouble now, and that it ends. The second says what they do instead. If you cannot say both, you have two facts side by side and no idea: leave it out.
- Be concrete: who uses it, what they see or press, what changes for them. No slogans, no «platform», no «AI-powered».
- Use only facts from the things. If you add a guess, say it is a guess.
- «from»: the numbers it came from, each with a short exact quote (under 60 characters) copied letter by letter from that thing.
- «first»: one small step that can be done today, starting with a verb.
- «way»: «design» if the first step is to draw a screen or a poster, «build» if it is to make something that runs, otherwise «chat».
- Plain short sentences. title under 40 characters, body two short sentences.` : `위에는 한 사람이 모아 둔 것 ${things.length}개가 번호와 함께 있습니다. 여기서 이 사람이 실제로 만들 수 있는 새 아이디어를 찾아 주세요. 제품, 기능, 화면, 도구, 행사 무엇이든 됩니다.
규칙:
- 1개에서 ${IDEAS}개. 가장 센 것부터. 좋은 둘이 다섯보다 낫습니다. 약하거나 뻔한 것은 빼세요.
- 첫 번째는 크게 생각하세요. 기능 하나가 아니라 누군가 날마다 다시 찾을 제품이나 서비스 하나입니다. 그래도 첫걸음은 작아야 합니다.
- 아이디어 하나는 자료 둘 이상을 이어서, 어느 하나도 혼자서는 말하지 않은 것을 만들어야 합니다. 자료를 요약해 놓고 아이디어라고 하지 마세요.
- body 의 첫 문장은 누가 지금 겪는 어떤 곤란이 끝나는지, 둘째 문장은 그 사람이 이제 대신 무엇을 하는지 씁니다. 둘 다 말할 수 없으면 사실 둘을 나란히 놓은 것일 뿐이니 빼세요.
- 구체적으로 쓰세요. 누가 쓰고, 무엇을 보거나 누르고, 무엇이 달라지는지. 구호, «플랫폼», «AI 기반» 같은 말은 쓰지 마세요.
- 사실은 자료에 있는 것만 쓰세요. 짐작을 보탰으면 짐작이라고 쓰세요.
- "from": 나온 자료의 번호와, 그 자료에서 한 글자도 바꾸지 않고 옮긴 짧은 말(60자 안).
- "first": 오늘 할 수 있는 작은 첫걸음 하나.
- "way": 첫걸음이 화면이나 포스터를 그리는 일이면 "design", 돌아가는 것을 만드는 일이면 "build", 아니면 "chat".
- 쉬운 말, 짧은 문장. 제목은 20자 안, body 는 두 문장. 문장은 «-요»로 끝내세요.`;
  const about = wish.trim() ? `\n${language === 'en' ? 'What the person is looking for' : '이 사람이 찾는 것'}: ${wish.trim().replace(/\s+/g, ' ').slice(0, 300)}` : '';
  return `${material}\n\n${ask}${about}\n\n${language === 'en' ? 'Answer with this JSON only' : '아래 JSON 만 답하세요'}:\n{"ideas":[{"title":"","body":"","first":"","way":"chat","from":[{"n":1,"words":""}]}]}`;
}

const flat = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[\s"'«»“”‘’*_`>#]+/g, '');
const line = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** The answer is not trusted: a card without a chosen thing under it falls away, and words that are not in the thing are left out. */
export function ideasFrom(answer: string, things: readonly SavedPiece[]): Idea[] {
  const from = answer.indexOf('{'), to = answer.lastIndexOf('}'); let read: unknown;
  try { read = JSON.parse(answer.slice(from, to + 1)); } catch { return []; }
  const list = (read as { ideas?: unknown })?.ideas; if (!Array.isArray(list)) return [];
  return list.slice(0, IDEAS).flatMap((raw: unknown): Idea[] => {
    const one = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>, title = line(one.title, 80), body = line(one.body, 600), sources = new Map<string, IdeaSource>();
    for (const said of Array.isArray(one.from) ? one.from as { n?: unknown; words?: unknown }[] : []) {
      const thing = things[Number(said?.n) - 1]; if (!thing || sources.has(thing.id)) continue;
      const words = line(said.words, 120), there = flat([thing.title, thing.note, thing.body, thing.summary ?? '', thing.who ?? ''].join('\n'));
      sources.set(thing.id, { id: thing.id, words: words.length > 3 && there.includes(flat(words)) ? words : '' });
    }
    if (!title || !body || !sources.size) return [];
    return [{ title, body, first: line(one.first, 200), way: one.way === 'design' || one.way === 'build' ? one.way : 'chat', from: [...sources.values()] }];
  });
}

/** The words of a kept idea. */
export const ideaBody = (one: Pick<Idea, 'body' | 'first'>, language: 'ko' | 'en' = 'ko'): string => `${one.body}${one.first ? `\n\n**${language === 'en' ? 'First step' : '첫걸음'}** ${one.first}` : ''}`;
/** Asks the person's own AI once. No tools are given, so nothing in the material can make it do anything. */
export async function findIdeas(things: readonly SavedPiece[], language: 'ko' | 'en', wish: string, ask?: (prompt: string) => Promise<string>): Promise<Idea[] | null> {
  const prompt = ideaPrompt(things, language, wish);
  const said = ask ? await ask(prompt) : await (await import('../llm.js')).streamLLM([{ role: 'user', content: prompt }], () => undefined, { reasoningEffort: 'medium' });
  const cards = ideasFrom(said, things);
  // «No idea» is an answer; words that are not the asked form are not.
  return cards.length || /"ideas"\s*:\s*\[\s*\]/.test(said) ? cards : null;
}
