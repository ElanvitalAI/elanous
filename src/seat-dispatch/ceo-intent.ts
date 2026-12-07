import { runGh } from '../decisions/decision-cards.js';
import { openMsgStore } from '../msg/msg-store.js';
import type { UserConfig } from '../user-config/types.js';
import type { CeoCommandDeps } from './ceo-commands.js';
import { jevDecide, jevSite, jevSiteQuestion, type JevDecideDeps } from '../kit/jev-decide/index.js';

/** Endings are ordered from explicit punctuation to Korean question endings. Every row has a test example. */
export const CEO_QUESTION_ENDINGS = [
  /[?？]$/,
  /야$/,
  /니$/,
  /나요$/,
  /까요$/,
  /인가요$/,
  /어때$/,
  /알려\s?줘$/,
  /보여줘$/,
  /상황$/,
  /어디까지$/,
] as const;

export function classifyCeoIntent(text: string): 'question' | 'task' {
  const body = text.trim();
  return CEO_QUESTION_ENDINGS.some((ending) => ending.test(body)) ? 'question' : 'task';
}

export type CeoIntentJudgment = { intent: 'question' | 'task'; judgedBy: 'rule' | 'jev' | 'fallback' };

/** Ask Jev only in the endings rule's grey band. Its logged decision and YAML policy own the evidence;
 * an unavailable, slow or uncertain answer returns the existing rule verdict. */
export async function classifyCeoIntentJudged(text: string, deps: JevDecideDeps = {}): Promise<CeoIntentJudgment> {
  const rule = classifyCeoIntent(text);
  if (rule === 'question') return { intent: rule, judgedBy: 'rule' };
  if (!text.trim()) return { intent: rule, judgedBy: 'fallback' };
  const site = jevSite('seat-dispatch.ceo-intent', deps.table);
  const question = jevSiteQuestion(site, 'wantsAnswer');
  if (!question) return { intent: rule, judgedBy: 'fallback' };
  const decided = await jevDecide({ site, state: { text }, questions: { wantsAnswer: question } }, deps);
  if (!decided.ok) return { intent: rule, judgedBy: 'fallback' };
  const answer = decided.response.answers?.wantsAnswer;
  const p = answer?.type === 'noul' ? answer.noul : undefined;
  return typeof p === 'number' && Number.isFinite(p) && p >= site.threshold && p <= 1
    ? { intent: 'question', judgedBy: 'jev' }
    : { intent: rule, judgedBy: 'fallback' };
}

/** The same channel + seat inbox delivery dependencies used by /coo, /cto, /cmo and /cxo. */
export function ceoTaskDeps(cfg: UserConfig, ownerId: string | null): CeoCommandDeps {
  const replyTarget = (cfg.raw?.decisions as { replyGhPr?: unknown } | undefined)?.replyGhPr;
  return {
    ownerId,
    replyTarget: typeof replyTarget === 'string' ? replyTarget : null,
    runGh,
    append: (message) => {
      const store = openMsgStore();
      try { return store.append(message); } finally { store.close(); }
    },
  };
}
