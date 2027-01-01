import type { Focused, Receipt } from './land-graph.js';
import type { ReceiptFacts } from '../judge-butler/done-when.js';

/** Project the receipt reader's result without losing the failed merge step. */
export function judgeReceipt(pr: number, r: Receipt, f: Focused): ReceiptFacts {
  const focused = f === 'unreadable' ? (typeof r.focusedExit === 'number' ? { exit: r.focusedExit } : null) : 'swept' in f ? { exit: f.exit } : { pass: f.pass, fail: f.fail };
  return { ...(r.measuredOn !== undefined ? { pr, measuredOn: r.measuredOn, servers: r.servers, tests: r.tests, scenes: r.scenes } : {}), head: r.head, dir: r.dir, focusedFiles: r.focused.length, focused, focusedList: r.focused,
    ...(r.red?.failed.some(step => step.name === 'merge-main') ? { mergeMainError: true } : {}),
    ...(r.landingCommit !== undefined ? { landingCommit: r.landingCommit } : {}),
    ...(focused === null && r.red ? { stoppedAt: r.red.failed.length ? r.red.failed.map(step => step.name) : [r.red.failure || 'an unnamed step'] } : {}),
    ...(r.grade ? { grade: r.grade } : {}), focusedExit: r.focusedExit ?? null,
    ...(r.focusedBaseline ? { focusedBaseline: r.focusedBaseline } : {}), ...(r.baselineUnread ? { baselineUnread: r.baselineUnread } : {}), ...(r.reusedFrom ? { reusedFrom: r.reusedFrom } : {}) };
}
