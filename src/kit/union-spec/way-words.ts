import type { PatternFacts } from './choose.js';

// Weak words are useful for large jobs, but only the named expressions request a way.
export const wayWords: Record<keyof PatternFacts, { fact: RegExp; named: RegExp }> = {
  fixedOrder: { fact: /\b(?:then|after|pipelines?|sequenc(?:e|es|ed|ing)|first\b.*\bthen)\b|차례로|차례대로|단계별로/u, named: /\b(?:pipelines?|sequenc(?:e|es|ed|ing))\b|차례로|차례대로|단계별로/u },
  clearPassTest: { fact: /\b(?:verif(?:y|ies|ied|ying)|test(?:s|ed|ing)?|check(?:s|ed|ing)?|pass(?:es|ed|ing)?|green)\b|확인해\s*줄\s*사람|틀린\s*데\s*없는지\s*따로\s*확인/u, named: /\bverif(?:y|ies|ied|ying)\b|확인해\s*줄\s*사람|틀린\s*데\s*없는지\s*따로\s*확인/u },
  independentParts: { fact: /\b(?:parallel(?:s|ed|ing)?|independent|each|fan.?out|parts)\b|나눠서|나누어서|각각\s*맡아/u, named: /\b(?:parallel(?:s|ed|ing)?|independent|fan.?out|parts)\b|나눠서|나누어서|각각\s*맡아/u },
  needsExpert: { fact: /\b(?:handoffs?|experts?|specialists?|tak(?:e|es|ing)\s+over)\b|이어받아|담당에게\s*넘겨/u, named: /\b(?:handoffs?|experts?|specialists?|tak(?:e|es|ing)\s+over)\b|이어받아|담당에게\s*넘겨/u },
  competingExplanations: { fact: /\b(?:debat(?:e|es|ed|ing)|discuss(?:es|ed|ing)?|opinions|alternatives)\b|찬반|토론|양쪽\s*입장|번갈아/u, named: /\b(?:debat(?:e|es|ed|ing)|discuss(?:es|ed|ing)?|opinions|alternatives)\b|찬반|토론|양쪽\s*입장|번갈아/u },
  sharedBoard: { fact: /\b(?:boards?|shared\s+tasks|coordinat(?:e|es|ed|ing)|blackboards?)\b|같이\s*찾아\s*보며|서로\s*본\s*것을\s*나누며/u, named: /\b(?:boards?|shared\s+tasks|coordinat(?:e|es|ed|ing)|blackboards?)\b|같이\s*찾아\s*보며|서로\s*본\s*것을\s*나누며/u },
};
