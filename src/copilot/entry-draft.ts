// COPILOT-ABSORB ① — the draft, daemon side: the conductor's own clarify (prompt · parser · world receptors) once, without a
// run. Rules and the answer shape = entry.ts. A line the brain cannot turn into a checkable done-when is a chat line.
import { clarifyPrompt, parseClarified, type CopilotPolicy, type WorldFacts } from './goal.js';
import type { DraftAnswer } from './entry.js';
import { scheduleAsk } from '../domains/schedule-line.js';
import { draftsAsked, PAGE_DRAFTS } from '../design/page-drafts.js';
import { isFormFillRequest } from '../core-turn/form-fill-intent.js';
import { drawingsMeant, sharedDrawings, type Drawing } from '../design/drawing-change.js';
import { readShared } from '../share/shared-thing.js';
import { asksToTake } from '../works/asks.js';

/** The world a draft reads when no folder is chosen yet (the first screen before the project pick): nothing about the folder is
 *  claimed — the brain is told it is unknown, and the person sees the draft before any folder is touched. */
export function noFolderWorld(): WorldFacts {
  return { workdir: '(no folder chosen yet — its files and whether it is a git repo are unknown; do not assume either)', git: false, files: [], heads: {} };
}

/** The conductor's clarify, once, without starting a run: goal ⊕ world → the draft checks, or «this is a chat line». */
export async function draftDoneWhen(
  goal: string,
  deps: { readonly policy: CopilotPolicy; readonly llm: (system: string, user: string) => Promise<string>; readonly world: WorldFacts; readonly drawings?: () => readonly Drawing[] },
): Promise<DraftAnswer> {
  const text = goal.trim(), shared = readShared(text);
  if (!text) return { kind: 'chat', why: 'empty line' };
  if (changesADrawing(shared?.said ?? text, deps.policy, sharedDrawings(shared?.things ?? []), deps.drawings)) return { kind: 'chat', why: 'a change to a drawing' };
  if (asksNewDrawing(text, deps.policy)) return { kind: 'chat', why: 'a new drawing' };
  if (isOneThingToMake(text, deps.policy)) return { kind: 'chat', why: 'one thing to make' };
  // CUSTOMER-A-REHEARSAL-1208 D9: a question is a chat line — no brain call (≈15 s on mbpo) and no goal card for «…몇 개야?».
  if (isQuestionLine(text) || isLookupLine(text, deps.policy) || isDrawnHere(text, deps.policy) || isToldHere(text, deps.policy) || (draftsAsked(text) > 0 && PAGE_DRAFTS.words.some((word) => text.toLowerCase().includes(word)))) return { kind: 'chat', why: 'a question' };
  // CHAT-SCHEDULE-LINE-ROAD: a goal card would make one document out of «매주 월요일 9시에 …»; the chat turn holds the schedule tool.
  if (scheduleAsk(text)) return { kind: 'chat', why: 'a schedule' };
  if (isOpenOrClose(text, deps.policy)) return { kind: 'chat', why: 'open or close something' };
  if (isFormFillRequest(text)) return { kind: 'chat', why: 'fill the open form' };
  if (asksToTake(text)) return { kind: 'chat', why: 'a page that takes bookings or requests' };
  if (isOnTheWeb(text, deps.policy)) return { kind: 'chat', why: 'done in the browser' };
  if (isInTheBooth(text, deps.policy)) return { kind: 'chat', why: 'done in Pavilion' };
  if (isOneReplyLine(text, deps.policy)) return { kind: 'chat', why: 'one reply answers it' };
  const { system: contract, user } = clarifyPrompt(text, deps.world, deps.policy, null);
  const system = `${contract}\n${ONE_REPLY_RULE}`;
  let answer: string;
  try { answer = await deps.llm(system, user); } catch (e) { return { kind: 'chat', why: `brain: ${e instanceof Error ? e.message : String(e)}` }; }
  if (/^\s*(?:```(?:json)?\s*)?\{\s*"reply"\s*:\s*true\b/u.test(answer)) return { kind: 'chat', why: 'one reply answers it' };
  const c = parseClarified(answer, deps.policy);
  if ('error' in c) return { kind: 'chat', why: c.error };
  if (c.doneWhen.length < deps.policy.clarify.minChecks) return { kind: 'chat', why: `only ${c.doneWhen.length} checks` };
  return { kind: 'goal', doneWhen: c.doneWhen, deliverable: c.deliverable, questions: c.questions };
}

/** ROOMS-BOT-TOOLS — «Spring cover 제목을 더 크게 해 줘»: the chat changes the drawing at once, and one press takes it back. No card of checks before it. */
export function changesADrawing(line: string, policy: CopilotPolicy, shared: readonly Drawing[], own: () => readonly Drawing[] = () => []): boolean {
  const text = line.toLowerCase(), english = new Set(text.split(/[^a-z]+/u));
  if (scheduleAsk(line) || makesAPage(text, policy.clarify.webMadeNouns ?? []) || !(policy.clarify.drawingWords ?? []).some((word) => (/^[a-z]/u.test(word) ? english.has(word) : text.includes(word)))) return false;
  return drawingsMeant(line, shared, [...own()]).length > 0;
}

/** «디자인으로 요가 앱 첫 화면 시안을 그려 줘»: the chat draws it in Elanous Design (`design_change`, a new drawing). No card, no picture file. */
export function asksNewDrawing(line: string, policy: CopilotPolicy): boolean {
  const words = policy.clarify.newDrawing;
  if (!words || scheduleAsk(line)) return false;
  // An English word stands alone («pr» is not in «prototype»), also with a Korean ending on it («PR에»).
  const text = line.toLowerCase().replace(/\s+/gu, ' ');
  const has = (list: readonly string[]) => list.some((word) => word && (/^[a-z]/u.test(word) ? new RegExp(`(?<![a-z0-9-])${word.replace(/[^a-z0-9 -]/gu, '\\$&')}(?![a-z0-9-])`, 'u').test(text) : text.includes(word)));
  return has(words.kinds) && has(words.verbs) && !has(words.work);
}

/** ONE-PAGE-RESULT-WITHOUT-GOAL-CARD: one page, poster or picture is made in the chat at once; anything more goes on as before. */
export function isOneThingToMake(line: string, policy: CopilotPolicy): boolean {
  const words = policy.clarify.oneThing;
  if (!words) return false;
  const text = line.toLowerCase();
  const has = (list: readonly string[]) => list.some((word) => {
    if (!word) return false;
    if (!/^[a-z]/u.test(word)) return text.includes(word);
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'u').test(text);
  });
  // Longest name first, so «랜딩 페이지» is one thing and «홈페이지와 포스터» is two.
  let rest = text, things = 0;
  for (const noun of [...words.nouns].filter(Boolean).sort((a, b) => b.length - a.length)) {
    const escaped = noun.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    rest = rest.replace(new RegExp(/^[a-z]/u.test(noun) ? `\\b${escaped}\\b` : escaped, 'gu'), () => { things++; return ' '; });
  }
  if (things !== 1 || !has(words.verbs)) return false;
  return !(line.length > 80 || scheduleAsk(line) || has(words.blockers) || has(words.quantities)
    || /(?:^|\s)(?:[2-9]|[1-9]\d+)\s*(?:장|개|개를|개씩|pages?|posters?|images?|cards?|flyers?)/u.test(text)
    || /(?:^|\s)\d+[.)]\s/u.test(text));
}

/** Said to the brain here only: a run that was really started (graph.ts clarify) still needs its done-when. */
const ONE_REPLY_RULE = 'Exception: when one chat reply finishes what is asked (a greeting, a short answer, an explanation, a joke, an opinion, a text to translate or reword), answer exactly {"reply": true} instead of the contract, '
  + 'and do not invent a file to hold such an answer. '
  + 'Answer {"reply": true} also when the work is done on a website that the line names as the place («on Meshy make a 3D model from this photo and save it», «네이버에서 찾아 저장해 줘»): the chat holds the browser, this contract does not. This sentence wins over the next one, also when something is made or saved there. In every other case answer the contract. Otherwise a thing to make, change, keep, send, or do again on a schedule is a goal, never a reply. '
  + 'A goal always carries at least one CHECK, your best guess, also when you ask a question.';

/** FIRST-LINE-ONE-REPLY-NO-CARD — a greeting alone, an answer of one word or sentence, or a short text to translate: a chat line, and
 *  the brain is not asked. A length word counts only beside a word that asks for
 *  speech (say · explain); a word that names work (something to make, run, keep, send or repeat) leaves the line to the brain. */
export function isOneReplyLine(line: string, policy: CopilotPolicy): boolean {
  const words = policy.clarify.oneReply;
  if (!words || line.length > words.maxChars) return false;
  const plain = (s: string) => s.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
  const text = plain(line);
  const has = (list: readonly string[], text = plain(line)) => list.some((w) => w && (/^[a-z ]+$/.test(w) ? ` ${text} `.includes(` ${w} `) : text.includes(w)));
  let rest = ` ${text} `;
  for (const greeting of [...words.greetings, 'elanous', '엘라누스', 'there'].sort((a, b) => b.length - a.length)) rest = rest.replaceAll(` ${greeting} `, ' ');
  if (text && !rest.trim()) return true;
  // the text to translate is not the order: «Translate "save the file" into Korean.»
  const order = plain(line.replace(/"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』|«[^»]*»/gu, ' '));
  return (has(words.translate, order) || (has(words.lengths, order) && has(words.say, order))) && !has(words.work, order);
}

/** FIRST-LINE-LOOKUP-NO-GOAL-CARD — a line with a lookup ending is a chat line («지연된 과제 보여줘»), unless a making verb
 *  stands before the ending: that is work by default («만들어서 보여줘» · «작성한 후 보여줘»). The only lookup with a making verb
 *  is the adnominal form directly modifying a noun that is not a time/order noun («작성된 보고서 보여줘» · «만든 파일 보여줘»).
 *  Endings, verbs and the time/order nouns = policy (goal.ts defaults when a key is missing). */
export function isLookupLine(line: string, policy: CopilotPolicy): boolean {
  // «보여 줘» = «보여줘»: both ways of writing it are correct Korean
  const body = line.trim().replace(/[.!]\s*$/u, '').replace(/\s+(줘|줘요|주세요)$/u, '$1').replace(/줘요$/u, '줘');
  const ending = (policy.clarify.lookupEndings ?? []).find((e) => e && body.endsWith(e));
  if (!ending) return false;
  const head = body.slice(0, body.length - ending.length);
  // «테스트 돌리고 결과를 알려 줘»: something is done first, then told (a verb joined with -고; «광고» · «재고» are nouns)
  if (/(?:하|리|키|치|우|기|들)고(?:\s|$)/u.test(head)) return false;
  const verbs = policy.clarify.lookupWorkVerbs ?? [];
  const exceptions = new Set(policy.clarify.lookupAdnominalExceptions ?? []);
  const words = head.split(/\s+/u).filter(Boolean);
  // a verb written with its trailing space («써 » in «글 써 보여줘») is a connective form — always work
  if (verbs.some((v) => v.endsWith(' ') && ` ${head} `.includes(` ${v}`))) return false;
  return !words.some((word, i) => verbs.some((v) => !v.endsWith(' ') && word.includes(v)) && !modifiesNoun(word, words[i + 1], exceptions));
}

/** «작성된» · «만든» · «만들어진» · «작성하는» — the last syllable closes on ㄴ (된/ㄴ/은/진/는). */
function isAdnominal(word: string): boolean {
  const last = word.codePointAt(word.length - 1) ?? 0;
  return last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 === 4;
}

/** The making word names a thing («작성된 보고서») when it is adnominal and the next word is a noun other than a time/order noun. */
function modifiesNoun(word: string, next: string | undefined, exceptions: ReadonlySet<string>): boolean {
  if (!isAdnominal(word) || !next) return false;
  return !exceptions.has(next) && ![...exceptions].some((e) => next.startsWith(e) && /^(?:에|엔|에는|로|부터)?$/u.test(next.slice(e.length)));
}

/** The result has to be kept, sent, changed or repeated (`work_words`), or the line names something of `more`. */
function namesWork(text: string, policy: CopilotPolicy, more: readonly string[] = []): boolean {
  const english = new Set(text.split(/[^a-z]+/u).flatMap((word) => [word, word.replace(/s$/u, '')]));
  return [...(policy.clarify.workWords ?? []), ...more].some((word) => (/^[a-z]/u.test(word) ? english.has(word) : text.includes(word)));
}

/** CHAT-DRAWS-TABLES-AND-PAGES — «이번 주 매출 표를 만들어 줘» is answered in the chat, which draws it; a goal card for a csv file is not
 *  what was asked. A line that also names a file, an app or a site, or sends the table somewhere, stays work. */
export function isDrawnHere(line: string, policy: CopilotPolicy): boolean {
  const nouns = policy.clarify.drawnNouns ?? [];
  const text = line.trim().toLowerCase();
  if (!nouns.length || text.length > 80 || namesWork(text, policy, policy.clarify.drawnWorkNouns)) return false;
  const words = text.split(/[\s,.()·:«»"'‘’“”!]+/u).map((word) => word.replace(/(?:으로|에서|를|을|로|가|이|와|과|만|도)$/u, ''));
  return words.some((word) => nouns.includes(word));
}

/** «사이트를 열어 세 줄로 요약해 줘» — read it and tell me: the answer is what was asked, no work card. Korean: the line ends on the verb
 *  («…요약해 줘»), so «요약해서 저장해 줘» stays work; English: it begins with the verb, or with opening or reading something. */
export function isToldHere(line: string, policy: CopilotPolicy): boolean {
  const verbs = policy.clarify.toldVerbs ?? [];
  const text = line.trim().toLowerCase().replace(/[\s.!~]+$/u, '');
  const english = text.split(/[^a-z]+/u).filter(Boolean);
  if (namesWork(text, policy, policy.clarify.toldWorkWords)) return false;
  const asked = /(\S+?)(?:을|를)?\s*(?:좀\s*)?해\s*(?:줘|줘요|주세요|주라|봐|봐줘|봐 줘)$/u.exec(text)?.[1];
  if (asked && verbs.some((verb) => asked.endsWith(verb))) return true;
  return verbs.some((verb) => english.includes(verb) && (english[0] === verb || (english[0] === 'please' && english[1] === verb) || /^(?:please )?(?:open|read|look at)\b/u.test(text)));
}

/** FIRST-LINE-OPENS-THE-APP — «아뜰리에 열어 줘» · «터미널 두 개 띄우고 위브 닫아 줘» · «open the terminal»: done at once by the chat, nothing
 *  is left to check. Opening is the whole order: a line that names work (`work_words`, `told_work_words`) or has another step before or after
 *  the opening («테스트 돌리고 브라우저 열어 줘» · «끝나면 열어 줘» · «open the terminal to run tests») stays with the brain. */
export function isOpenOrClose(line: string, policy: CopilotPolicy): boolean {
  const text = line.trim().toLowerCase().replace(/[\s.!~]+$/u, '');
  if (text.length > 60 || namesWork(text, policy, policy.clarify.toldWorkWords)) return false;
  const joined = text.replace(/\s+/gu, '');
  if ((policy.clarify.openEndings ?? []).some((ending) => joined.endsWith(ending))) {
    // a word that joins a step to the next one: every such step is itself an opening or a closing
    return text.split(/[\s,]+/u).filter((word) => /.(?:고|[어아해워와려러켜여겨쳐져돼둬꺼]서|면|면서|뒤|후|다음)$/u.test(word)).every((word) => /^(?:열|띄|켜|닫|끄|꺼|숨)/u.test(word));
  }
  const plain = text.replace(/^(?:please|can you|could you)\s+/u, '');
  const start = (policy.clarify.openStarts ?? []).find((words) => plain.startsWith(`${words} `));
  return start !== undefined && !/\b(?:and|then|to|so|after|when|if)\b|,/u.test(plain.slice(start.length));
}

/** BROWSER-ASK-IS-A-CHAT-LINE — «https://… 를 열고 요금 표를 읽어 알려 줘. 로그인은 하지 마.»: the chat holds the browser, so the line goes there
 *  whatever its ending is. A page that the person builds (localhost, fix, code) and a repeated order stay with the brain. */
export function isOnTheWeb(line: string, policy: CopilotPolicy): boolean {
  const text = line.toLowerCase();
  const addresses = [...text.matchAll(/https?:\/\/([^\s/:?#]+)/gu)].map((m) => m[1]!);
  const names = addresses.some((host) => host.includes('.') && !/^(?:127\.|0\.0\.0\.0|10\.|192\.168\.)/u.test(host)) || /(?:^|\s)www\.[a-z0-9-]+\.[a-z]/u.test(text);
  if (!names && !(policy.clarify.webWords ?? []).some((words) => text.includes(words))) return false;
  const order = text.replace(/https?:\/\/\S+/gu, ' ');  // «test» in an address is not an order
  if (makesAPage(order, policy.clarify.webMadeNouns ?? [])) return false;
  const english = new Set(order.split(/[^a-z]+/u));
  return !(policy.clarify.webWorkWords ?? []).some((word) => (/^[a-z]/u.test(word) ? english.has(word) : order.includes(word)));
}

/** BOOTH-ASK-IS-A-CHAT-LINE — «3월 전시에 낼 3×3m 부스 세 안 보여줘» became a work card for a written document (Windows, 12-24 23:49). The chat
 *  holds the booth commands, so the line goes there. A page, a program, another kind of document or a repeated order stays with the brain. */
export function isInTheBooth(line: string, policy: CopilotPolicy): boolean {
  const text = line.toLowerCase(), english = new Set(text.split(/[^a-z0-9]+/u).flatMap((word) => [word, word.replace(/s$/u, '')]));
  const has = (words: readonly string[] | undefined) => (words ?? []).some((word) => (/^[a-z]/u.test(word) ? english.has(word) : text.includes(word)));
  return has(policy.clarify.boothWords) && !has(policy.clarify.boothWorkWords) && !has(policy.clarify.webWorkWords);
}

/** The page or the app itself is what is made: «홈페이지 (하나) 만들어 줘» · «make a homepage». «사이트에서 3D 를 만들어» makes something else there. */
function makesAPage(order: string, nouns: readonly string[]): boolean {
  if (!nouns.length) return false;
  const any = (list: readonly string[]) => list.map((noun) => noun.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|');
  const korean = nouns.filter((noun) => !/^[a-z]/u.test(noun)), english = nouns.filter((noun) => /^[a-z]/u.test(noun));
  return (korean.length > 0 && new RegExp(`(?:${any(korean)})(?:를|을|도|만)?(?:\\s+[^\\s]*[^\\s를을어아고서])?(?:\\s+[^\\s]*[^\\s를을어아고서])?\\s*(?:만들|만드|제작|작성)`, 'u').test(order))
    || (english.length > 0 && new RegExp(`\\b(?:make|build|create)\\b(?:\\s+(?!(?:on|in|from|with|using|at)\\b)\\S+){0,4}?\\s+(?:${any(english)})\\b`, 'u').test(order));
}

const QUESTION_END = /[?？]\s*$/u;
// a short line that ends on a Korean question ending or asks with a question word (not a «…해줘 / 만들어줘» request)
const KO_QUESTION = /(몇\s*(?:개|명|건|번|시|일|원)?|무엇|뭐|누구|언제|어디|왜|어떻게|어느|얼마)[^\n]{0,24}?(?:야|이야|니|나요|까요|인가요?|일까|지|죠|예요|에요)?\s*[.!]?\s*$/u;
const KO_REQUEST = /(줘|주세요|해라|하라|해|만들|작성|정리|보내|걸어)\S*\s*[.!]?\s*$/u;
const EN_QUESTION = /^(what|how|why|who|when|where|which|is|are|was|were|do|does|did|can|could|should|will|would)\b/i;

/** CUSTOMER-A-REHEARSAL-1208 D9 — a line that asks rather than orders: ends with «?», or a short Korean/English question form. */
export function isQuestionLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (QUESTION_END.test(t)) return true;
  if (t.length <= 60 && EN_QUESTION.test(t)) return true;
  return t.length <= 40 && KO_QUESTION.test(t) && !KO_REQUEST.test(t);
}
