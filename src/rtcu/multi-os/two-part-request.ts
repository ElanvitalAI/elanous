export interface ComputerPart {
  readonly computer: 'windows' | 'mac';
  readonly words: string;
  readonly usesResultOf: number | null;
}

/** Recognize an ordered handoff among two computers, including a return to the first. */
export function twoPartRequest(say: string): readonly ComputerPart[] | null {
  const pattern = /윈도우|윈도|\bwindows\b|\bvirtual\s+(?:pc|machine)\b|\bpc\s*에서|맥|\bmac\b|이\s*컴퓨터에서/gi;
  const matches = [...say.matchAll(pattern)];
  if (matches.length !== 2 && matches.length !== 3) return null;
  const computer = (word: string): ComputerPart['computer'] => /^(?:윈도|windows|virtual\s+(?:pc|machine)|pc)/i.test(word) ? 'windows' : 'mac';
  const computers = matches.map(match => computer(match[0]));
  if (computers[0] === computers[1] || (computers.length === 3 && computers[2] !== computers[0])) return null;
  // Only an explicit declaration changes the existing linked-plan default.
  const independent = matches.length === 2 && /^\s*independently\s*:/i.test(say);
  const parts = matches.map((match, index) => ({
    computer: computers[index]!,
    words: say.slice(index === 0 ? 0 : match.index!, matches[index + 1]?.index ?? say.length).trim(),
    usesResultOf: index === 0 || independent ? null : index - 1,
  }));
  return parts.every(part => part.words) ? parts : null;
}
