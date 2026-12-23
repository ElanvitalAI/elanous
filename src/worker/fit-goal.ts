// CHILD-GETS-THE-WHOLE-CONTEXT: a goal is never cut on its way to a body. A goal that would fill the brain's window stands whole in a
// file of the body, and the brain gets its first and last parts with the path. 세 얼굴: 관측 = `capsule.goal fitted` · 판단 근거 = the
// model's own window (worker-fleet.yaml brief.inline) · 수복 = the text itself says where the rest is and to read it first.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/worker-fleet.yaml';
import { debug } from '../debug/log.js';
import { resolveModelContextWindow } from '../models/context-window.js';

const inline = policy.brief.inline as { window_share: number; bytes_per_token: number; unknown_window_tokens: number; max_bytes: number };

/** The first (or last) `bytes` of a text, never half a character. */
const part = (text: Buffer, bytes: number, end: boolean): string =>
  (end ? text.subarray(-bytes) : text.subarray(0, bytes)).toString('utf8').replace(end ? /^\uFFFD+/ : /\uFFFD+$/, '');

/** `sent` = the program argument that will carry the goal; quotes and lines grow in it, so its bytes are the ones the server counts. */
export function fitGoal(goal: string, model: string | undefined, dir: string, sent: (goal: string) => string = text => text): string {
  const window = resolveModelContextWindow(model) ?? inline.unknown_window_tokens;
  const room = Math.floor(window * inline.window_share * inline.bytes_per_token), whole = Buffer.from(goal);
  const fits = (text: string) => Buffer.byteLength(text) <= room && Buffer.byteLength(sent(text)) <= inline.max_bytes;
  if (fits(goal)) return goal;
  const file = join(dir, 'goal-whole.md');
  writeFileSync(file, goal);
  debug.log('capsule.goal', 'fitted', { file, bytes: whole.length, room, window, model: model ?? null });
  const says = `This goal has ${goal.split('\n').length} lines and ${whole.length} bytes, more than fits here. All of it is in ${file}. Read that file to its end before you change anything.`;
  for (let half = Math.floor(room / 2); half > 100; half = Math.floor(half * 0.9)) {
    const text = `${says} Its first and last parts are below.\n\n${part(whole, half, false)}\n\n[The part between is in ${file}.]\n\n${part(whole, half, true)}`;
    if (fits(text)) return text;
  }
  if (Buffer.byteLength(sent(says)) > inline.max_bytes) throw new Error(`what goes with the goal is more than one program argument holds: ${Buffer.byteLength(sent(''))} bytes`);
  return says;
}
