import { loadAloneRules } from './schema.js';

/** Only an explicit request for multiple participants merits a disclosure. */
export function aloneLine(question: string, way: string): string | undefined {
  if (!/(?:여럿이|여러\s*(?:ai|모델|인공지능|사람)|다수의\s*(?:ai|모델|사람)|\b(?:multiple|several|many|two)\s+(?:ais?|models?|agents?|people)\b)/i.test(question)) return undefined;
  const rules = loadAloneRules();
  const canonical = way === 'pipeline' ? 'sequential' : way === 'map-reduce' ? 'orchestrator-workers' : way;
  const minutes = rules.pattern_minutes[canonical];
  if (/[가-힣]/.test(question)) return `짧은 질문이라 혼자 답했습니다. 혼자 약 ${rules.minutes}분, 여럿이 ${minutes ? `약 ${minutes}분 걸립니다` : '걸리는 시간은 아직 측정되지 않았습니다'}. 원하시면 여럿이 할게요.`;
  return `I answered alone because the question is short. Alone takes about ${rules.minutes} min; several AIs take ${minutes ? `about ${minutes} min` : 'an unmeasured amount of time'}. I can use several anyway.`;
}
