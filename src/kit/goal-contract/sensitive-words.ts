/**
 * ONE-LIST-OF-SENSITIVE-WORDS (12-31): which words of a promise are about money, secrets, permissions, deletion or customers. Three places kept
 * a list of their own; a cell about a class code was in none of them and was signed by one reader. This is the widest of the three and what
 * was missing. A new word is added here only.
 */

/** Words that say it by themselves. The first line matches inside longer names too (`MASK_PASSWORD_VALUES`). */
const SAYS_IT: readonly RegExp[] = [
  /money|secret|password|token|permission|authorize|delet(?:e|ion)/iu,
  /\b(?:payments?|billing|finance|financial|refunds?|customers?|destroy|credentials?|vaults?|coupons?|api[- ]keys?|personal data)\b|security[- ]?4|redeem|class[- ]?codes?\b/iu,
  /\b(?:eras(?:e|es|ed|ing)|wip(?:e|es|ed|ing))\b/iu,
  /고객|회원|지우(?![개로])|지워|지운|비밀|권한|삭제|결제|금융|금전|보안|돈|금고|자격 증명|개인정보|환불|쿠폰|수업 ?코드|코드 받기/u,
];
/** What only looks like one of them: a field of a contract quoted in a text, a number of model tokens, and «돈다» (it runs). */
const NOT_IT = /\bsecurity4\s*[=:]\s*"?(?:none|unknown)\b"?|\b[\d,.]+k? tokens?\b|돈(?=다(?![가-힣]))/giu;
/** Words that ordinary cells use often: they count together with what is done to the thing, in the same sentence. A run on our own subscriptions is no such thing. */
const THING = /(?<!\brun on )subscriptions?\b|\bprices?\b|\bpricing\b|\bcredits?\b|구독|가격|요금|크레딧/iu;
const DONE_TO_IT = /\b(?:chang\w*|show(?:s|n|ed)?|sen(?:d|ds|t)|spen(?:d|ds|t|ding)|pa(?:y|ys|id)|charg\w*|buy(?:s|ing)?|bought|cancel\w*|renew\w*|agree\w*|asks?|asked|limits?)\b|바꾸|바뀌|바꿔|보이|보여|보내|쓴다|써서|청구|해지|넘어가|소진|유료/iu;

export function sensitiveWords(text: string): boolean {
  const said = text.replace(NOT_IT, ' ');
  return SAYS_IT.some(words => words.test(said)) || said.split(/[.!?;·\n]+/u).some(part => THING.test(part) && DONE_TO_IT.test(part));
}
