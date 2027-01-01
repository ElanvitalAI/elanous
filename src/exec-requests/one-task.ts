// Is a sentence one thing to do, or several? A plain wish goes straight to the graph that does it; with a second task beside it only the planner keeps both.
// Losing a task is worse than being a few seconds slower: what only looks like a second task goes to the planner too.

/** What somebody in a picture does («모자 쓰고 춤추는 곰» is one bear), a quotation, and nouns that end like a verb. */
const NO_TASK = /(?:(?:모자|안경|왕관|우산|가면|헬멧|선글라스)(?:를|을)?\s*쓰|(?<!커피\s*(?:를\s*)?)타|입|신|메|안|업|물|날|웃|춤(?:을\s*)?추|앉|눕|놀|(?<!만)들|먹|마시|뛰|달리|헤엄치|노래하|수영하|좋아하|사랑하|축하하|감사하|기념하|환영하|응원하)고(?=\s)|고\s*(?=있|싶|계[신시])|[다라자냐]고(?=\s|$)|(?:최|창|광|냉장|차)고(?=\s|$)/gu;
const JOB = '(?:작성|정리|요약|분석|번역|예약|주문|검색|발송|준비|조사|청소)', DONE = '[한쓴든린낸킨본운긴준찾든]';
/** «… 하고», «… 쓴 다음», «… 해서»: something is done first, and the wish comes after it. */
const FIRST = new RegExp(String.raw`[가-힣]고(?=[\s,]|$)|${DONE}\s*(?:다음|뒤|후)(?=[에\s,]|$)|(?:해|만들어|써|찾아|그려|보내)서(?=[\s,]|$)|(?:${JOB}하|쓰|만들|보내)(?:면서|며)(?=[\s,]|$)|그리고|그다음|이어서`, 'u');
/** «보고서 작성, 고래 그려 줘». */
const NAMED = new RegExp(String.raw`(?:${JOB}|메일|보고서|자료)(?:해|해라|하자)?(?:\s*[,.;!?\n]|\s*및\s|(?:과|와|랑|이랑|도)\s)`, 'u');
const PLEASE = '(?:주세요|주십시오|줄래요|줄래|줘요|줘|부탁해요?|부탁합니다|부탁드려요|부탁드립니다)';
const WISHED = new RegExp(String.raw`(?:${PLEASE}|하세요|하십시오)(?![가-힣])`, 'u');
/** Among words that a guest wants written or carried over only this is surely work: «… 작성하고», «메일 쓰고», «… 남기고», or a wish that ends before another sentence. */
const WORK = new RegExp(String.raw`(?:${JOB}하|(?:메일|편지|보고서|글|인사|이름)(?:를|을|도)?\s*(?:쓰|적|보내)|남기|올리|그려\s*주|써\s*주|해\s*주|보내\s*주|남겨\s*주|만들어\s*주)고(?=[\s,]|$)|${PLEASE}\s*[.!?;\n](?![\s.!?;\n]*(?:이?라고|를|을|는|은)?\s*$)`, 'u');
const ENGLISH = /\b(?:then|also|after\s+that|afterwards)\b|(?:\band\b|[,&.!?;\n])\s*(?:please\s+)?(?:write|send|draw|make|translate|book|order|call|sign|play|turn|open|show|find|search|e?mail|create|prepare|summari[sz]e|schedule|buy|get|post|print|read|clean|check|leave|put|add)\b/iu;
const quoted = /«[^»]*»|“[^”]*”|"[^"]*"/gu;

/** `before`: the sentence up to the words of the wish itself («그려 줘», «방명록에»). */
export const nothingElse = (before: string): boolean => { const bare = before.replace(NO_TASK, ' '); return !FIRST.test(bare) && !NAMED.test(bare) && !WISHED.test(before); };
/** The same for a part that holds words of the guest himself. */
export const onlySaid = (words: string): boolean => !WORK.test(words.replace(quoted, ' ').replace(NO_TASK, ' '));
export const oneInEnglish = (text: string): boolean => !ENGLISH.test(text.trim().replace(quoted, ' '));
/** Up to the last place where `mark` stands; the whole text where it does not stand. */
export const upTo = (text: string, mark: RegExp): string => { const at = [...text.matchAll(mark)].at(-1)?.index; return at === undefined ? text : text.slice(0, at); };
