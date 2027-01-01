// Conservative, deterministic normalization: unknown words, names, numbers and
// negation are retained. A non-match is safer than losing a distinct fact.
export function samePoint(a: string, b: string): boolean {
  const canonical = (s: string) => s.normalize('NFKC').toLowerCase()
    .replace(/임대료/g, '월세').replace(/너무 높음/g, '부담')
    .replace(/주거비/g, '집값').replace(/상승한다|올라간다/g, '오른다')
    .replace(/감소한다|줄어든다/g, '내린다').replace(/늘어난다/g, '증가한다')
    .replace(/대중교통/g, '공공교통').replace(/일자리/g, '고용')
    .replace(/\brental costs\b/g, 'rent').replace(/\btoo expensive\b/g, 'high')
    .replace(/\bhousing costs\b/g, 'house prices').replace(/\bpublic transit\b/g, 'public transport')
    .replace(/\bjobs\b/g, 'employment').replace(/\bvehicles\b/g, 'cars')
    .replace(/\b(?:rises|increases|climbs)\b/g, 'grows')
    .replace(/\b(?:falls|declines|decreases)\b/g, 'drops')
    .replace(/\b(?:rapidly|quickly)\b/g, 'fast')
    .replace(/\s+/g, ' ').trim();
  return canonical(a) === canonical(b);
}
