// Shared by browser and desktop. No PCM, gain threshold, persistence or model calls.
export const askAddressee = '엘라누스에게 하신 지시인가요? “엘라누스”로 시작해 다시 말씀해 주세요.';

type Decision =
  | { kind: 'command'; text: string }
  | { kind: 'context'; text: string }
  | { kind: 'recall'; text: string }
  | { kind: 'unknown' };

const addressed = /^(?:엘라누스(?:야|에게)?|(?:hey\s+)?elanous)(?:\s*[,，:]\s*|\s+|$)/i;
const otherSpeaker = /^(?:여보세요|네[, ]|응[, ]|안녕|[가-힣]+\s*(?:님|씨|야|아)[, ！!]|(?:회의|통화|전화)(?:\s*중|에서|로))/;
const reported = /(?:라고|다고|자고|냐고|달라고|라던데|랬어|했대|했어|했어요|하자|할게|할까요|인가요|맞죠|입니다|네요)[.!?]*$|[“”"「」]|\b(?:said|told|asked|says)\b/i;
const multipleStatements = /[\r\n]|[.!?]\s+/;
const politeRequest = /(?:주시면 감사하겠습니다|부탁드립니다)[.!?]*$/;
const koreanRequest = /(?:줘|주세요|줄래요?|해라|하라|열어|닫아|꺼|보여|만들어|옮겨|지워|부탁해요?|(?:실행|요약|정리|검색|시작|중지|추가|삭제|이동|확인)(?:해)?)[.!?]*$/;
const speechControl = /^(?:(?:please\s+)?(?:stop|cancel|continue|keep going)(?:\s+(?:speaking|talking))?|(?:멈춰|멈춰줘|그만|취소|계속|계속해|계속해줘))[.!?]*$/i;
const englishRequest = /^(?:please\s+)?(?:open|close|show|summarize|run|search|create|start|stop|change|revise)\b/i;
// Clearly declarative, non-addressed Korean statements; requests and questions remain ambiguous.
// They need another word before them: one word alone may be an answer to Elanous.
const ambientStatement = /(?:\S\s+\S*(?:좋아|이야|었어)|비가\s*와요)[.!]*$/;
// «좋아», «아니야» answer somebody, maybe Elanous: the person gets the question.
// «응 좋아» is a common other-speaker conversational acknowledgement and is handled as context below.
// Short answers may address Elanous; the known other-speaker phrase remains context.
const shortAnswer = /^(?:(?:응|어|아|네|예|그래|아니|난|나는|정말|진짜|너무|아주|참)[\s,]+)*(?:좋아|아니야)[.!]*$/;

// In an explicitly opened ELS command popup a complete workspace operation
// already has a target. Never infer that from a substring in free speech.
const popupOperation = /^(?:새\s*(?:셸|쉘|pane|창)(?:을|를)?\s*(?:열어|만들어)|(?:\S+\s*(?:워크스페이스|공간)에\s*)?탭\s*\S+?(?:을|를)?\s*(?:추가|만들어|열어)|\S+\s*(?:탭|워크스페이스|공간)(?:을|를|으로|로)?\s*(?:삭제|닫아|지워|만들어|추가|옮겨|이동))(?:해)?(?:\s*줘|\s*주세요)?[.!?]*$/;

// One adjacent pair per session, never concatenated into command text.
export function createAddresseeGate(source: 'mic' | 'popup') {
  let previous = '', latest = '';
  function decide(input: string): Decision {
    const text = input.trim();
    const prefix = addressed.exec(text);
    const body = prefix ? text.slice(prefix[0].length).trim() : text;
    if (!prefix && shortAnswer.test(body) && !/^응\s+좋아[.!]*$/.test(body)) return { kind: 'unknown' };
    if (otherSpeaker.test(body) || reported.test(body) || multipleStatements.test(body)
        || (!prefix && ambientStatement.test(body) && !koreanRequest.test(body) && !englishRequest.test(body))
        || (/습니다[.!?]*$/.test(body) && !(prefix && politeRequest.test(body)))) {
      previous = latest;
      latest = text;
      return { kind: 'context', text };
    }
    if (prefix && /^주변 대화 보여줘[.!?]*$/.test(body)) {
      return { kind: 'recall', text: [previous, latest].filter(Boolean).join(' · ') || '주변 대화 없음' };
    }
    // A playback control joined to another request is ambiguous, not a revision.
    if (/^(?:(?:please\s+)?(?:stop|cancel|continue|keep going)(?:\s+(?:speaking|talking))?\s+and\b|(?:멈추고|멈춰서|(?:멈춰(?:줘)?|그만|취소|계속(?:해(?:줘)?)?)\s*(?:그리고|하고|또)))/i.test(body)) return { kind: 'unknown' };
    // An app-qualified instruction keeps its target, but tests the task verb.
    const request = body.replace(/^[^:]{1,60}:\s+/, '');
    // Possessive pronouns and 의-marked owners before 꺼 denote ownership, not a shutdown request.
    const possession = /(?:^|\s)(?:(?:내|네|니|제|저의|나의|너의|우리|저희|누구의?|자기|그의|그녀의)|\S+의)\s*꺼[.!?]*$/.test(request);
    if (prefix && !possession && (speechControl.test(body) || koreanRequest.test(request) || englishRequest.test(request) || politeRequest.test(request))) {
      return { kind: 'command', text: body };
    }
    if (!prefix && source === 'popup' && popupOperation.test(text)) return { kind: 'command', text };
    return { kind: 'unknown' };
  }
  return { decide, clear() { previous = latest = ''; } };
}

/** The PWA socket's final transcript handler. Never submit partial or assistant events. */
export function createVoiceTranscriptHandler(sinks: {
  submit: (text: string) => void;
  notify: (text: string) => void;
  context?: (text: string) => void;
  onWakeState?: (state: 'standby' | 'listening') => void;
  bargeIn?: {
    speaking: () => boolean;
    interrupt: () => void;
    observe: (branch: 'stop' | 'revise' | 'continue', reason: string) => void;
  };
}) {
  const gate = createAddresseeGate('mic');
  let state: 'standby' | 'listening' = 'standby';
  let closed = false;
  function transition(next: typeof state) {
    if (state === next) return;
    state = next;
    sinks.onWakeState?.(state);
  }
  const handle = (event: { kind: 'partial' | 'final' | 'assistant'; text: string }) => {
    if (closed || event.kind !== 'final' || !event.text.trim()) return;
    // Local transcript-only judgment: reuse the command address grammar. A bare
    // wake word releases standby but grants no authority to subsequent speech.
    const text = event.text.trim().replace(/[.!?]+$/, '');
    const prefix = addressed.exec(text);
    if (prefix && !text.slice(prefix[0].length).trim()) {
      // A bare wake word is itself an ambiguous utterance in a transcript
      // stream: it must ask once rather than silently changing the route.
      sinks.notify(askAddressee);
      transition('listening');
      return;
    }
    const decision = gate.decide(event.text);
    const control = decision.kind === 'command' && speechControl.test(decision.text);
    if (sinks.bargeIn?.speaking()) {
      const keepGoing = control && /^(?:please\s+)?(?:continue|keep going|계속)/i.test(decision.text);
      const branch = decision.kind !== 'command' || keepGoing ? 'continue' : control ? 'stop' : 'revise';
      sinks.bargeIn.observe(branch, decision.kind === 'command' ? 'addressed command' : decision.kind);
      if (branch !== 'continue') sinks.bargeIn.interrupt();
      if (control) { transition('standby'); return; } // A speech control must never become a new task.
    }
    if (control) { transition('standby'); return; }
    switch (decision.kind) {
      case 'context': sinks.context?.(decision.text); break;
      case 'recall': sinks.notify(decision.text); break;
      case 'unknown': sinks.notify(askAddressee); break;
      case 'command': transition('standby'); sinks.submit(decision.text); break;
    }
  };
  return Object.assign(handle, {
    state: () => state,
    close() { closed = true; state = 'standby'; gate.clear(); },
  });
}
