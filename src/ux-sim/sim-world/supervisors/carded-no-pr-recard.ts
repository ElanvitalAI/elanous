// SIM-WORLD supervisors · CARDED-NO-PR-RECARD (0.4.18 P0 · 12-17 09:4x).
// Done-when: a carded goal with no PR whose summary is one of the live machine-failure shapes no autopsy class named gets a class and
// the action the class declares — never a person's card by default:
//   relay-nothing-to-ship  main names the cell → the judge butler's path (that PR as the cell's evidence · goal ends · never done)
//                          · main does not name it → re-authored (retry · attempts bound it) · main unread → stays, read next tick
//   brain-auth-refused     retried off the host it failed on (avoid_host · no account named)
//   hq-identity-unknown    retried · past placement.retry_max it stays a card, named
// S: 12-17 09:2x — 92 yellow cells held by carded goals with no PR; 76 «unclassified/human» (all carded rows: nothing-to-ship 146 ·
//    401/451 103 · HQ identity unknown 11). Nobody takes those cards; the cells sat 18.5 h (p50) · 101 h (max).
// Drives the REAL route node (fleet-conductor nodeRoute → recardFixed ⊕ classifyEnvelope) on a temp ledger with the SHIPPED policy;
// RED = the same node with the policy minus the four new classes. Ports: main subjects ⊕ evidence add (recorded). No shadow mode.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-17T00:40:00.000Z');
const NEW = ['relay-nothing-to-ship', 'brain-auth-refused', 'hq-identity-unknown', 'brain-relay-saturated'];
// live summaries (fleet-conductor ledger 12-17 09:2x) as literals
const NOTHING = 'Error: HQ relay mission: nothing to ship';
const AUTH = 'ERROR: unexpected status 401 Unauthorized: Missing bearer or basic *** in header, url: https://api.openai.com/v1/responses';
const HQID = 'HQ identity unknown — refuse_local_on_hq requires a verified host';
const SUBJECTS = ['[OP] MAC-UPDATER-FEED-MANIFEST — 피드 매니페스트 (#47019)', '[OP] OTHER-CELL — x (#47001)'];

const row = (id: string, over: Record<string, unknown>) => ({
  id, version: '9.18.0', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'unclassified',
  status: 'carded', attempts: 0, at: '2026-12-16T05:00:00.000Z', triedHosts: [], cls: 'unclassified', goal: 'old text', host: 'hand-a', ...over,
});

export interface RecardResult {
  readonly red: Record<string, string>;
  readonly green: Record<string, string>;
  readonly evidence: string[];
  readonly authTried: string[];
  readonly unread: Record<string, string>;
}

function runOnce(root: string, name: string, policy: ReturnType<typeof loadFleetConductorPolicy>, subjects: readonly string[] | null) {
  const dir = join(root, name); mkdirSync(dir, { recursive: true });
  const goals = {
    'MAC-UPDATER-FEED-MANIFEST': row('MAC-UPDATER-FEED-MANIFEST', { summary: NOTHING, attempts: 1 }),
    'NTS-NOT-ON-MAIN': row('NTS-NOT-ON-MAIN', { summary: NOTHING }),
    'AUTH-401': row('AUTH-401', { summary: AUTH }),
    'HQID': row('HQID', { summary: HQID }),
    // placement.retry_max (3) spent: the same cause again stays a card, named
    'HQID-SPENT': row('HQID-SPENT', { summary: HQID, attempts: 3 }),
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const evidence: string[] = [];
  const ports = {
    mainSubjectsRead: () => subjects,
    mainSubjects: () => { throw new Error('the on_main read never fetches (RECARD-NAMED-RETRY-FIX)'); },
    evidenceAdd: (version: string, cell: string, line: string) => { evidence.push(`${version} ${cell} ${line}`); return true; },
  } as unknown as ConductorPorts;
  nodeRoute({ dir, now: NOW, runId: `sim-${name}`, policy, ports });
  const l = readLedger({ dir });
  const view = Object.fromEntries(Object.values(l.goals).map(g => [g.id, `${g.status} ${g.cls ?? '-'} a${g.attempts}${g.pr ? ` #${g.pr}` : ''}${g.goal === undefined ? ' reauthor' : ''}`]));
  return { view, evidence, l };
}

export function runRecardScene(root: string): RecardResult {
  const shipped = loadFleetConductorPolicy();
  const before = { ...shipped, autopsy: { ...shipped.autopsy, classes: shipped.autopsy.classes.filter(c => !NEW.includes(c.cls)) } };
  const red = runOnce(root, 'red', before, SUBJECTS).view;
  const g = runOnce(root, 'green', shipped, SUBJECTS);
  const unread = runOnce(root, 'unread', shipped, null).view;
  return { red, green: g.view, evidence: g.evidence, authTried: g.l.goals['AUTH-401']?.triedHosts ?? [], unread };
}

export const EXPECTED: RecardResult = {
  red: {
    'MAC-UPDATER-FEED-MANIFEST': 'carded unclassified a1',
    'NTS-NOT-ON-MAIN': 'carded unclassified a0',
    'AUTH-401': 'carded unclassified a0',
    'HQID': 'carded unclassified a0',
    'HQID-SPENT': 'carded unclassified a3',
  },
  green: {
    'MAC-UPDATER-FEED-MANIFEST': 'failed relay-nothing-to-ship:on-main a1 #47019',
    'NTS-NOT-ON-MAIN': 'routed relay-nothing-to-ship a1 reauthor',
    'AUTH-401': 'routed brain-auth-refused a1 reauthor',
    'HQID': 'routed hq-identity-unknown a1 reauthor',
    'HQID-SPENT': 'carded hq-identity-unknown a3',
  },
  evidence: ['9.18.0 MAC-UPDATER-FEED-MANIFEST [on-main → judge] relay-nothing-to-ship: main 이 이 칸을 이름한 #47019(후보 근거 · 미검증 — 이 goal 의 일인지 모름) — 판정 집사가 계약대로 서명 또는 거절 (지휘자 goal 종료 · done 아님)'],
  authTried: ['hand-a'],
  unread: {
    'MAC-UPDATER-FEED-MANIFEST': 'carded unclassified a1',
    'NTS-NOT-ON-MAIN': 'carded unclassified a0',
    'AUTH-401': 'routed brain-auth-refused a1 reauthor',
    'HQID': 'routed hq-identity-unknown a1 reauthor',
    'HQID-SPENT': 'carded hq-identity-unknown a3',
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CARDED-NO-PR-RECARD',
  title: 'Carded no-PR goals of the live machine-failure shapes get a class — nothing-to-ship on main goes to the judge path (never done), else re-authored · auth retried off its host · HQ identity retried, spent stays a named card',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runRecardScene(ctx.universeRoot);
    ctx.recorder.event('carded-no-pr-recard', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'carded no-pr recard', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
