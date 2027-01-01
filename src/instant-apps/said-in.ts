// LISTEN-NEAR-FAR — a person chose one language. The service then calls everything it writes that language, also a neighbour's Korean in a
// Japanese talk (measured 2026-12-28), so the letters decide: a sentence mostly in letters of another language was not said in the chosen one.
// Used by the computer for words that come while people talk, and by the page for whole sentences. Pure.
const LATIN = /\p{Script=Latin}/gu, CYRILLIC = /\p{Script=Cyrillic}/gu, ARABIC = /\p{Script=Arabic}/gu, DEVANAGARI = /\p{Script=Devanagari}/gu;
/** Only languages whose letters are known here. Any other language keeps every sentence. */
const LETTERS = new Map<string, RegExp>([
  ['ko', /\p{Script=Hangul}/gu], ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]/gu], ['zh', /\p{Script=Han}/gu],
  ...['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'vi', 'id', 'pl', 'tr', 'sv', 'da', 'no', 'fi', 'cs', 'ro', 'hu'].map((one): [string, RegExp] => [one, LATIN]),
  ...['ru', 'uk', 'bg'].map((one): [string, RegExp] => [one, CYRILLIC]), ...['ar', 'fa', 'ur'].map((one): [string, RegExp] => [one, ARABIC]),
  ...['hi', 'mr', 'ne'].map((one): [string, RegExp] => [one, DEVANAGARI]),
  ['bn', /\p{Script=Bengali}/gu], ['ta', /\p{Script=Tamil}/gu], ['te', /\p{Script=Telugu}/gu], ['th', /\p{Script=Thai}/gu], ['el', /\p{Script=Greek}/gu], ['he', /\p{Script=Hebrew}/gu],
]);
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

export function saidIn(text: string, language: string): boolean {
  const code = language.toLowerCase().split(/[-_]/u)[0]!, own = LETTERS.get(code), letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!own || letters < 2) return true;
  if (code === 'zh' && KANA.test(text)) return false;
  return (text.match(own)?.length ?? 0) * 3 >= letters; // not-policy: names and brands inside a sentence are often in Latin letters
}

const ENDS_ALWAYS = /[。？！؟]/u, ENDS = /[.!?…]/u;
/** The finished sentences of a growing text, and what stands after them. */
export function sentencesOf(text: string): { done: string[]; rest: string } {
  const done: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const next = text[i + 1];
    if (!(ENDS_ALWAYS.test(text[i]!) && !(next && ENDS_ALWAYS.test(next))) && !(ENDS.test(text[i]!) && (next === undefined || /\s/u.test(next)))) continue;
    const one = text.slice(from, i + 1).trim();
    if (one) done.push(one);
    from = i + 1;
  }
  return { done, rest: text.slice(from).trim() };
}

/** The sentences of a text that were said in the chosen language, the unfinished one too. */
export function onlySaidIn(text: string, language: string | undefined): string {
  if (!language) return text;
  const { done, rest } = sentencesOf(text), all = [...done, rest].filter(Boolean), kept = all.filter((one) => saidIn(one, language));
  return kept.length === all.length ? text : kept.join(' ');
}
