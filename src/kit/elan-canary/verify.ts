// Independent content checker for the incident-clock cell. This is deliberately NOT a
// live completion authority: the caller must separately prove that `policyText` is
// exactly the bytes exposed to the body, and `answerText` its actual output.
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';

export interface IncidentClockCheck {
  readonly ok: boolean;
  readonly reason: string;
  readonly inputSha256: string;
  readonly outputSha256: string;
}

/** Checks bytes, never the artifact envelope's asserted facts. No default clock. */
export function checkIncidentClock(policyText: string, answerText: string): IncidentClockCheck {
  const hash = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  const base = { inputSha256: hash(policyText), outputSha256: hash(answerText) };
  const fail = (reason: string): IncidentClockCheck => ({ ...base, ok: false, reason });
  let doc: ReturnType<typeof parseDocument>;
  try { doc = parseDocument(policyText, { uniqueKeys: true }); } catch { return fail('invalid policy YAML'); }
  if (doc.errors.length) return fail('invalid policy YAML');
  let data: unknown;
  try { data = doc.toJS(); } catch { return fail('invalid policy YAML'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('invalid policy');
  const clock = (data as Record<string, unknown>).clock_min;
  if (!clock || typeof clock !== 'object' || Array.isArray(clock)) return fail('missing clock_min');
  const p1 = (clock as Record<string, unknown>).P1;
  if (!Number.isSafeInteger(p1) || (p1 as number) <= 0) return fail('invalid P1 clock');
  // Require exactly one explicit headline; a number elsewhere or envelope fact is not an answer.
  const answers = [...answerText.matchAll(/^\s*(?:[-*]\s*)?headline_value\s*[:=]\s*(\d+)\s*$/gimu)];
  if (answers.length !== 1) return fail('expected exactly one headline_value');
  if (Number(answers[0]![1]) !== p1) return fail('headline_value does not match P1 clock');
  return { ...base, ok: true, reason: 'P1 clock matches input snapshot' };
}

/** Content-only check for the two counting cells. The caller must establish that the
 * snapshot is complete and was actually exposed to the body; this function cannot
 * establish either property and MUST NOT be used alone as live completion authority. */
export function checkCountSnapshot(cell: 'organ-pack-count' | 'cron-trigger-count', files: readonly { path: string; text: string }[], answerText: string): IncidentClockCheck {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const hash = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  const base = { inputSha256: hash(JSON.stringify(sorted)), outputSha256: hash(answerText) };
  const fail = (reason: string): IncidentClockCheck => ({ ...base, ok: false, reason });
  if (!files.length) return fail('empty snapshot');
  const paths = new Set<string>();
  let count = 0;
  for (const file of sorted) {
    const validPath = cell === 'organ-pack-count' ? /^plugins\/[^/]+\/plugin\.yaml$/u : /^graphs\/triggers\/[^/]+\.yaml$/u;
    if (!validPath.test(file.path) || file.path.split('/').some(part => part === '.' || part === '..') || paths.has(file.path)) return fail('invalid or duplicate snapshot path');
    paths.add(file.path);
    let doc: ReturnType<typeof parseDocument>;
    try { doc = parseDocument(file.text, { uniqueKeys: true }); } catch { return fail('invalid snapshot YAML'); }
    if (doc.errors.length) return fail('invalid snapshot YAML');
    let data: unknown;
    try { data = doc.toJS(); } catch { return fail('invalid snapshot YAML'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('invalid snapshot document');
    const object = data as Record<string, unknown>;
    if (cell === 'organ-pack-count') {
      if (Object.hasOwn(object, 'organ')) {
        if (typeof object.organ !== 'string' || !object.organ.trim()) return fail('invalid organ declaration');
        count++;
      }
    } else {
      if (!Object.hasOwn(object, 'loop')) continue;
      const loop = object.loop;
      if (!loop || typeof loop !== 'object' || Array.isArray(loop)) return fail('invalid loop declaration');
      if (!Object.hasOwn(loop, 'trigger')) continue;
      const trigger = (loop as Record<string, unknown>).trigger;
      if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger)) return fail('invalid trigger declaration');
      const cron = (trigger as Record<string, unknown>).cron;
      if (cron !== undefined) {
        if (typeof cron !== 'string' || !cron.trim()) return fail('invalid cron declaration');
        count++;
      }
    }
  }
  const answers = [...answerText.matchAll(/^\s*(?:[-*]\s*)?headline_value\s*[:=]\s*(\d+)\s*$/gimu)];
  if (answers.length !== 1) return fail('expected exactly one headline_value');
  if (Number(answers[0]![1]) !== count) return fail('headline_value does not match snapshot count');
  return { ...base, ok: true, reason: 'count matches input snapshot (provenance not checked)' };
}
