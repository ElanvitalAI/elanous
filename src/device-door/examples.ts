// The host's invitation is the only source of subjects; never invent another kind of work.
export function examplesFor(invite: readonly string[] | undefined, maySay: boolean, turn = 0): string[] {
  const subjects = invite?.filter((s) => s.trim()) ?? [];
  if (!maySay || !subjects.length) return [];
  const forms = ['% 하나 만들어 주세요', '% 하나 부탁해요', '% 하나 해 주세요', '% 하나 더 만들어 주세요', '% 하나 보여 주세요', '% 하나 해 주실래요'];
  return Array.from({ length: 3 }, (_, i) => forms[(turn * 3 + i) % forms.length]!.replace('%', subjects[(turn * 3 + i) % subjects.length]!)); // not-policy: three suggestions fit above the microphone
}
