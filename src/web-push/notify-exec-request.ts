// A handed-over task calls the person through the one door (ONE-DOOR-FOR-NOTICES).
import type { ExecRequest } from '../exec-requests/store.js';
import { insideHappened, ruleOfJob } from '../event-rules/inside.js';
import { noticeHappened, noticeOver } from '../notices/notice-door.js';

export async function notifyExecRequestTransition(opts: {
  id: string;
  text: string;
  from: ExecRequest['status'];
  to: ExecRequest['status'];
  pendingApprovals: number;
  /** A button of the person began it, after their yes: its end comes to their phone. */
  pressed?: true;
}): Promise<void> {
  const { id, text, from, to, pendingApprovals, pressed } = opts;
  const kind = from !== to && (to === 'done' || to === 'failed') ? `task_${to}` : pendingApprovals > 0 && from === to ? 'task_waiting' : null;
  if (kind === 'task_done' || kind === 'task_failed') insideHappened(kind === 'task_done' ? 'job_done' : 'job_failed', { once: `${kind}:${id}`, name: text, job: id });
  // An approval is answered at the headquarters page; a finished task has no page of its own yet, so Home.
  const ended = kind === 'task_done' || kind === 'task_failed' ? kind : null, rule = ended ? ruleOfJob(id) : null;
  if (rule?.told) noticeHappened({ key: `exec-${id}`, kind: ended === 'task_done' ? 'event_rule_result' : 'event_rule_told_failed', place: `event-rule:${rule.id}`, url: `/app/automations/?rule=${encodeURIComponent(rule.id)}`, name: rule.name, only: 'phone' });
  else if (pressed && ended) noticeHappened({ key: `exec-${id}`, kind: ended === 'task_done' ? 'event_rule_result' : 'event_rule_told_failed', place: `task:${id}`, url: '/app/home/', name: text, only: 'phone' });
  // The work of a rule began without the person's hand: unless they asked for its result, its end never rings their phone.
  else if (kind) noticeHappened({ key: `exec-${id}`, kind: rule ? ended === 'task_done' ? 'event_rule_work_done' : 'event_rule_work_failed' : kind, place: `task:${id}`, url: kind === 'task_waiting' ? '/app/headquarters/' : '/app/home/', name: text });
}
/** Its approval was answered: nothing waits for the person any more. */
export const execApprovalAnswered = (id: string): void => noticeOver(`exec-${id}`);
