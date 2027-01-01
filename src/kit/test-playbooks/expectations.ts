export type Expectation = Record<string, unknown>;

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);

/** Judge only what the page observed; an answer equal to the question is not an answer. */
export function matchesExpectation(expect: Expectation | undefined, seen: unknown, inputs: Record<string, unknown> = {}): boolean {
  if (!expect || !record(expect)) return true;
  const raw = record(seen) ? seen : { text: seen };
  const observation = record(raw.visible) ? raw.visible : raw;
  if (expect.before && record(expect.before)) {
    const before = expect.before;
    if (record(before.absent)) return raw.absent === true;
  }
  if (expect.visible && record(expect.visible)) {
    if (!record(observation)) return false;
    if (!Object.entries(expect.visible).every(([key, value]) => observation[key] === value)) return false;
  }
  if (expect.text !== undefined && (observation.text ?? raw.text) !== expect.text) return false;
  // Words asked for without naming an element are looked for on the whole page, not in the thing that was just pressed.
  if (expect.contains !== undefined && !String((expect.visible ? observation.text : undefined) ?? raw.text ?? '').includes(String(expect.contains))) return false;
  if (expect.not_empty === true) {
    const text = String(observation.text ?? raw.text ?? '').trim();
    if (!text) return false;
    const question = inputs.question;
    if (typeof question === 'string' && question.trim() && text === question.trim()) return false;
  }
  return true;
}
