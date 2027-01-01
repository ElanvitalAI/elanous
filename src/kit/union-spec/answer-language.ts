/** Consider every paragraph independently so a long passage does not drown out the question. */
export function answerLanguage(question: string): string {
  const prose = question.replace(/```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|'[^'\n]*'|“[^”]*”|‘[^’]*’/gu, ' ');
  const koreanQuestion = prose.split(/\n\s*\n/u).some(paragraph => {
    const letters = paragraph.match(/\p{L}/gu) ?? [];
    const korean = letters.filter(letter => /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u.test(letter)).length;
    return korean > 0 && korean / letters.length >= 0.3;
  });
  return koreanQuestion
    ? 'Use plain, polite Korean for all discussion and answers, without translated English wording. Leave field names, quotes, code and names unchanged.'
    : 'Use the language of the question for discussion and answers. Leave field names, quotes, code and names unchanged.';
}
