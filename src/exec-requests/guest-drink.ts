// A deliberately narrow order grammar: unknown words and additional tasks are never silently discarded.
export interface DrinkOrder { readonly description: string }

const koreanCounts: Record<string, string> = { 하나: '한', 한: '한', 두: '두', 둘: '두', 세: '세', 셋: '세', 네: '네', 넷: '네' };
const englishCounts: Record<string, string> = { a: '한', one: '한', two: '두', three: '세', four: '네' };
const koreanPart = /^(따뜻한\s*물|물|커피|차|주스)(?:\s*(하나|한|두|둘|세|셋|네|넷)(?:\s*잔)?)?(?:\s*(?:만|좀))?$/u;
const englishPart = /^(?:(a|one|two|three|four)\s+)?(coffees?|teas?|waters?|juices?)$/iu;
const englishNames: Record<string, string> = { coffee: '커피', coffees: '커피', tea: '차', teas: '차', water: '물', waters: '물', juice: '주스', juices: '주스' };

export function parseDrinkOrder(sentence: string): DrinkOrder | null {
  const text = sentence.trim().replace(/[.!?~]+$/u, '').trim();
  let parts: string[];
  if (/[가-힣]/u.test(text)) {
    const body = text.replace(/^(?:저기요?|여기요?|저는|저희는?|혹시)[\s,]+/u, '').replace(/\s*(?:주세요|주십시오|주실래요|주시겠어요|줘요|줘|부탁해요|부탁합니다|부탁드려요|부탁드립니다|(?<=잔)이요)$/u, '').trim();
    if (body === text && !/(?:랑|하고|와|과)/u.test(body)) return null;
    parts = body.split(/\s*(?:이랑|랑|하고|와|과)\s*/u).map(part => {
      const m = koreanPart.exec(part.trim());
      return m ? `${m[1]} ${koreanCounts[m[2] ?? '한']} 잔` : '';
    });
  } else {
    const body = text.replace(/^(?:please\s+)?(?:can i (?:have|get)\s+|may i have\s+)?/iu, '').replace(/\s+please$/iu, '').trim();
    if (body === text && !/^please\b/iu.test(text)) return null;
    parts = body.split(/\s+and\s+/iu).map(part => {
      const m = englishPart.exec(part.trim());
      return m ? `${englishNames[m[2]!.toLowerCase()]} ${englishCounts[(m[1] ?? 'one').toLowerCase()]} 잔` : '';
    });
  }
  return parts.length && parts.every(Boolean) ? { description: parts.join(', ') } : null;
}
