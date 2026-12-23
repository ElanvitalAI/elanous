// The last step of a guardian pulse. 12-23: five pulses in a row were killed at the trigger node's limit while a letter was being answered,
// and because the report was written after the mail, each of them left nothing behind.
import { budget, tickRead, withTickBudget } from './index.js';
import type { OwnInboxPassReport } from '../../loop-agent/own-inbox-pass.js';

export interface ReportThenMail {
  readonly startedMs: number;
  /** The policy that says when mail must end, in seconds from `startedMs`. */
  readonly endPolicy: string;
  readonly policies: Readonly<Record<string, number>>;
  write(report: object): Promise<void>;
  mail(): Promise<OwnInboxPassReport | null>;
  readonly clock?: () => number;
}

/** Write what the pulse did, answer mail until `endPolicy` seconds after it began, then write again with the mail. A letter that is cut stays unread. */
export async function reportThenMail(report: object, d: ReportThenMail): Promise<void> {
  const clock = d.clock ?? Date.now;
  await d.write({ ...report, inbox: { pending: true }, cliElapsedMs: clock() - d.startedMs });
  const time = budget(d.endPolicy, d.policies, { startedMs: d.startedMs, clock });
  let inbox: object | null;
  try {
    const got = await withTickBudget(time, () => tickRead(Infinity, () => d.mail()));
    inbox = got && (got.read || got.hands.open || got.fold.seen) ? got : null;
  } catch (e) { inbox = { cut: e instanceof Error ? e.message : String(e) }; }
  Object.assign(report, { ...(inbox ? { inbox } : {}), cliElapsedMs: clock() - d.startedMs });
  await d.write(report);
}
