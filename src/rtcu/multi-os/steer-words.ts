/** Bounded recognition only: unknown requests stay in the normal conversation. */
export type SteeringWords =
  | { kind: 'stop'; target: 'windows' | 'mac' | 'both' }
  | { kind: 'clarify' }
  | { kind: 'unrelated' };

export function recognizeSteeringWords(input: string): SteeringWords {
  const text = input.trim().toLowerCase().replace(/[.!?。！？]+$/u, '').trim();
  if (/^(?:stop|멈춰)$/u.test(text)) return { kind: 'stop', target: 'both' };
  const windows = /\bwindows\b|윈도우(?:즈)?/u.test(text);
  const mac = /\bmac(?:os)?\b|맥(?:북)?/u.test(text);
  const stop = /\bstop\b|멈춰|중단/u.test(text);
  if (!stop) return { kind: 'unrelated' };
  // Only accept explicit whole-sentence commands; never infer intent from prose.
  if (/^(?:stop (?:both|everything)|(?:둘 다|모두) (?:멈춰|중단해))$/u.test(text)) return { kind: 'stop', target: 'both' };
  const en = /^stop (?:the )?(windows|mac)(?: side)?(?:,? (?:and )?(?:continue|go on) with (?:the )?(windows|mac))?$/u.exec(text);
  if (en) {
    if (en[2] && en[1] === en[2]) return { kind: 'clarify' };
    return { kind: 'stop', target: en[1] as 'windows' | 'mac' };
  }
  const ko = /^(윈도우(?:즈)?|맥(?:북)?)(?: 쪽)?(?:은|는|을|를)? (?:멈춰|중단해)(?:,? (윈도우(?:즈)?|맥(?:북)?)(?: 쪽)?(?:은|는|을|를)? (?:계속해|계속))?$/u.exec(text);
  if (ko) {
    const target = ko[1]!.startsWith('윈도우') ? 'windows' : 'mac';
    if (ko[2] && (ko[2].startsWith('윈도우') ? 'windows' : 'mac') === target) return { kind: 'clarify' };
    return { kind: 'stop', target };
  }
  return windows || mac || /^(?:stop|멈춰|중단)/u.test(text) ? { kind: 'clarify' } : { kind: 'unrelated' };
}
