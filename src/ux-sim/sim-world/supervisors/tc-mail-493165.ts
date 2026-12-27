import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
const T0 = Date.parse('2026-12-09T00:30:00Z');
const head = (pr: number) => pr.toString(16).padStart(40, '0');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493165', title: 'A silent repair incident stays open when demand disappears',
  async run(ctx) {
    const root = ctx.universeRoot;
    const incidents: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const audit = (minutes: number, demand: boolean) => {
      const now = T0 + minutes * MIN;
      for (const agent of ['run-doctor', 'gate-desk']) {
        const f = join(root, 'loop-agents', agent, 'last-tick.json'); mkdirSync(join(f, '..'), { recursive: true });
        writeFileSync(f, '{}'); utimesSync(f, new Date(now), new Date(now));
      }
      const prs = demand ? [201, 901, 902, 903] : [];
      writeFileSync(join(root, 'land-graph/ledger.jsonl'), prs.flatMap(pr => ['refused', 'decision'].map(event => JSON.stringify({
        at: new Date(now - 5 * MIN).toISOString(), mode: 'live', event, action: 'refuse', cls: pr === 201 ? 'merge-conflict' : 'stale-head',
        why: pr === 201 ? 'needs-merge' : 'stale', pr, head: head(pr),
      }))).join('\n') + '\n');
      runAudit({ stateRoot: root, nowMs: now, branchOf: () => 'OP/fix', incidents, run: () => ({ rc: 0, out: 'posted' }) });
      return readAudits(root).at(-1)!;
    };
    audit(0, true); audit(70, true);
    const stopped = audit(130, true);
    if (!stopped.acts.some(a => a.act === 'repair-one' && a.pr === 201 && a.rc === null && a.out?.startsWith('door-stopped'))) return { ok: false, diff: 'repair not stopped after two unanswered audits' };
    audit(900, false);
    const open = readIncidents(incidents).filter(i => i.state !== 'resolved').map(i => `${i.owner} ${i.key}`);
    ctx.recorder.event('incident-after-silence', { open });
    if (!open.includes('TC landing-audit-door:repair-one:no-answer')) return { ok: false, diff: `silent incident resolved without verification: ${JSON.stringify(open)}` };
    // The refused row has aged out of the lane's window. The audit's explicit request
    // must still reach the real lane, not merely be acknowledged by the wake file.
    const probe = audit(910, true);
    const act = probe.acts.find(a => a.act === 'repair-one' && a.pr === 201);
    if (act?.rc !== 0) return { ok: false, diff: `probe was not queued: ${JSON.stringify(act)}` };
    writeFileSync(join(root, 'land-graph/ledger.jsonl'), '');
    let calls = 0;
    const lane = await repairRun({
      stateRoot: root, now: new Date(T0 + 911 * MIN),
      prs: [{ number: 201, head: head(201), base: 'main', draft: false, state: 'OPEN', title: 'repair', author: 'writer', files: [], headRef: 'repair-201' }],
      policy: loadRepairPolicy()!, incident: null, behind: () => 0, post: () => {},
      repair: t => { calls++; return { pr: t.pr, head: t.head, result: 'up-to-date', why: 'branch already contains main' }; },
    });
    if (calls !== 1 || lane.outcomes[0]?.result !== 'up-to-date') return { ok: false, diff: `lane did not answer request: calls=${calls} outcomes=${JSON.stringify(lane.outcomes)}` };
    const again = await repairRun({
      stateRoot: root, now: new Date(T0 + 912 * MIN),
      prs: [{ number: 201, head: head(201), base: 'main', draft: false, state: 'OPEN', title: 'repair', author: 'writer', files: [], headRef: 'repair-201' }],
      policy: loadRepairPolicy()!, incident: null, behind: () => 0, post: () => {},
      repair: t => { calls++; return { pr: t.pr, head: t.head, result: 'up-to-date', why: 'branch already contains main' }; },
    });
    if (calls !== 1 || again.outcomes.length !== 0) return { ok: false, diff: 'answered request ran twice' };
    const verified = audit(912, true);
    if (!verified.results?.some(r => r.pr === 201 && r.result === 'up-to-date')) return { ok: false, diff: `audit did not verify answer: ${JSON.stringify(verified.results)}` };
    const after = readIncidents(incidents).find(i => i.key === 'landing-audit-door:repair-one:no-answer');
    if (after?.state !== 'resolved') return { ok: false, diff: `incident not resolved after answer: ${JSON.stringify(after?.state)}` };
    return { ok: true };
  },
}];
