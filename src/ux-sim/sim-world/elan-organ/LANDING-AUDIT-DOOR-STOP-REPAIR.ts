import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000, T0 = Date.parse('2026-12-09T00:30:00Z');
const head = (pr: number) => pr.toString(16).padStart(40, '0');
const key = 'landing-audit-door:repair-one:no-answer';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDING-AUDIT-DOOR-STOP-REPAIR',
  title: 'A late answer to the original no-answer closes the stopped door',
  async run(ctx) {
    const root = ctx.universeRoot, { policy } = loadIncidentPolicy();
    const notices: string[] = [];
    const incidents: IncidentIo = { stateRoot: root, policy: policy!, notify: n => { notices.push(n.key); } };
    const wrong = (description: string, expected: unknown, observed: unknown) => ({ ok: false as const, diff: `${description}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}` });
    const open = () => readIncidents(incidents).filter(i => i.state !== 'resolved' && i.key === key).map(i => `${i.owner} ${i.key}`);
    const audit = (minutes: number) => {
      const now = T0 + minutes * MIN;
      for (const agent of ['run-doctor', 'gate-desk']) { const f = join(root, 'loop-agents', agent, 'last-tick.json'); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, '{}'); utimesSync(f, new Date(now), new Date(now)); }
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      const rows = [901, 902, 903, 201].flatMap(pr => ['refused', 'decision'].map(event => JSON.stringify({ at: new Date(now - 5 * MIN).toISOString(), mode: 'live', event, action: 'refuse', cls: pr === 201 ? 'merge-conflict' : 'stale-head', why: pr === 201 ? 'needs-merge' : 'stale', pr, head: head(pr) })));
      writeFileSync(join(root, 'land-graph/ledger.jsonl'), rows.join('\n') + '\n');
      const result = runAudit({ stateRoot: root, nowMs: now, branchOf: () => 'OP/fix', incidents, run: () => ({ rc: 0, out: 'posted' }) });
      if ('reason' in result) throw new Error(result.reason);
      return readAudits(root).at(-1)!;
    };
    const first = audit(0);
    if (!first.acts.some(a => a.act === 'repair-one' && a.pr === 201 && a.rc === 0 && a.argv[0] === 'repair-wake' && a.out === 'repair-wake.json: queued')) return wrong('U1 real audit sends the repair request', 'repair-wake queued for PR 201', first.acts);
    const unanswered = audit(70);
    if (!unanswered.results?.some(r => r.pr === 201 && r.asked_at === first.at && r.result === 'no-answer')) return wrong('U1 original request is recorded unanswered', 'no-answer for the first request', unanswered.results);
    const stopped = audit(130);
    const expectedOpen = [`TC ${key}`];
    if (JSON.stringify(open()) !== JSON.stringify(expectedOpen) || notices.filter(n => n === key).length !== 1 || !stopped.acts.some(a => a.act === 'repair-one' && a.pr === 201 && a.out?.startsWith('door-stopped'))) return wrong('C1 two silent audits stop the door and notify its owner once', { open: expectedOpen, notices: 1, stopped: true }, { open: open(), notices, acts: stopped.acts });
    appendRepairRow(root, { at: new Date(T0 + 131 * MIN).toISOString(), pr: 201, head: head(201), result: 'repaired', why: 'synthetic only', synthetic: true });
    audit(140);
    if (JSON.stringify(open()) !== JSON.stringify(expectedOpen)) return wrong('E1 a synthetic answer cannot close the incident', expectedOpen, open());
    appendRepairRow(root, { at: new Date(T0 + 141 * MIN).toISOString(), pr: 201, head: head(201), result: 'repaired', why: 'merged main' });
    const answered = audit(150);
    const actual = answered.results?.find(r => r.asked_at === first.at && r.pr === 201)?.result ?? null;
    if (actual !== 'repaired' || open().length !== 0) return wrong('The original no-answer request lacks its late real answer and incident closure', { result: 'repaired', open: [] }, { result: actual, open: open() });
    return { ok: true };
  },
}];
