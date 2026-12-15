// COPILOT-ABSORB ① — the draft, daemon side: the conductor's own clarify (prompt · parser · world receptors) once, without a
// run. Rules and the answer shape = entry.ts. A line the brain cannot turn into a checkable done-when is a chat line.
import { clarifyPrompt, parseClarified, type CopilotPolicy, type WorldFacts } from './goal.js';
import type { DraftAnswer } from './entry.js';

/** The world a draft reads when no folder is chosen yet (the first screen before the project pick): nothing about the folder is
 *  claimed — the brain is told it is unknown, and the person sees the draft before any folder is touched. */
export function noFolderWorld(): WorldFacts {
  return { workdir: '(no folder chosen yet — its files and whether it is a git repo are unknown; do not assume either)', git: false, files: [], heads: {} };
}

/** The conductor's clarify, once, without starting a run: goal ⊕ world → the draft checks, or «this is a chat line». */
export async function draftDoneWhen(
  goal: string,
  deps: { readonly policy: CopilotPolicy; readonly llm: (system: string, user: string) => Promise<string>; readonly world: WorldFacts },
): Promise<DraftAnswer> {
  const text = goal.trim();
  if (!text) return { kind: 'chat', why: 'empty line' };
  // CUSTOMER-A-REHEARSAL-1208 D9: a question is a chat line — no brain call (≈15 s on mbpo) and no goal card for «…몇 개야?».
  if (isQuestionLine(text)) return { kind: 'chat', why: 'a question' };
  const { system, user } = clarifyPrompt(text, deps.world, deps.policy, null);
  let answer: string;
  try { answer = await deps.llm(system, user); } catch (e) { return { kind: 'chat', why: `brain: ${e instanceof Error ? e.message : String(e)}` }; }
  const c = parseClarified(answer, deps.policy);
  if ('error' in c) return { kind: 'chat', why: c.error };
  if (c.doneWhen.length < deps.policy.clarify.minChecks) return { kind: 'chat', why: `only ${c.doneWhen.length} checks` };
  return { kind: 'goal', doneWhen: c.doneWhen, deliverable: c.deliverable, questions: c.questions };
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
