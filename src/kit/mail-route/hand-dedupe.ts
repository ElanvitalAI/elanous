// KIT mail-route · ✋ by reference (HAND-RAISE-DOMAIN-ROUTING) — the post layer (MsgStore.post · `hand-ask:` ref) folds
// the same ✋ ask from the same seat inside the dedupe window into its first row. This module is what the asking seat is
// told instead: the first row's answer (the receiver's reply to the seat), or «still open at <rung>».
//
// 세 얼굴: 관측 = debug `msg.hand-ask.by-reference` (store) ⊕ the reference line the sender reads · 판단 근거 = the first
// row's thread (reply_to) — structured, never body text · 수복과 인계 = an unanswered first row keeps climbing on the hand
// ladder (10-min sweep) exactly as before; the repeat adds nothing to it.
import { canonicalMessageAddress, type Message, type MsgStore } from '../../msg/msg-store.js';

export interface HandAskReference {
  readonly firstId: number;
  readonly to: string;
  /** The reply that answers the first ✋ (null = still open). */
  readonly answer: Message | null;
  readonly line: string;
}

const oneLine = (s: string, n: number): string => { const t = s.replace(/\s+/gu, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

type HandAskThread = Pick<MsgStore, 'getMessage' | 'listReplies'>;
type HandAskAddress = Pick<Message, 'id' | 'to' | 'from'>;

function ownerReply(store: Pick<MsgStore, 'listReplies'>, first: HandAskAddress): Message | null {
  const owner = canonicalMessageAddress(first.to);
  const asker = canonicalMessageAddress(first.from);
  if (owner === asker) return null;
  let afterId = first.id;
  const pageSize = 100;
  for (;;) {
    const page = store.listReplies(first.id, pageSize, afterId);
    const answer = page.find((reply) =>
      canonicalMessageAddress(reply.from) === owner && canonicalMessageAddress(reply.to) === asker);
    if (answer || page.length < pageSize) return answer ?? null;
    afterId = page[page.length - 1]!.id;
  }
}

/** The original recipient's reply to the original asker. Never throws. */
export function handAskAnswer(store: HandAskThread, firstId: number, seat: string): Message | null {
  try {
    const first = store.getMessage(firstId);
    if (first && canonicalMessageAddress(first.from) === canonicalMessageAddress(seat)) return ownerReply(store, first);
  } catch { /* Fail open: the hand is still waiting. */ }
  return null;
}

/** The line a repeated ✋ gets instead of a new row. Pure over the store read. */
export function handAskReference(store: HandAskThread, first: HandAskAddress): HandAskReference {
  const answer = handAskAnswer(store, first.id, first.from);
  const line = answer
    ? `✋ answered by reference: same ask as #${first.id} — ${answer.from} answered #${answer.id}: ${oneLine(answer.body, 240)}`
    : `✋ by reference: same ask as #${first.id} is still open at ${first.to} — its answer resumes you; nothing new was sent`;
  return { firstId: first.id, to: first.to, answer, line };
}
