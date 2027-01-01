import { redactSecretText } from '../../debug/secret-redaction.js';
import type { ChildResult } from '../../worker/subagent-scale-out.js';
import { jsonAnswer } from './json-answer.js';

/** A transient observation, not part of the recorded result. */
export interface Said {
  member: string;
  part: string;
  id: string;
  state: 'waiting' | 'started' | 'said' | 'ended';
  seconds?: number;
  text?: string;
  ok?: boolean;
}

/** Never display a JSON protocol object as if it were a member's words. */
export function firstWords(output: string): string {
  const trimmed = output.trim();
  let value: unknown;
  try { value = jsonAnswer(trimmed); } catch {
    // An incomplete or malformed object is not safe to display as prose.
    if (/^[\s`]*[\[{]/.test(trimmed) || trimmed.includes('```')) return '';
    value = trimmed;
  }
  if (value && typeof value === 'object') {
    const object = value as { answer?: unknown; result?: unknown };
    value = typeof object.answer === 'string' ? object.answer : object.result;
  }
  if (typeof value !== 'string') return '';
  return redactSecretText(value.trim()).split('\n').slice(0, 3).join('\n').slice(0, 500);
}

/**
 * Observe a launch without allowing the observer to change its result.
 * Notifications are scheduled in order and never awaited by the work.
 */
export async function observeLaunch(
  member: string, part: string,
  launch: (progress: { waiting(seconds: number): void; started(): void; text(output: string): void }) => Promise<ChildResult>,
  listener?: (event: Said) => void | Promise<void>,
  admissionManaged = false,
  id = part,
): Promise<ChildResult> {
  const emit = (event: Omit<Said, 'id'>) => {
    if (!listener) return;
    setTimeout(() => { try { Promise.resolve(listener({ ...event, id })).catch(() => {}); } catch { /* observer is optional */ } }, 0);
  };
  let waiting = false, started = false, spoken = false;
  let output = '';
  const progress = {
    waiting(seconds: number) { waiting = true; emit({ member, part, state: 'waiting', seconds }); },
    started() { if (!started) { started = true; emit({ member, part, state: 'started' }); } },
    text(delta: string) {
      if (spoken) return;
      output += delta;
      // Wait for a complete line or complete JSON, so partial credentials and
      // partial protocol syntax are not accidentally sent to the UI.
      if (!output.includes('\n')) { try { JSON.parse(output); } catch { return; } }
      const text = firstWords(output);
      if (text) { spoken = true; emit({ member, part, state: 'said', text }); }
    },
  };
  try {
    const pending = launch(progress);
    // A port capable of admission reporting signals waiting synchronously.
    if (!admissionManaged && !waiting) progress.started();
    const result = await pending;
    if (!started && !waiting) progress.started();
    const text = firstWords(result.output);
    if (text && !spoken) emit({ member, part, state: 'said', text });
    emit({ member, part, state: 'ended', ok: result.ok });
    return result;
  } catch (error) {
    emit({ member, part, state: 'ended', ok: false });
    throw error;
  }
}
