import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit, type ActRunner } from '../../../kit/landing-audit/live.js';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000; const HOUR = 60 * MIN; const T0 = Date.parse('2026-12-09T00:30:00Z');
const head = (pr: number): string => pr.toString(16).padStart(40, '0');
const CONFLICT = ['merge-conflict', 'needs-merge'] as const, PREGATE_RED = ['pregate-red', 'red'] as const, TSC_PREFLIGHT = ['tsc-preflight', 'tsc'] as const;

/** One landing world: its refusals of the last hour, the doors' answers and its incidents. Real: the audit, its memory, the incident ledger. */
function world(root: string, answer: ActRunner) {
  const { policy } = loadIncidentPolicy(); const told: string[] = [];
  const incidents: IncidentIo = { stateRoot: root, policy: policy!, notify: n => { told.push(n.key); } };
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const audit = (now: number, refused: Record<number, readonly [string, string]>) => {
    for (const agent of ['run-doctor', 'gate-desk']) { const f = join(root, 'loop-agents', agent, 'last-tick.json'); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, '{}'); utimesSync(f, new Date(now), new Date(now)); }
    // three stale heads keep another class first, so the owner of the acts under test does not climb
    const rows = Object.entries({ 901: ['stale-head', 'stale'], 902: ['stale-head', 'stale'], 903: ['stale-head', 'stale'], ...refused } as Record<string, readonly [string, string]>);
    writeFileSync(join(root, 'land-graph/ledger.jsonl'), rows.flatMap(([pr, [cls, why]]) => ['refused', 'decision'].map(event =>
      JSON.stringify({ at: new Date(now - 5 * MIN).toISOString(), mode: 'live', event, action: 'refuse', cls, why, pr: Number(pr), head: head(Number(pr)) }))).join('\n') + '\n');
    runAudit({ stateRoot: root, nowMs: now, branchOf: () => 'OP/fix', incidents, run: answer });
    return readAudits(root).at(-1)!;
  };
  const said = (a: ReturnType<typeof audit>, act = 'repair-one') => a.acts.filter(x => x.act === act).map(x => `${x.pr} ${x.rc} ${(x.out ?? '').split(/[ :]/u)[0]}`).sort().join(', ');
  return { audit, said, latest: () => readAudits(root).at(-1)!, told, open: () => readIncidents(incidents).filter(i => i.state !== 'resolved').map(i => `${i.owner} ${i.key}`).join(', ') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ELAN-LANDING-AUDITOR-4',
  title: 'A door that fails two landing audits for one cause is stopped and told once, and only a real answer opens it again',
  async run(ctx) {
    const wrong = (what: string, seen: unknown) => ({ ok: false as const, diff: `${what}: ${JSON.stringify(seen)}` });
    const repairGoal = (argv: readonly string[]) => argv.slice(0, 3).join(' ') === 'autopilot goal repair';
    const expectedObserved = {
      COS: { state: 'not-landed', ledger: 'cos/intake.jsonl', ageMin: null, prescription: false },
      OP: { state: 'not-landed', ledger: 'elan/organs/op/ceo-ticks.jsonl', ageMin: null },
    };
    const observedFailure = (what: string, audit: { observed?: unknown }) =>
      JSON.stringify(audit.observed) === JSON.stringify(expectedObserved) ? null : wrong(`${what} expected ${JSON.stringify(expectedObserved)}`, audit.observed);

    // 1. Some repairs go through and one cause stays: only the PR that met it is held back, the others are still ordered.
    const mixed = world(join(ctx.universeRoot, 'mixed'), argv => (repairGoal(argv) ? (argv[3] === '204' ? { rc: 5, out: 'cell-waiting: nobody runs it' } : { rc: 0, out: 'first in the repair lane' }) : { rc: 0, out: 'posted' }));
    const seen: string[] = [];
    for (let h = 0; h < 3; h++) {
      const now = T0 + h * HOUR;
      seen.push(mixed.said(mixed.audit(now, { [211 + h]: PREGATE_RED, 204: TSC_PREFLIGHT }), 'repair-goal'));
      appendRepairRow(join(ctx.universeRoot, 'mixed'), { at: new Date(now + MIN).toISOString(), pr: 211 + h, head: head(211 + h), result: 'repaired', why: 'merged main' });
    }
    ctx.recorder.event('op.landing-door-mixed', { seen, open: mixed.open() });
    if (JSON.stringify(seen) !== JSON.stringify(['204 5 cell-waiting, 211 0 first', '204 5 cell-waiting, 212 0 first', '204 null door-stopped, 213 0 first'])) return wrong('mixed', seen);
    if (mixed.open() !== 'TC landing-audit-door:repair-goal:cell-waiting' || mixed.told.length !== 1) return wrong('mixed incident', { open: mixed.open(), told: mixed.told });
    const mixedObserved = observedFailure('mixed observed ledger receivers', mixed.latest()!);
    if (mixedObserved) return mixedObserved;

    // 2. Decision for RED-ON-MAIN-AFTER-53795: the scene is out of date, not the
    // product broken. PR 53795 deliberately changed the promise: doors.ts:openAsks
    // keeps a no-answer request open (doors.ts:44-48, openAsks), and live.ts:113-120
    // maps one later real lane row to every outstanding request for that head
    // (repairResults). The stopped-door probe's retries therefore produce three
    // repaired results, not the old one-result view.
    const silentRoot = join(ctx.universeRoot, 'silent');
    const silent = world(silentRoot, () => ({ rc: 0, out: 'posted' }));
    const at = (min: number) => { const a = silent.audit(T0 + min * MIN, { 201: CONFLICT }); return `${silent.said(a)} | ${(a.results ?? []).map(r => r.result).join()} | ${silent.open()}`; };
    const DOOR = 'TC landing-audit-door:repair-one:no-answer';
    const steps = [at(0), at(10), at(70), at(130), at(130 + 6 * 60)];
    if (JSON.stringify(steps) !== JSON.stringify(['201 0 repair-wake.json |  | ', ' |  | ', '201 0 repair-wake.json | no-answer | ', `201 null door-stopped | no-answer | ${DOOR}`, `201 0 repair-wake.json |  | ${DOOR}`])) return wrong('silent lane', steps);
    appendRepairRow(silentRoot, { at: new Date(T0 + 500 * MIN).toISOString(), pr: 201, head: head(201), result: 'repaired', why: 'merged main' });
    const back = at(130 + 7 * 60);
    ctx.recorder.event('op.landing-door-silent', { steps, back });
    if (back !== ' | repaired,repaired,repaired | ' || silent.told.length !== 1) return wrong('the answer', { back, told: silent.told });
    const silentObserved = observedFailure('silent observed ledger receivers', silent.latest()!);
    if (silentObserved) return silentObserved;

    // 3. A full inbox answers rc 0 and delivers nothing: told again the next hour, then stopped, and open again when it takes mail.
    let full = true;
    const inbox = world(join(ctx.universeRoot, 'full'), argv => ({ rc: 0, out: full && argv.includes('RUN-DOCTOR') ? 'receiver saturated · digest only' : 'posted' }));
    const notice = (h: number) => inbox.said(inbox.audit(T0 + h * HOUR, { 201: CONFLICT }), 'author-notice');
    const mails = [notice(0), notice(1), notice(2)];
    if (JSON.stringify(mails) !== JSON.stringify(['201 0 receiver', '201 0 receiver', '201 null door-stopped']) || !inbox.open().includes('author-notice:receiver-saturated-run-doctor')) return wrong('full inbox', { mails, open: inbox.open() });
    full = false;
    const taken = notice(8);
    const observed = observedFailure('full inbox observed ledger receivers', inbox.latest()!);
    if (observed) return observed;
    return taken === '201 0 posted' && !inbox.open().includes('author-notice') ? { ok: true } : wrong('inbox open again', { taken, open: inbox.open() });
  },
}];
