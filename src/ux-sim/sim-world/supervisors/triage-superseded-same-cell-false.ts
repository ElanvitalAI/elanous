import { applyTriageWithSmartMerge, livePrTriagePolicy, triageRows, type TriagePr } from '../../../kit/pr-aging/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIAGE-SUPERSEDED-SAME-CELL-FALSE',
  title: 'Same-cell implementation, simulation and RFC stay in triage while evidenced duplicates receive notice before close',
  async run(ctx) {
    const policy = livePrTriagePolicy();
    if (!policy) return { ok: false, reason: 'PR triage policy unavailable', diff: 'graphs/policies/pr-aging.yaml' };

    const now = new Date('2026-12-02T22:42:00+09:00');
    const cell = { id: 'LOOP-AGENT-V5-TASK-MODE', status: 'yellow' };
    const makePr = (pr: number, title: string, files: string[], body?: string): TriagePr => ({
      pr, head: pr.toString(16).padStart(40, '0'), title, files, ...(body ? { body } : {}),
      base: policy.readyBase, draft: true, labels: [], held: false, green: null,
      headAt: { at: now.getTime(), source: 'commit' },
      olderReceipt: false, redSteps: [], landRefusals: [], cell,
    });
    const implementation = ['src/synthetic/task-mode.ts'];
    const openPrs = [
      makePr(42088, 'Public task-mode RFC', ['docs/synthetic/task-mode.md']),
      makePr(42091, 'Task-mode simulation', ['src/ux-sim/synthetic/task-mode.ts']),
      makePr(42100, 'Task-mode implementation', implementation),
    ];
    const verify = async (prs: TriagePr[]) => {
      const rows = triageRows(prs, policy, now.getTime());
      const events: string[] = [];
      const result = await applyTriageWithSmartMerge(rows, policy, {
        ready: () => ({ ok: true }),
        close: pr => { events.push(`close #${pr}`); return { ok: true }; },
        notifySuperseded: row => { events.push(`notice #${row.pr} -> #${row.dupOf}`); return { ok: true }; },
        launchPregate: () => ({ ok: true }),
        alive: () => false,
        incidents: () => null,
      }, {}, now);
      ctx.recorder.event('sup:pr-triage', { rows, events, acts: result.acts });
      return { rows, events };
    };

    const replay = await verify(openPrs);
    if (replay.rows.length !== 3 || replay.rows.some(row => row.cls !== 'pregate') || replay.events.length) {
      return { ok: false, reason: 'Distinct deliverables lost their pregate eligibility', diff: JSON.stringify(replay) };
    }
    for (const replacement of [
      makePr(42100, 'Replacement with overlapping files', implementation),
      makePr(42100, 'Replacement with explicit declaration', ['src/synthetic/new-mode.ts'], 'Supersedes #42099'),
    ]) {
      const { rows, events } = await verify([
        ...openPrs.slice(0, 2), makePr(42099, 'Old implementation', implementation), replacement,
      ]);
      if (events.join(',') !== 'notice #42099 -> #42100,close #42099' ||
          rows.filter(row => row.pr !== 42099).some(row => row.cls !== 'pregate')) {
        return { ok: false, reason: 'Expected only the evidenced duplicate to be noticed and closed', diff: JSON.stringify({ rows, events }) };
      }
    }
    return { ok: true };
  },
}];
