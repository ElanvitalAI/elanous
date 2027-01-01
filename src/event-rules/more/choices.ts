/** Owner-authored choices. Event fields are never used to build these values. */
export type RuleChoice = Readonly<{ label: string } & ({ action: 'nothing' } | { action: 'run'; actionId: string } | { action: 'work'; sentence: string })>;

/** Check the complete choice set, without normalizing the words shown to the person. */
export function checkChoices(value: unknown): readonly RuleChoice[] {
  // source: 내부 문서 `BARO` — a rule has at most four choices.
  if (!Array.isArray(value) || value.length === 0 || value.length > 4) throw new Error('choices');
  const labels = new Set<string>();
  let nothing = false;
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('choices');
    const choice = item as Record<string, unknown>;
    const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v);
    if (!text(choice.label) || labels.has(choice.label)) throw new Error('choices');
    labels.add(choice.label);
    const keys = Object.keys(choice);
    if (choice.action === 'nothing' && keys.length === 2) nothing = true;
    else if (choice.action === 'run' && keys.length === 3 && text(choice.actionId)) { /* fixed action ID */ }
    else if (choice.action === 'work' && keys.length === 3 && text(choice.sentence)) { /* owner's sentence */ }
    else throw new Error('choices');
  }
  if (!nothing) throw new Error('choices');
  return value as RuleChoice[];
}
