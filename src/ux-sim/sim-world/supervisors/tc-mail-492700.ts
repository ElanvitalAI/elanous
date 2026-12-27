import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000, T0 = Date.parse('2026-12-23T11:27:00Z');
const prs: Record<number, string> = { 50854: '19e1b9a97600', 49187: 'de2f36368ddc', 49996: '899e2425ed76', 50278: '7fce8b0c9dd6' };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-492700', title: 'A silent stopped door is not mistaken for recovery',
  async run(ctx) {
    const root = ctx.universeRoot, { policy } = loadIncidentPolicy();
    const incidents: IncidentIo = { stateRoot: root, policy: policy!, notify: () => {} };
    let full = true;
    const audit = (hours: number, waiting: boolean) => {
      const now = T0 + hours * HOUR;
      for (const agent of ['run-doctor', 'gate-desk']) { const f = join(root, 'loop-agents', agent, 'last-tick.json'); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, '{}'); utimesSync(f, new Date(now), new Date(now)); }
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      const rows = waiting ? Object.entries(prs).flatMap(([pr, head]) => ['refused', 'decision'].map(event => JSON.stringify({ at: new Date(now - 300_000).toISOString(), mode: 'live', event, action: 'refuse', cls: 'merge-conflict', why: 'needs-merge', pr: Number(pr), head: head.padEnd(40, '0') }))) : [];
      writeFileSync(join(root, 'land-graph/ledger.jsonl'), [...([901, 902, 903, 904, 905].map(pr => JSON.stringify({ at: new Date(now - 300_000).toISOString(), mode: 'live', event: 'decision', action: 'refuse', cls: 'stale-head', why: 'stale', pr, head: String(pr).padStart(40, '0') }))), ...rows].join('\n') + '\n');
      runAudit({ stateRoot: root, nowMs: now, branchOf: () => 'OP/fix', incidents, run: argv => ({ rc: 0, out: full && argv.includes('RUN-DOCTOR') ? 'receiver saturated · digest only' : 'posted' }) });
      return readAudits(root).at(-1)!;
    };
    audit(0, true); audit(1, true);
    const stopped = audit(2, true).acts.filter(a => a.act === 'author-notice');
    const open = () => readIncidents(incidents).filter(i => i.key === 'landing-audit-door:author-notice:receiver-saturated-run-doctor' && i.state !== 'resolved');
    if (!stopped.length || stopped.some(a => a.out?.startsWith('door-stopped') !== true) || open().length !== 1) return { ok: false, diff: `saturated door did not stop and raise: ${JSON.stringify({ stopped, incidents: readIncidents(incidents), acts: readAudits(root).at(-1)?.acts })}` };
    audit(14, false);
    if (open().length !== 1) return { ok: false, diff: 'silence incorrectly resolved the saturated door' };
    full = false; audit(15, true);
    ctx.recorder.event('author-notice.recovery', { open: open().length });
    if (open().length !== 0) return { ok: false, diff: 'successful probe did not resolve incident' };
    return { ok: true };
  },
}];
