import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, tick, type IncidentNotice } from '../../../kit/incident/index.js';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const START = Date.parse('2026-12-23T10:27:00Z');
const KEY = 'landing-audit-door:wait-notice:receiver-saturated-gate-desk';
const prs = [[49512, '7457f67d8a51'], [51113, '7e439ed9e329']] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-492701',
  title: 'Saturated landing audit wait notices recover only on confirmed delivery',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadIncidentPolicy().policy;
    if (!policy) return { ok: false, diff: 'incident policy unreadable' };
    const notices: IncidentNotice[] = [];
    const io = { stateRoot: root, policy, notify: (n: IncidentNotice) => { notices.push(n); } };
    let full = true;
    let calls = 0;
    const audit = (now: number, pr: number | null) => {
      const dir = join(root, 'land-graph'); mkdirSync(dir, { recursive: true });
      const row = prs.find(x => x[0] === pr);
      const rows = row ? [40, 1].map(min => JSON.stringify({ at: new Date(now - min * MIN).toISOString(), event: 'decision', mode: 'live', action: 'refuse', cls: 'other', why: 'hold: cheap-check-abc queued', pr: row[0], head: row[1] })) : [];
      writeFileSync(join(dir, 'ledger.jsonl'), rows.join('\n') + '\n');
      runAudit({ stateRoot: root, nowMs: now, incidents: io, branchOf: () => 'test', run: argv => {
        if (argv.includes('GATE-DESK')) { calls++; return { rc: 0, out: full ? 'receiver saturated · digest only' : 'posted' }; }
        return { rc: 0, out: 'posted' };
      } });
      return readAudits(root).at(-1)!;
    };
    const fail = (label: string, value: unknown) => ({ ok: false as const, diff: `${label}: ${JSON.stringify(value)}` });
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!tc) return fail('TC organ unavailable', null);
    const body = '[사건 landing-audit-door:wait-notice:receiver-saturated-gate-desk · P1] the landing audit’s «wait-notice» failed 2 audits in a row for one cause: receiver-saturated GATE-DESK. It is stopped for these PRs but for one try per 6 h. Waiting: 49512@7457f67d8a51 51113@7e439ed9e329 — 책임자 TC · 감지 LANDING-AUDIT · 시계 60분(12:27Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';
    let unread = true; let replies = 0;
    const filed: unknown[][] = [];
    const port = {
      unread: () => unread ? [{ id: 492701, from: 'LANDING-AUDIT', kind: 'request', body }] : [],
      reply: () => { replies++; }, ack: () => { unread = false; },
      fileGoal: (...args: [string, string, string, number | string, string, string]) => { filed.push(args); return args[0]; },
    };
    const intake = intakeOrganMail(tc, 'tc-super-agent', root, new Date(START), port);
    intakeOrganMail(tc, 'tc-super-agent', root, new Date(START), port);
    const mailRows = readRx(prescriptionsPath(root, tc.id)).filter(r => r.id === 'tc:mail#492701');
    if (!unread || replies || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known') || intake.routed?.['fleet-goal'] !== 1) return fail('synthetic mail intake', { intake, filed, unread, replies, mailRows });
    const first = audit(START, 49512);
    const second = audit(START + HOUR, 51113);
    const attempted = [first, second].map(a => a.acts.filter(x => x.act === 'wait-notice').map(x => [x.pr, x.owner, x.out]));
    if (JSON.stringify(attempted) !== JSON.stringify([[[49512, 'GATE-DESK', 'receiver saturated · digest only']], [[51113, 'GATE-DESK', 'receiver saturated · digest only']]])) return fail('two undelivered wait notices', attempted);
    const opened = readIncidents(io).find(i => i.key === KEY);
    if (!opened || opened.owner !== 'TC' || opened.meta.severity !== 'P1' || opened.meta.deadlineAt !== '2026-12-23T12:27:00.000Z' || opened.meta.detectors.join() !== 'LANDING-AUDIT' || !opened.meta.detail.includes('49512@7457f67d8a51') || !opened.meta.detail.includes('51113@7e439ed9e329')) return fail('incident opened', opened);
    const held = audit(START + HOUR + 59 * MIN, 49512).acts.filter(a => a.act === 'wait-notice').map(a => a.out);
    if (calls !== 2 || !held[0]?.startsWith('door-stopped')) return fail('six hour hold', { calls, held });
    tick(io, new Date(START + 2 * HOUR - 1));
    if (notices.some(n => n.key === KEY && n.to === 'OP')) return fail('early escalation', notices);
    tick(io, new Date(START + 2 * HOUR));
    if (!notices.some(n => n.key === KEY && n.to === 'OP')) return fail('deadline escalation', notices);
    audit(START + 14 * HOUR, null);
    const stillOpen = readIncidents(io).find(i => i.key === KEY);
    if (!stillOpen || stillOpen.state === 'resolved') return fail('no attempt cannot resolve', stillOpen);
    full = false;
    const recovered = audit(START + 15 * HOUR, 49512).acts.filter(a => a.act === 'wait-notice').map(a => [a.pr, a.out]);
    if (JSON.stringify(recovered) !== JSON.stringify([[49512, 'posted']])) return fail('recovery delivery', recovered);
    const secondRecovered = audit(START + 15 * HOUR + MIN, 51113).acts.filter(a => a.act === 'wait-notice').map(a => [a.pr, a.out]);
    if (JSON.stringify(secondRecovered) !== JSON.stringify([[51113, 'posted']])) return fail('second recovery delivery', secondRecovered);
    const resolved = readIncidents(io).find(i => i.key === KEY);
    if (resolved?.state !== 'resolved') return fail('resolution', resolved);
    ctx.recorder.event('landing.wait-recovery', { attempted, held, recovered, state: resolved.state });
    return { ok: true };
  },
}];
