// TC-MAIL-493638: real landing audit, incident ladder and conductor repair door, with synthetic PR answers.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairAgainDoor } from '../../../kit/fleet-conductor/repair-again.js';
import { loadIncidentPolicy, readIncidents, tick, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493638',
  title: 'Landing repair timeout is held, escalated and resolved only after recovery',
  async run(ctx) {
    const root = ctx.universeRoot, initial = Date.parse('2026-12-23T12:24:00Z'), hour = 3_600_000;
    const prs = [49508, 51307], heads = ['21990978ccd4' + 'a'.repeat(28), '8f94f671a964' + 'b'.repeat(28)];
    const policy = loadIncidentPolicy().policy;
    if (!policy) return { ok: false, diff: 'incident policy unavailable' };
    const notices: IncidentNotice[] = [];
    const incidents: IncidentIo = { stateRoot: root, policy, notify: n => { notices.push(n); } };
    const deps = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
    const waits: (number | undefined)[] = [];
    let readable = false;
    const fake = { ...deps, ports: { ...deps.ports, prView: (pr: number, ms?: number) => {
      waits.push(ms); const i = prs.indexOf(pr); return readable && i >= 0 ? { state: 'OPEN', isDraft: false, head: heads[i]! } : null;
    } } };
    for (let i = 0; i < 2; i++) {
      const r = await repairAgainDoor(fake, { pr: prs[i]!, head: heads[i]!, by: 'COS', why: 'pregate RED' }, root, 45000);
      if (r.outcome !== 'refused') return { ok: false, diff: 'unknown PR was accepted' };
    }
    if (JSON.stringify(waits) !== '[45000,45000]') return { ok: false, diff: `read timeout: ${JSON.stringify(waits)}` };
    const key = 'landing-audit-door:repair-goal:timeout';
    const incident = () => readIncidents(incidents).find(i => i.key === key);
    const audit = (now: number, response: { rc: number | null; out: string }) => {
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(join(root, 'land-graph/ledger.jsonl'), prs.map((pr, i) => JSON.stringify({ at: new Date(now - 60_000).toISOString(), pr, head: heads[i], event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: focused=1' })).join('\n') + '\n');
      const called: number[] = [];
      const a = runAudit({ stateRoot: root, nowMs: now, incidents, branchOf: () => 'synthetic', run: argv => {
        if (argv[0] === 'autopilot' && argv[1] === 'goal' && argv[2] === 'repair') { called.push(Number(argv[3])); return response; }
        return { rc: 0, out: 'posted' };
      } });
      if ('reason' in a) throw new Error(a.reason);
      return called;
    };
    const timeout = { rc: null, out: 'timeout' };
    const calls = [audit(initial, timeout), audit(initial + hour, timeout)];
    const opened = incident();
    if (!opened || opened.owner !== 'TC' || opened.meta.severity !== 'P1' || opened.meta.deadlineAt !== '2026-12-23T14:24:00.000Z' || !opened.meta.detail.includes('49508@21990978ccd4') || !opened.meta.detail.includes('51307@8f94f671a964')) return { ok: false, diff: `incident: ${JSON.stringify(opened)}` };
    calls.push(audit(initial + 2 * hour - 1, timeout));
    tick(incidents, new Date(initial + 2 * hour - 1));
    if (incident()?.meta.holder !== 'TC') return { ok: false, diff: 'escalated before deadline' };
    tick(incidents, new Date(initial + 2 * hour));
    if (incident()?.meta.holder !== 'OP' || !notices.some(n => n.to === 'OP' && n.key === key)) return { ok: false, diff: `deadline: ${JSON.stringify(incident())}` };
    calls.push(audit(initial + 7 * hour, { rc: 2, out: 'refused' }));
    if (incident()?.state === 'resolved') return { ok: false, diff: 'different failure resolved timeout' };
    calls.push(audit(initial + 7 * hour + 1, timeout));
    calls.push(audit(initial + 13 * hour, timeout));
    if (incident()?.state === 'resolved') return { ok: false, diff: 'timeout resolved timeout' };
    readable = true;
    const r = await repairAgainDoor(fake, { pr: prs[0]!, head: heads[0]!, by: 'COS', why: 'pregate RED' }, root, 45000);
    if (r.outcome !== 'routed') return { ok: false, diff: `repair not routed: ${JSON.stringify(r)}` };
    calls.push(audit(initial + 19 * hour, { rc: r.outcome === 'routed' ? 0 : 2, out: r.why }));
    ctx.recorder.event('incident-recovery', { calls, notices, outcome: r.outcome, state: incident()?.state });
    if (JSON.stringify(calls.map(x => x.length)) !== '[2,2,0,1,0,1,1]') return { ok: false, diff: `probe cadence: ${JSON.stringify(calls)}` };
    if (incident()?.state !== 'resolved') return { ok: false, diff: `not resolved: ${JSON.stringify(incident())}` };
    return { ok: true };
  },
}];
