// SIM-WORLD supervisors · ADMIN-STEWARD-LOOP — the loop agent admin (an agent.yaml instance of the shared kind
// obligation-ledger.observe) on the REAL path: supervisorTick over graphs/loop-agents/admin/agent.yaml (policies · KPIs · rights)
// ⊕ the REAL pack graphs/policies/admin-obligations.yaml ⊕ the real live doors for the instance setting, the ledger read and the
// ledger link inside this universe. Only the mail door is a fake — and every card it receives is routed through the REAL arrival
// router (src/kit/mail-route/steward-mail.yaml) and the REAL COS door table (graphs/policies/cos-door.yaml) to show its lane.
// Synthetic ledger only (ids SIM-* · paths /sim/*) — no real filing number, name or document path. Literal expectations
// (OPS-RULES 11) · LLM 0 · no network.
//   SUP-ADMIN-LEDGER:    ledger of 3 (one due in 7 days · two unknown) → ONE D-7 preparation card (evidence paths ⊕ human steps in
//                        order) ⊕ ONE question batch (both unknown items) → both to OP as `consult` → COS door ② important · mirror
//                        none · outside sends 0 · the ledger bytes unchanged · a second tick the same day and the next day add nothing
//   SUP-ADMIN-CALENDAR:  one item due D+31 ⊕ one unknown, ticked daily → D-30 · D-7 · D-1 cards on the right days · questions every
//                        7 days · past due unfinished → one overdue card ⊕ KPI deadline_missed 1 · ledger marks it done → KPI 0
//   SUP-ADMIN-NO-LEDGER: no instance setting → KPI unknown · no card · one reattach proposal to the loop-read-failure owner (GUARDIAN · liaison-map) after subject_lost_ticks · the
//                        setting written → the next tick reads the ledger and cards it
import { mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createObligationBody, liveObligationDeps } from '../../../loop-agent/v3/obligation-kind.js';
import { readObligationState } from '../../../kit/obligation-ledger/index.js';
import { classifyStewardMail, readStewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { cosDoorVerdict, readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { isMirrorEvent } from '../../../msg/msg-mirror-policy.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'admin';
const T0 = Date.parse('2027-01-01T01:00:00Z'); // 10:00 KST · «today» = 2027-01-01
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const DAY = 1440 * MIN; // 출처: one day in ms (scenario clock unit)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

interface SimItem { id: string; due: string; status: string; docs: string[]; steps: string[] }
const ledgerYaml = (items: readonly SimItem[]): string => [
  '# synthetic obligations ledger (sim)', 'version: 0', 'items:',
  ...items.flatMap(it => [
    `  - id: ${it.id}`, `    title: ${it.id} 합성 의무`, '    basis: sim', `    due: ${it.due}`, '    cycle: once', '    owner: ADMIN',
    `    docs: [${it.docs.map(d => JSON.stringify(d)).join(', ')}]`, `    human_steps: [${it.steps.map(s => JSON.stringify(s)).join(', ')}]`,
    `    status: ${it.status}`, '    receipt: unknown',
  ]),
].join('\n') + '\n';

interface Mail { key: string; to: string; body: string; kind: string; lane: string; mirrored: boolean }

function world(ctx: SimWorldScenarioContext, items: SimItem[], o: { instance: boolean }) {
  const stateRoot = join(ctx.universeRoot, 'state'); mkdirSync(stateRoot, { recursive: true });
  const home = agentHome(stateRoot, ID); mkdirSync(home, { recursive: true });
  const ledger = join(ctx.universeRoot, 'private', 'obligations.yaml'); mkdirSync(join(ctx.universeRoot, 'private'), { recursive: true });
  const writeLedger = (xs: readonly SimItem[]) => writeFileSync(ledger, ledgerYaml(xs));
  writeLedger(items);
  const setInstance = () => writeFileSync(join(home, 'instance.yaml'), `obligations_ledger: ${ledger}\n`);
  if (o.instance) setInstance();
  let clock = T0;
  const router = readStewardMailPolicy(); const door = readCosDoorPolicy()!;
  const mails: Mail[] = []; const keys = new Set<string>();
  const post = (key: string, to: string, body: string, kind = 'info'): number | null => {
    if (keys.has(key)) return null;
    keys.add(key);
    const r = classifyStewardMail({ id: mails.length + 1, from: 'ADMIN', to, createdAt: new Date(clock).toISOString(), kind, intent: 'info', refs: [key], body }, {}, router);
    const v = cosDoorVerdict(door, { from: 'ADMIN', to, refs: [key] }, r, 0);
    mails.push({ key, to, body, kind, lane: v.action === 'steward' ? `${v.to}:${v.tier}` : v.action, mirrored: isMirrorEvent({ kind }) });
    return mails.length;
  };
  const card = loadCard(ID);
  const body = createObligationBody({ stateRoot, card }, { ...liveObligationDeps({ stateRoot, card }), post: (k, to, b, kind) => post(k, to, b, kind) });
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, ID, card.supervisor), post: (k, to, b, kind) => post(k, to, b, kind), beat: () => {} };
  const tick = async (min: number): Promise<TickReport> => { clock = T0 + min * MIN; return (await supervisorTick(card, body, ports, new Date(clock))).report; };
  return { stateRoot, home, ledger, mails, tick, writeLedger, setInstance, state: () => readObligationState(home) };
}

/** Internal seats a supervisor may address: OP, and GUARDIAN as the liaison-map owner of `subject-lost:` (event loop-read-failure · #41022). */
const INSIDE = new Set(['OP', 'GUARDIAN']);
/** Private ledger content of these scenes: a synthetic obligation id or one of its document paths. */
const PRIVATE_CONTENT = /SIM-[A-Z]+-\d{2}|\/sim\/docs\//u;
/** «비공개 데이터 외부 전송 0»: private ledger content that leaves the inside seats or rides a mirrored (bus) mail. A mirrored
 *  incident that only says «ledger location not set» carries no private content and is not counted. */
const outside = (mails: readonly Mail[]) => mails.filter(m => (!INSIDE.has(m.to) || m.mirrored) && PRIVATE_CONTENT.test(m.body)).length;

async function ledgerScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const items: SimItem[] = [
    { id: 'SIM-FILING-01', due: '2027-01-08', status: 'todo', docs: ['/sim/docs/filing-a.pdf', '/sim/docs/receipt-a.pdf'], steps: ['접수 확인서 대조', '전자 서명', '제출'] },
    { id: 'SIM-CHECK-02', due: 'unknown', status: 'todo', docs: ['/sim/docs/register.md'], steps: ['담당자에게 기한 확인'] },
    { id: 'SIM-CHECK-03', due: 'unknown', status: 'prep', docs: [], steps: ['갱신일 확인'] },
  ];
  const w = world(ctx, items, { instance: true });
  const before = readFileSync(w.ledger, 'utf8');
  const r1 = await w.tick(0);
  const r2 = await w.tick(120);          // a ledger touch the same day → nothing new
  const r3 = await w.tick(1440);         // next day (D-6) → D-7 already carded
  const prep = w.mails.find(m => m.key.startsWith('admin:prep:'));
  const q = w.mails.find(m => m.key.startsWith('admin:questions:'));
  const s = w.state();
  const obs = {
    acted: [r1.acted, r2.acted, r3.acted], kpi: [r1.kpi, r2.kpi, r3.kpi], d7: s.kpi?.d7_ready_pct ?? null,
    mails: w.mails.map(m => `${m.key}>${m.to}:${m.kind}:${m.lane}`), outside: outside(w.mails),
    prep: prep ? ['SIM-FILING-01', 'D-7', '/sim/docs/filing-a.pdf', '/sim/docs/receipt-a.pdf', '1. 접수 확인서 대조', '2. 전자 서명', '3. 제출', '사람만'].map(x => prep.body.includes(x)) : null,
    questions: q ? ['미확정 2건', 'SIM-CHECK-02', 'SIM-CHECK-03', '담당자에게 기한 확인', '추측 금지'].map(x => q.body.includes(x)) : null,
    ledgerUnchanged: readFileSync(w.ledger, 'utf8') === before, link: readlinkSync(join(w.home, 'ledger.link')) === w.ledger,
  };
  ctx.recorder.event('sup:admin-ledger', obs);
  const want = {
    acted: [['prep-card:prep:SIM-FILING-01:2027-01-08:D-7', 'questions:questions:2027-01-01'], [], []], kpi: [0, 0, 0], d7: 100,
    mails: ['admin:prep:SIM-FILING-01:2027-01-08:D-7>OP:consult:COS:important', 'admin:questions:2027-01-01>OP:consult:COS:important'], outside: 0,
    prep: [true, true, true, true, true, true, true, true], questions: [true, true, true, true, true], ledgerUnchanged: true, link: true,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('ledger-cards', obs);
  return { ok: true };
}

async function calendarScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dated: SimItem = { id: 'SIM-RENEW-01', due: '2027-02-01', status: 'todo', docs: ['/sim/docs/renew.md'], steps: ['갱신 결제'] };
  const unknown: SimItem = { id: 'SIM-CHECK-09', due: 'unknown', status: 'todo', docs: [], steps: ['기한 확인'] };
  const w = world(ctx, [dated, unknown], { instance: true });
  const byDay: string[] = []; const kpis: Array<number | null> = [];
  for (let d = 0; d <= 32; d++) {
    const r = await w.tick(d * 1440);
    kpis.push(r.kpi);
    if (r.acted.length) byDay.push(`${d}:${r.acted.map(a => a.split(':').slice(0, 2).concat(a.split(':').slice(-1)).join(':')).join(',')}`);
  }
  // the person finished it and recorded it in the ledger → the next tick reads done
  w.writeLedger([{ ...dated, status: 'done' }, unknown]);
  const after = await w.tick(32 * 1440 + 60);
  const obs = { byDay, missedAt: kpis.map((k, d) => (k ? d : -1)).filter(d => d >= 0), after: [after.acted, after.kpi], outside: outside(w.mails), mails: w.mails.length };
  ctx.recorder.event('sup:admin-calendar', obs);
  const want = {
    byDay: ['0:questions:questions:2027-01-01', '1:prep-card:prep:D-30', '7:questions:questions:2027-01-08', '14:questions:questions:2027-01-15', '21:questions:questions:2027-01-22',
      '24:prep-card:prep:D-7', '28:questions:questions:2027-01-29', '30:prep-card:prep:D-1', '32:overdue-card:overdue:2027-02-01'],
    missedAt: [32], after: [[], 0], outside: 0, mails: 9,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('calendar-rungs', obs);
  return { ok: true };
}

async function noLedgerScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, [{ id: 'SIM-FILING-05', due: '2027-01-02', status: 'todo', docs: ['/sim/docs/e.pdf'], steps: ['제출'] }], { instance: false });
  const r1 = await w.tick(0); const r2 = await w.tick(1440);
  const lost = w.mails.filter(m => m.key.startsWith('subject-lost:admin:')).map(m => `${m.to}:${m.body.includes('대상 잃음')}`);
  w.setInstance();
  const r3 = await w.tick(1500);
  const obs = { kpi: [r1.kpi, r2.kpi, r3.kpi], lost: [r1.subjectLost ?? false, r2.subjectLost ?? false], lostMail: lost, acted: [r1.acted, r2.acted, r3.acted], outside: outside(w.mails) };
  ctx.recorder.event('sup:admin-no-ledger', obs);
  const want = { kpi: [null, null, 0], lost: [false, true], lostMail: ['GUARDIAN:true'], acted: [[], [], ['prep-card:prep:SIM-FILING-05:2027-01-02:D-1']], outside: 0 };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('no-ledger-reattach', obs);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUP-ADMIN-LEDGER', title: 'admin (obligation-ledger.observe): ledger 3 (D-7 1 · unknown 2) → one D-7 preparation card ⊕ one question batch → OP as consult (COS ② important) · mirror none · outside 0 · ledger unchanged', run: ledgerScene },
  { id: 'SUP-ADMIN-CALENDAR', title: 'admin: one item due D+31 ⊕ one unknown, ticked daily → D-30 · D-7 · D-1 on their days · questions every 7 days · past due → one overdue card ⊕ KPI 1 · marked done → KPI 0', run: calendarScene },
  { id: 'SUP-ADMIN-NO-LEDGER', title: 'admin: no instance setting → KPI unknown · no card · one reattach proposal to GUARDIAN after subject_lost_ticks · setting written → cards', run: noLedgerScene },
];
