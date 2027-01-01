// LIVE-EYES-TALK — what our side makes of the words the live service wrote down: where a sentence begins, when it means «stop», and what may
// not start by itself. The live model decides none of this.

/** The whole sentence says stop, alone or with our name. «버스가 멈춰 있어» does not. */
const STOP = /^(?:(?:엘라누스(?:야)?|elanous)[\s,.!]*)?(?:(?:아니|잠깐만?|야)[\s,.!]*)?(?:멈춰(?:\s?줘|요|\s?주세요)?|그만(?:해|\s?해\s?줘|하세요|\s?둬)?|정지|중지|스톱|스탑|stop(?:\s+(?:it|now|please))?|cancel)[\s.!?]*$/i;
export const saysStop = (sentence: string): boolean => STOP.test(sentence.trim());

/** Pays, sends or deletes: it waits for the person's press however long it stands there. */
const ASKS = /결제|계산|구매|주문|송금|이체|입금|환불|예약|보내|부쳐|부치|전송|발송|메일|문자|게시|올려|공유|초대|지워|지우|삭제|없애|비워|버려|버리|초기화|제거|\b(?:pay|buy|purchase|order|transfer|refund|book|send|mail|email|post|publish|share|invite|delete|remove|erase|wipe|reset)\b/i;
export const waitsForPress = (sentence: string): boolean => ASKS.test(sentence);

const NEW_SENTENCE_MS = 1400, AFTER_ANSWER_MS = 600; // not-policy: a pause this long begins another sentence; a shorter one does once an answer has begun («네» in the middle of a sentence does not cut it)
/** Puts the pieces of the service together into the sentence the person is saying now. */
export function sentenceNow(now: () => number = Date.now): { add(piece: string): string; read(): string; revision(): number; started(): boolean; /** An answer began. */ answered(): void; clear(): void } {
  let text = '', at = 0, answered = false, revision = 0;
  let began = false;
  return {
    add(piece) { const t = now(); began = !text || t - at > (answered ? AFTER_ANSWER_MS : NEW_SENTENCE_MS); if (t - at > (answered ? AFTER_ANSWER_MS : NEW_SENTENCE_MS)) { text = ''; revision++; } answered = false; text += piece; at = t; return text.trim(); },
    read: () => text.trim(), revision: () => revision, started: () => began, answered() { answered = true; }, clear() { text = ''; revision++; },
  };
}
const ANSWER_PAUSE_MS = 450; // not-policy: the same pause that lets the voice be heard again (talk.ts STILL_MS)
const SPOKEN_ON_MS = 5000; // not-policy: an interrupted answer went on for up to 3.9 s in two trials; one that goes on longer was not interrupted («네» in between)
/** One piece of text of the service. `start_ms`/`end_ms` = when it was spoken in the session; the pieces themselves arrive late and unevenly. */
export interface Piece { readonly delta?: string; readonly start_ms?: number; readonly end_ms?: number }

/** Puts the pieces of the service together: the sentence the person is saying, and the answer to it. The service marks no turns. What was spoken
 *  when decides, not what arrived when: a late piece of the question goes to the question, and an answer that has begun is only added to. */
export function wordsOfTalk(now: () => number = Date.now) {
  let question = '', offered = '', askedEnd = -Infinity, added: string[] = [];
  let answer = '', answerAt: number | null = null, answerEnd = -Infinity, ended: number | null = null; // ended = since when the person says something else
  const span = (piece: Piece): { from: number; to: number } => { const from = piece.start_ms ?? now(); return { from, to: Math.max(from, piece.end_ms ?? from) }; };
  /** The end of a sentence that already stands on the card. Only the service's own times can tell that from a correction. */
  const belongsToOffered = (piece: Piece): boolean => !question && !!offered && piece.start_ms !== undefined && piece.start_ms - askedEnd <= AFTER_ANSWER_MS;
  const shown = (): string => (ended === null ? answer : '');
  return {
    belongsToOffered,
    hear(piece: Piece): string {
      const { from, to } = span(piece), pause = from - askedEnd;
      const itsEnd = belongsToOffered(piece);
      added = itsEnd ? [...added, piece.delta ?? ''] : [];
      if (itsEnd) question = offered;
      else if (answerAt !== null && ended === null) { if (from >= answerAt && pause > AFTER_ANSWER_MS) { ended = from; question = ''; } }
      else if (pause > NEW_SENTENCE_MS) question = '';
      offered = '';
      question += piece.delta ?? ''; askedEnd = Math.max(askedEnd, to);
      return question.trim();
    },
    /** The answer as far as it was said, never a part of it: what an interrupted answer still says is not the beginning of the next one. */
    say(piece: Piece): string {
      const { from, to } = span(piece);
      if (answerAt === null || (ended !== null && from - answerEnd >= ANSWER_PAUSE_MS)) { answer = ''; answerAt = from; ended = null; }
      else if (ended !== null && from - ended > SPOKEN_ON_MS) ended = null;
      answer += piece.delta ?? '';
      answerEnd = Math.max(answerEnd, to);
      return shown();
    },
    question: (): string => question.trim(), answer: shown,
    /** «Stop» said right behind the sentence that stands on the card, however the service cut it into pieces. */
    stopBehind: (): boolean => added.some((_, at) => saysStop(added.slice(at).join(''))),
    /** The sentence went to the card; its last piece may still come. */
    offer(): void { offered = question || offered; question = ''; },
    clear(): void { question = ''; offered = ''; added = []; },
  };
}
