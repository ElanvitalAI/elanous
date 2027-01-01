// A call for somebody who may have words and nothing else (a guest's sentence): only a brain that takes text in and gives text out may answer it.
// The brains of a subscription program (agy, Claude Code, their relay through headquarters) are not on the list: such a program starts with hands of its own,
// and one of them only has them refused one by one. A brain that is not known here is not used.
const WORDS_ONLY: readonly string[] = ['openai-codex', 'hq-proxy', 'grok', 'openai', 'glm', 'anthropic', 'gemini', 'local', 'openrouter', 'opengateway', 'timelyrouter', 'bedrock', 'test-fake-llm'];

export const wordsOnlyBrain = (name: string): boolean => WORDS_ONLY.includes(name);
/** The brains that may still answer this call. */
export const mayAnswer = (names: string[], opts: { readonly wordsOnly?: boolean }): string[] => opts.wordsOnly ? names.filter(wordsOnlyBrain) : names;
/** Who may answer second, when the first is silent: brains that run on a login of the person alone and never take a paid key. */
const SECOND: readonly string[] = ['grok', 'openai-codex'];
const COMPANY: Readonly<Record<string, string>> = { 'openai-codex': 'openai', 'hq-proxy': 'openai', openai: 'openai' };
const company = (name: string): string => COMPANY[name] ?? name;
/** Never the same company twice: two roads of one company fall silent together. */
export const secondBrains = (first: string): string[] => SECOND.filter((name) => company(name) !== company(first));
/** Every other brain of the list: a pinned call does not wander off to one of them. */
export const allBut = (name: string): string[] => WORDS_ONLY.filter((one) => one !== name);
export const NO_WORDS_ONLY_BRAIN = '손님 말을 맡을 AI 가 지금 없어요. 옆에 있는 분께 말씀해 주세요. Please ask one of the hosts.';
