/** What a door says while its feature waits for the member database. */
export const notReadySentence = (language: string | null): string => /^en\b/i.test(language ?? '') ? 'This is not ready yet.' : '지금은 준비 중이에요.';
