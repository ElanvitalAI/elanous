// UX/MK/TC-SUPER-ELAN-LIVE sims (CEO 12-09 16:5x «손탭 다 은퇴 · 셋 다 바로 실전» · No shadow mode) — the shipped coordinator organs
// read their own seat-cells:<SEAT> source from a temp release ledger, tick live, name the front red and write one prescription
// (owner · door · due · verify) for the supply member. Every expectation is a literal.
//   WINDOW        only the current and next board count (board_window 2) · front red = board → P0 first → wait, not the oldest far-future cell
//   SHIPPED       tc · ux · mk load live with no errors · each convener is its super agent · supply = dsp
//   FORM          UX yellow cells on uncut boards (owner override included) · cut board · green · other seat excluded
//   BREACH        MK 11 waiting > 10 → breach · front red = the oldest · prescription to DSP through `eln work next --seat MK`
//   OK            under every target → ok · no prescription row
//   DEDUPE        the same front red on the same since is prescribed once
//   SYNTH-EVENT   a synthetic event turns the front red green → the next tick prescribes the next oldest
//   SWEEP         the row is one ELAN-V2 Rx: target holds → verified · due passes unmet → the organ's address (succession)
//   EDGES         no ledger = quiet ok · corrupt ledger = unknown with the reason · an agent no organ convenes = unknown
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { intakeOrganMail, liveOrganMail, machineSenderOf, mailPolicy, observationPath, observeCoordinatorOrgan, prescriptionsPath } from './coordinator-observe.js';
import * as coordinatorMail from './coordinator-mail.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { loadOrgans, type OrganSpec } from './spec.js';
import { lintAgentDir, supervisorSeat } from '../../loop-agent/v3/agent-yaml.js';
import { readRx } from '../elan-ledger/index.js';

const NOW = new Date('2026-12-09T08:00:00.000Z');
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const shipped = (): OrganSpec[] => loadOrgans().flatMap(o => (o.spec ? [o.spec] : []));
const withLevel = (organs: OrganSpec[], id: string, patch: Partial<OrganSpec>): OrganSpec[] => organs.map(o => (o.id === id ? { ...o, ...patch } : o));

interface Cell { id: string; version: string; status: string; owner?: string | null; featureOwner: string; updated: string; priority?: string }
function ledger(cells: readonly Cell[]): string {
  const root = mkdtempSync(join(tmpdir(), 'coord-organ-')); roots.push(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.9', '${ago(600)}', '${ago(900)}', 'sim'), ('0.4.10', '2026-12-10T19:00:00.000Z', '${ago(900)}', 'sim'), ('0.4.11', '2026-12-11T19:00:00.000Z', '${ago(900)}', 'sim'), ('0.4.16', '2026-12-16T19:00:00.000Z', '${ago(900)}', 'sim')`);
  for (const c of cells) {
    db.run('INSERT OR IGNORE INTO features VALUES (?, ?, ?, NULL, ?)', [c.id, c.id, c.featureOwner, c.updated]);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, ?, ?, ?, ?)', [c.id, c.version, c.status, c.owner ?? null, c.updated, 'sim', c.priority ?? null]);
  }
  db.close();
  return root;
}
const rx = (root: string, organ: string): Array<Record<string, string> & { kpi: string }> => (existsSync(prescriptionsPath(root, organ))
  ? readFileSync(prescriptionsPath(root, organ), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, string> & { kpi: string }) : []);

// Backlog admission now exposes slot-unbound diagnostics for old cells too.
// These assertions concern front-red prescriptions; UNBOUND below tests that other family.
const frontRows = <T extends { kpi: string }>(rows: T[]): T[] => rows.filter(r => ['seat_cells_waiting', 'oldest_cell_wait_min'].includes(r.kpi));

test('SHIPPED: tc · ux · mk organs load live, each convened by its super agent, supply = dsp', () => {
  const organs = loadOrgans().filter(o => ['tc', 'ux', 'mk'].includes(o.name));
  expect(organs.map(o => [o.name, o.spec?.level, o.errors.length, o.spec?.form.source]).sort()).toEqual([
    ['mk', 'live', 0, 'seat-cells:MK'], ['tc', 'live', 0, 'seat-cells:TC'], ['ux', 'live', 0, 'seat-cells:UX']]);
  for (const o of organs) {
    expect(o.spec!.members.find(m => m.role === 'convener')?.agent).toBe(`${o.name}-super-agent`);
    expect(o.spec!.members.find(m => m.role === 'supply')?.agent).toBe('dsp');
    expect(o.spec!.dissolve.whenAllDone).toBe(false);
  }
});

test('FORM: only yellow UX cells on uncut boards (assignment owner wins) form the UX organ', async () => {
  const root = ledger([
    { id: 'UX-A', version: '0.4.10', status: 'yellow', featureOwner: 'UX', updated: ago(300) },
    { id: 'UX-B', version: '0.4.11', status: 'yellow', featureOwner: 'UX', updated: ago(30) },
    { id: 'MOVED', version: '0.4.10', status: 'yellow', owner: 'UX', featureOwner: 'MK', updated: ago(60) },
    { id: 'UX-CUT', version: '0.4.9', status: 'yellow', featureOwner: 'UX', updated: ago(2000) },
    { id: 'UX-GREEN', version: '0.4.10', status: 'green', featureOwner: 'UX', updated: ago(5) },
    { id: 'TC-X', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(5000) },
  ]);
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'ux-super-agent', now: NOW, organs: shipped() });
  expect([o.organ, o.seat, o.outcome, o.kpi.seatCellsWaiting, o.kpi.oldestCellWaitMin, o.captain]).toEqual(['ux', 'UX', 'ok', 3, 300, 'convener']);
  expect(o.prescription).toBeNull();
  expect(JSON.parse(readFileSync(observationPath(root, 'ux-super-agent'), 'utf8')).kpi).toEqual({ seatCellsWaiting: 3, oldestCellWaitMin: 300, breaches: 0 });
});

const mkCells = (n: number): Cell[] => Array.from({ length: n }, (_, i) => ({ id: `MK-${i + 1}`, version: '0.4.10', status: 'yellow', featureOwner: 'MK', updated: ago(100 + i * 10) }));

test('BREACH → front red ⊕ one prescription · DEDUPE on the next tick', async () => {
  const root = ledger(mkCells(11));
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  expect(o.outcome).toBe('breach');
  expect(o.breaches).toEqual(['seat_cells_waiting 11 > 10']);
  expect(o.frontRed).toEqual({ unit: 'MK-11@0.4.10', since: ago(200), waitMin: 200 });
  expect(o.prescription).toEqual({ kind: 'rx', id: `mk:MK-11@0.4.10@${ago(200)}`, elan: 'MK', kpi: 'seat_cells_waiting', at: NOW.toISOString(), organ: 'mk', unit: 'MK-11@0.4.10', since: ago(200),
    owner: 'DSP', actor: 'DSP', door: 'eln work next --seat MK', due: '2026-12-10T08:00:00.000Z', verify: 'seat_cells_waiting <= 10',
    symptom: 'cell MK-11 on board 0.4.10 waits 200 min (front red) — leaves yellow or is claimed by a hand before due',
    succession: ['MK', 'OP'], step: 0, status: 'open' });   // TC-ELAN-ACTS-ON-MAIL: an organ row ends at OP (DIRECTOR reads no organ ledger)
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 5 * 60_000), organs: shipped() });
  expect(frontRows(rx(root, 'mk')).map(r => r.unit)).toEqual(['MK-11@0.4.10']);
});

test('OK: under every target → ok, no prescription row', async () => {
  const root = ledger(mkCells(10));
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  expect([o.outcome, o.kpi.seatCellsWaiting, o.prescription]).toEqual(['ok', 10, null]);
  expect(frontRows(rx(root, 'mk'))).toEqual([]);
});

test('SYNTH-EVENT: the front red turns green → the next tick prescribes the next oldest', async () => {
  const root = ledger(mkCells(12));
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.run("UPDATE assignments SET status = 'green', updated_at = ? WHERE feature_id = 'MK-12'", [NOW.toISOString()]);
  db.close();
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped() });
  expect([o.outcome, o.kpi.seatCellsWaiting]).toEqual(['breach', 11]);
  // TC-STALE-PRESCRIPTION-CLOSE: the green front red's row closes «done» on the same tick (one closing line), then the next red
  expect(frontRows(rx(root, 'mk')).map(r => [r.unit, r.status])).toEqual([['MK-12@0.4.10', 'open'], ['MK-12@0.4.10', 'done'], ['MK-11@0.4.10', 'open']]);
});

test('SWEEP (kit/elan-ledger): target holds again → the row is verified · due passes unmet → the organ\'s own address takes it', async () => {
  const root = ledger(mkCells(11));
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.run("UPDATE assignments SET status = 'green', updated_at = ? WHERE feature_id = 'MK-11'", [NOW.toISOString()]);
  db.close();
  const ok = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped() });
  expect([ok.outcome, ok.prescription]).toEqual(['ok', null]);
  expect(frontRows(readRx(prescriptionsPath(root, 'mk'))).map(r => [r.id, r.status])).toEqual([[`mk:MK-11@0.4.10@${ago(200)}`, 'verified']]);

  const late = ledger(mkCells(11));
  await observeCoordinatorOrgan({ stateRoot: late, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  await observeCoordinatorOrgan({ stateRoot: late, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 25 * 3_600_000), organs: shipped() });
  expect(frontRows(readRx(prescriptionsPath(late, 'mk'))).map(r => [r.status, r.actor, r.step])).toEqual([['handoff', 'MK', 1]]);
  expect(frontRows(rx(late, 'mk')).map(r => r.unit)).toEqual(['MK-11@0.4.10', 'MK-11@0.4.10']);   // the step line keeps the organ's unit (once-per-head reader)
});

test('TC: the oldest-wait target breaches on a day-old cell and the prescription names TC\'s door', async () => {
  const root = ledger([{ id: 'TC-OLD', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(1500) }, { id: 'TC-NEW', version: '0.4.11', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped() });
  expect([o.outcome, o.breaches, o.prescription?.unit, o.prescription?.door]).toEqual(['breach', ['oldest_cell_wait_min 1500 > 1440'], 'TC-OLD@0.4.10', 'eln work next --seat TC']);
});

test('EDGES: no ledger = quiet ok · corrupt ledger = unknown with its reason · no organ = unknown · organ off = off', async () => {
  const quiet = mkdtempSync(join(tmpdir(), 'coord-organ-')); roots.push(quiet);
  const q = await observeCoordinatorOrgan({ stateRoot: quiet, agentId: 'ux-super-agent', now: NOW, organs: shipped() });
  expect([q.outcome, q.kpi.seatCellsWaiting]).toEqual(['ok', 0]);

  const bad = mkdtempSync(join(tmpdir(), 'coord-organ-')); roots.push(bad);
  mkdirSync(join(bad, 'release'), { recursive: true }); writeFileSync(join(bad, 'release', 'features.sqlite'), 'not a database');
  const b = await observeCoordinatorOrgan({ stateRoot: bad, agentId: 'ux-super-agent', now: NOW, organs: shipped() });
  expect(b.outcome).toBe('unknown');
  expect(b.why.startsWith('source seat-cells:UX unreadable: seat-cells:UX: ')).toBe(true);
  expect(b.prescription).toBeNull();

  const none = await observeCoordinatorOrgan({ stateRoot: quiet, agentId: 'brd', now: NOW, organs: shipped() });
  expect([none.outcome, none.organ]).toEqual(['unknown', null]);

  const off = await observeCoordinatorOrgan({ stateRoot: ledger(mkCells(20)), agentId: 'mk-super-agent', now: NOW, organs: withLevel(shipped(), 'mk', { level: 'off' }) });
  expect([off.outcome, off.prescription]).toEqual(['off', null]);
});

test('WINDOW: a far-future board does not count · the front red is the current board\'s P0 before an older P2 and before the next board', async () => {
  const root = ledger([
    { id: 'FAR-OLD', version: '0.4.16', status: 'yellow', featureOwner: 'TC', updated: ago(15000) },
    { id: 'NEXT-OLD', version: '0.4.11', status: 'yellow', featureOwner: 'TC', updated: ago(3000), priority: 'P0' },
    { id: 'NOW-P2', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(2000), priority: 'P2' },
    { id: 'NOW-P0', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(100), priority: 'P0' },
  ]);
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped() });
  expect([o.kpi.seatCellsWaiting, o.kpi.oldestCellWaitMin, o.outcome, o.prescription?.unit]).toEqual([3, 3000, 'breach', 'NOW-P0@0.4.10']);
});

test('ALIGN: the TC organ convenes REVIEW-LOOP (green signing) · UX escalates to TC (B) while MK escalates to the org parent', async () => {
  const tc = shipped().find(o => o.id === 'tc')!;
  expect(tc.members.find(m => m.role === 'review')?.agent).toBe('review-loop');
  expect(tc.signals.subscribers.includes('review')).toBe(true);
  const seat = (id: string) => { const c = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents', id), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled!; return [c.supervisor, supervisorSeat(c.supervisor, 'OP', {}, c.address)]; };
  expect(seat('ux-super-agent')).toEqual([{ liaison: 'up' }, 'TC']);
  expect(seat('mk-super-agent')[0]).toEqual({ duty: 'escalation-parent' });
});

test('MAIL: a request to TC → one fleet-goal cell through the cell door (row actor DSP · verified · succession TC → OP) · receipt · ack · never twice', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const box = new Map<number, { id: number; from: string; body: string; kind?: string; refs?: string[] }>([[346913, { id: 346913, from: 'OP', body: 'TC 정렬 표 회신 부탁\n멤버 6', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }]]);
  const replies: string[] = []; const acks: number[] = []; const goals: string[] = [];
  const port = {
    unread: (address: string) => (address === 'TC' ? [...box.values()] : []),
    reply: (to: string, from: string, body: string, replyTo: number) => { replies.push(`${from}→${to}#${replyTo} ${body.slice(0, 40)}`); },
    ack: (_a: string, id: number) => { acks.push(id); box.delete(id); },
    fileGoal: (cell: string, title: string, owner: string) => { goals.push(`${owner} ${cell} ${title}`); return cell; },
    cosCard: () => true,
  };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect(o.mail).toEqual({ read: 1, rows: ['tc:mail#346913'], routed: { 'fleet-goal': 1 } });
  expect(goals).toEqual(['TC TC-CAUSE-LANDING-PREGATE-REVIEW-1 Restore the landing audit pregate review door']);
  expect([acks, replies]).toEqual([[346913], ['TC→OP#346913 [TC 기관 접수] #346913 → 위임: fleet-goal cell']]);
  const row = readRx(prescriptionsPath(root, 'tc')).find(r => r.id === 'tc:mail#346913')!;
  expect([row.actor, row.door, row.status, row.succession, row.symptom]).toEqual(['DSP', 'fleet-goal', 'verified', ['TC', 'OP'], 'mail #346913 from OP: TC 정렬 표 회신 부탁 멤버 6']);
  const again = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped(), mail: port });
  expect([again.mail, acks.length, goals.length]).toEqual([{ read: 0, rows: [] }, 1, 1]);
  const broken = { ...port, unread: () => { throw new Error('store locked'); } };
  const b = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: broken });
  expect(b.why.endsWith('mail intake failed: store locked')).toBe(true);
});

test('MAIL-ROUTE (TC-ELAN-ACTS-ON-MAIL): own mail · answers · notices = ack ⊕ seen only · a question → COS card · a refusing cell door leaves the row open', async () => {
  const root = ledger([]);   // no seat cell → no task split (the UNBOUND test owns that path)
  const box = new Map<number, { id: number; from: string; body: string; kind?: string; refs?: string[] }>([
    [1, { id: 1, from: 'TC', body: '[TC 기관 접수] #0 → …', kind: 'reply' }],
    [2, { id: 2, from: 'GATE-DESK', body: 'pregate 접수에는 PR 번호와 전체 head SHA가 필요합니다.', kind: 'reply' }],
    [3, { id: 3, from: 'OP', body: '[연방 공보] KPI 착지 10/50h', kind: 'bulletin' }],
    [4, { id: 4, from: 'HAND-02', body: '격리 테스트 환경을 승인해 주세요', kind: 'question' }],
    [5, { id: 5, from: 'DSP', body: 're_success_ratio 0.34 원인 조사 요청', kind: 'request', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }],
    [6, { id: 6, from: 'MK', body: '[MK 기관 접수] #9 → 처방 원장 행 mk:mail#9', kind: 'request' }],
  ]);
  const replies: string[] = []; const acks: number[] = []; const cards: string[] = [];
  const port = {
    unread: (address: string) => (address === 'TC' ? [...box.values()] : []),
    reply: (to: string, _f: string, _b: string, replyTo: number) => { replies.push(`${to}#${replyTo}`); },
    ack: (_a: string, id: number) => { acks.push(id); box.delete(id); },
    fileGoal: () => null,
    cosCard: (_f: string, _b: string, ref: string) => { cards.push(ref); return true; },
  };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect(o.mail).toEqual({ read: 2, rows: ['tc:mail#4', 'tc:mail#5'], seen: 4, routed: { 'cos-card': 1, 'fleet-goal': 1 } });
  expect([acks.sort((a, b) => a - b), replies, cards]).toEqual([[1, 2, 3, 4, 6],   // 5: the refusing cell door keeps it unread (retried)
 ['HAND-02#4', 'DSP#5'], ['msg:4']]);
  const rows = readRx(prescriptionsPath(root, 'tc'));
  expect(rows.map(r => [r.id, r.actor, r.status])).toEqual([['tc:mail#4', 'COS', 'verified'], ['tc:mail#5', 'DSP', 'open']]);
  expect(rows.some(r => r.symptom.includes('from TC:') || r.actor === 'DIRECTOR')).toBe(false);
});

test('NO-READER (TC-ELAN-ACTS-ON-MAIL): an organ row naming DIRECTOR / CLAUDE-OP is refused when written · a legacy chain stops at OP', async () => {
  const { organLedgerPolicy } = await import('./coordinator-observe.js');
  const { rxRow, sweepRx } = await import('../elan-ledger/index.js');
  const p = organLedgerPolicy();
  const base = { id: 'tc:x', elan: 'ELAN-X', kpi: 'k', symptom: 's', door: 'd', due: NOW.toISOString(), verify: 'probe:door-ran:d#x' };
  expect(() => rxRow({ ...base, actor: 'DIRECTOR' }, NOW, p)).toThrow('reads no ledger of this family');
  expect(rxRow({ ...base, actor: 'TC', succession: ['CLAUDE-OP', 'OP', 'DIRECTOR'] }, NOW, p).succession).toEqual(['OP']);
  const legacy = { ...rxRow({ ...base, actor: 'OP' }, NOW, p), succession: ['OP', 'DIRECTOR'], step: 1, status: 'handoff' as const };
  const [step] = sweepRx([legacy], new Date(NOW.getTime() + 60_000), () => null, p);
  expect([step?.to, step?.row.actor]).toEqual(['escalated', 'OP']);
});

test('UNBOUND (TC-ELAN-ACTS-ON-MAIL): a split with no body bound fails in the tick · one COS card per unit (once) · no phantom «running» slot', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const cards: string[] = [];
  const port = { unread: () => [], reply: () => {}, ack: () => {}, cosCard: (_f: string, _b: string, ref: string) => { cards.push(ref); return true; } };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect([o.unbound, cards]).toEqual([['TC-NEW@0.4.10'], ['cell:TC-NEW']]);
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 10 * 60_000), organs: shipped(), mail: port });
  expect(cards).toEqual(['cell:TC-NEW']);
  const state = JSON.parse(readFileSync(join(root, 'elan', 'organs', 'tc', 'state.json'), 'utf8')) as { slots: { status: string }[] };
  expect(state.slots.filter(x => x.status === 'running')).toEqual([]);
  expect(readRx(prescriptionsPath(root, 'tc')).find(r => r.id === 'tc:slot-unbound:TC-NEW@0.4.10')?.status).toBe('verified');
});

test('PHANTOM-KILL (TC-ELAN-ACTS-ON-MAIL · live 12-11..12): a stopping organ closes a slot that never had a body once — no «kill» every tick', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const dir = join(root, 'elan', 'organs', 'tc'); mkdirSync(dir, { recursive: true });
  const day = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60_000).toISOString();
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ schema: 1, organ: 'tc', phase: 'active', generation: 2, formedAt: day(2), lastProgressAt: day(1), lastTickAt: ago(10),
    runsUsed: 4, slotSeq: 4, slots: [{ id: 'slot-4', units: ['WEAVE-SWARM-MAP@0.4.10'], lane: 'lane:WEAVE-SWARM-MAP@0.4.10', role: 'decompose', verb: 0, status: 'running', hand: null, launchedAt: day(1) }],
    units: { 'WEAVE-SWARM-MAP@0.4.10': { done: false, slot: 'slot-4', files: [], everSplit: true } }, liveUnits: [], captain: { role: 'convener', key: 'convener' },
    channel: { name: 'organ.tc.g2', topics: [], subscribers: ['convener'], signals: 0 }, stats: { resplits: 0, handWaits: 0, reelections: 0, captains: [], membersDown: [], verbsRun: {} }, lastLine: 'active', stoppingReason: 'wall budget 1440m', stoppingSince: day(1) }));
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped() });
  // before: the slot stayed «running» (a kill move every tick, 24 h) · now: closed once → the stopping organ dissolves with its memory note
  const st = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as { generation: number; slots: { id: string; status: string }[] };
  expect(st.slots.filter(x => x.id === 'slot-4' && x.status === 'running')).toEqual([]);
  expect(readFileSync(join(dir, 'memory.jsonl'), 'utf8')).toContain('wall budget 1440m');
});

test('REVIEW-R1 (TC-ELAN-ACTS-ON-MAIL): the whole ask travels · a throwing door leaves an open row with «행동 없음: 이유» · a failed seen keeps the mail unread and the retry never delegates twice', async () => {
  const root = ledger([]);
  const box = new Map<number, { id: number; from: string; body: string; kind?: string; refs?: string[] }>([
    [31, { id: 31, from: 'BRD', body: '첫 줄 요약\n둘째 줄: 완료 조건 X\n셋째 줄: 근거 Y', kind: 'request', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }],
    [32, { id: 32, from: 'DSP', body: '원인 조사 요청', kind: 'request', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }],
    [33, { id: 33, from: 'HAND-02', body: '승인해 주세요', kind: 'question' }],
  ]);
  const bodies: string[] = []; const filed: string[] = []; const replies: string[] = []; const cards: string[] = [];
  let seenFails = 1; let doorDown = true;
  const port = {
    unread: (address: string) => (address === 'TC' ? [...box.values()] : []),
    reply: (to: string, _f: string, body: string) => { replies.push(`${to} ${body.includes('행동 없음') ? 'no-action' : 'delegated'}`); },
    ack: (_a: string, id: number, o?: { seenRequired?: boolean }) => { if (id === 33 && o?.seenRequired && seenFails-- > 0) throw new Error('receipt store busy'); box.delete(id); },
    fileGoal: (cell: string, _t: string, _o: string, _m: number, body: string) => { if (_m === 32 && doorDown) throw new Error('cell door rc=1: timeout'); bodies.push(body); filed.push(cell); return cell; },
    cosCard: (_f: string, _b: string, ref: string) => { cards.push(ref); return true; },
  };
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect(bodies).toEqual(['첫 줄 요약\n둘째 줄: 완료 조건 X\n셋째 줄: 근거 Y\n\nmsg:31']);
  const rows = new Map(readRx(prescriptionsPath(root, 'tc')).map(r => [r.id, r] as const));
  expect([rows.get('tc:mail#31')?.status, rows.get('tc:mail#32')?.status, rows.get('tc:mail#32')?.why]).toEqual(['verified', 'open', '행동 없음: fleet-goal door failed: cell door rc=1: timeout (the row stays open for its owner)']);
  // 32: the door failed → unread (retried) · 33: seen failed → unread (retried)
  expect([replies, [...box.keys()], cards]).toEqual([['BRD delegated', 'DSP no-action', 'HAND-02 delegated'], [32, 33], ['msg:33']]);
  doorDown = false;
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 10 * 60_000), organs: shipped(), mail: port });
  // retried: 32's door ran (row verified) · 33 acked · no second card · no second receipt
  expect(filed).toEqual(['TC-CAUSE-LANDING-PREGATE-REVIEW-1', 'TC-CAUSE-LANDING-PREGATE-REVIEW-1']);
  expect([box.size, cards, replies.length, readRx(prescriptionsPath(root, 'tc')).find(r => r.id === 'tc:mail#32')?.status]).toEqual([0, ['msg:33'], 3, 'verified']);
});

test('DOOR-RETRY-MAX: a door that keeps failing is retried door_retry_max reads, then the mail is acked with the row open', async () => {
  const root = ledger([]);
  const box = new Map<number, { id: number; from: string; body: string; kind?: string; refs?: string[] }>([[41, { id: 41, from: 'BRD', body: 'x', kind: 'request', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }]]);
  let tries = 0;
  const port = { unread: (a: string) => (a === 'TC' ? [...box.values()] : []), reply: () => {}, ack: (_a: string, id: number) => { box.delete(id); },
    fileGoal: () => { tries += 1; throw new Error('cell door rc=1'); } };
  for (let t = 0; t < 4; t++) await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + t * 10 * 60_000), organs: shipped(), mail: port });
  expect([tries, box.size, readRx(prescriptionsPath(root, 'tc')).find(r => r.id === 'tc:mail#41')?.status]).toEqual([3, 0, 'open']);
});

test('UNBOUND-RETRY: a refused COS card is retried on the next tick and lands once', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  let ok = false; const cards: string[] = [];
  const port = { unread: () => [], reply: () => {}, ack: () => {}, cosCard: (_f: string, _b: string, ref: string) => { if (!ok) throw new Error('store locked'); cards.push(ref); return true; } };
  const o1 = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect([o1.unbound, cards]).toEqual([undefined, []]);
  ok = true;
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 10 * 60_000), organs: shipped(), mail: port });
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 20 * 60_000), organs: shipped(), mail: port });
  expect(cards).toEqual(['cell:TC-NEW']);
});

test('NO-READER-STEP: a skipped address keeps the chain position — [DIRECTOR, OP] at step 0 and at step 1 both hand to OP', async () => {
  const { organLedgerPolicy } = await import('./coordinator-observe.js');
  const { rxRow, sweepRx } = await import('../elan-ledger/index.js');
  const p = organLedgerPolicy();
  const base = { ...rxRow({ id: 'tc:y', elan: 'ELAN-X', kpi: 'k', symptom: 's', door: 'd', due: NOW.toISOString(), verify: 'probe:door-ran:d#y', actor: 'TC' }, NOW, p), succession: ['DIRECTOR', 'OP'] };
  const later = new Date(NOW.getTime() + 60_000);
  expect(sweepRx([{ ...base, step: 0 }], later, () => null, p).map(x => [x.to, x.row.actor, x.row.step])).toEqual([['handoff', 'OP', 2]]);
  expect(sweepRx([{ ...base, step: 1 }], later, () => null, p).map(x => [x.to, x.row.actor, x.row.step])).toEqual([['handoff', 'OP', 2]]);
});

test('MAIL-PINGPONG: a peer answering every receipt with a new request gets 2 receipts in the hour, then silence (rows still written)', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const replies: string[] = [];
  let next = 100;
  const box = new Map<number, { id: number; from: string; body: string; kind?: string; refs?: string[] }>();
  const port = {
    unread: (address: string) => (address === 'TC' ? [...box.values()] : []),
    reply: (to: string, _f: string, _b: string, replyTo: number) => { replies.push(`${to}#${replyTo}`); next += 1; box.set(next, { id: next, from: to, body: `게이트 요청 유형을 확인할 수 없습니다 (${next})`, kind: 'request', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }); },
    ack: (_a: string, id: number) => { box.delete(id); },
    fileGoal: (cell: string) => cell,
  };
  box.set(next, { id: next, from: 'GATE-DESK', body: 'pregate 요청에는 PR 번호와 전체 head SHA', kind: 'request', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] });
  for (let t = 0; t < 5; t++) await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + t * 10 * 60_000), organs: shipped(), mail: port });
  expect(replies).toEqual(['GATE-DESK#100', 'GATE-DESK#101']);
  expect(box.size).toBe(0);
});

test('MAIL-STALE: a day-old backlog is acked without rows or replies · fresh mail still intakes · mail rows never fill the prescription cap', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const old = (i: number) => ({ id: 179000 + i, from: 'TC-H-CX-2', body: `old ${i}`, refs: ['incident:landing-audit-door:pregate-head:review-must-open'], at: new Date(NOW.getTime() - 3 * 24 * 60 * 60_000).toISOString() });
  const box = new Map<number, { id: number; from: string; body: string; at?: string; refs?: string[] }>([...Array.from({ length: 60 }, (_, i) => [179000 + i, old(i)] as const),
    [346913, { id: 346913, from: 'OP', body: 'fresh', refs: ['incident:landing-audit-door:pregate-head:review-must-open'], at: new Date(NOW.getTime() - 5 * 60_000).toISOString() }]]);
  const replies: string[] = []; const acks: number[] = [];
  const port = {
    unread: (address: string, max: number) => (address === 'TC' ? [...box.values()].sort((a, b) => a.id - b.id).slice(0, max) : []),
    reply: (to: string, _from: string, _b: string, replyTo: number) => { replies.push(`${to}#${replyTo}`); },
    ack: (_a: string, id: number) => { acks.push(id); box.delete(id); },
  };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect([o.mail?.read, o.mail?.stale, o.mail?.rows, replies]).toEqual([1, 50, ['tc:mail#346913'], ['OP#346913']]);   // the whole box is read: 50 stale acked and fresh mail is reached
  const o2 = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped(), mail: port });
  expect([o2.mail?.read, o2.mail?.stale, o2.mail?.rows, replies]).toEqual([0, 10, [], ['OP#346913']]);
  expect(box.size).toBe(0);
  const mailRows = readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.startsWith('tc:mail#')).length;
  expect([mailRows, o2.why.includes('prescription cap')]).toEqual([1, false]);
});

test('AUTHORITY: TC declares its decisions (brain-swap via GUARDIAN only · mail-drain ⊕ close = act · TC-ACT-DOORS · judge-rerequest = the butler\'s lever · TC-RX-SUB-READER · land-order-pin = TRAIN-MANAGER-ACT-BODY · land-stack-rebind = TRAIN-MANAGER-STACK-REBIND-LEVER · judge-* = JUDGE-BUTLER-ACT-BODY) · the hourly cap stops new rows', async () => {
  const { parse } = await import('yaml');
  const doc = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml'), 'utf8')) as { organs: Record<string, { decisions: Record<string, { mode: string; owner: string }> }> };
  expect(Object.keys(doc.organs.tc!.decisions)).toEqual(['assign', 'decompose', 'hand-restart', 'relaunch', 'brain-swap',
    'review-direction', 'review-repair-request', 'review-course-prescribe', 'review-split-prescribe', 'review-waiver-candidate',
    'reviewer-swap', 'judge-rerequest', 'land-order-pin', 'judge-sign', 'judge-review-core-request', 'judge-scene-request', 'judge-defect-bundle', 'brd-ready-refill', 'brd-roster-pull', 'brd-breach-check', 'gate-room-request', 'closed-hosts-recheck', 'dsp-reassign', 'guardian-hands-supply', 'run-doctor-hands-supply', 'fleet-impl-reassign', 'land-repair', 'land-stack-rebind', 'rail-now', 'mail-drain', 'close']);   // + ORG-SUPPLY-UNDER-TC supply levers
  expect(doc.organs.tc!.decisions['judge-sign']).toMatchObject({ mode: 'act', owner: 'JUDGE-BUTLER' });
  expect([doc.organs.tc!.decisions['mail-drain']!.mode, doc.organs.tc!.decisions.close!.mode]).toEqual(['act', 'act']);
  expect([doc.organs.tc!.decisions['brain-swap']!.mode, doc.organs.tc!.decisions['brain-swap']!.owner]).toEqual(['guardian', 'GUARDIAN']);
  const { assignCap } = await import('./coordinator-observe.js');
  const cap = 6;
  expect(assignCap('mk')).toBe(cap);
  const root = ledger(mkCells(11));
  const p = prescriptionsPath(root, 'mk');
  mkdirSync(join(root, 'elan', 'organs', 'mk'), { recursive: true });
  writeFileSync(p, Array.from({ length: cap }, (_, i) => JSON.stringify({ kind: 'rx', id: `mk:OLD-${i}@0.4.10@x`, elan: 'MK', kpi: 'seat_cells_waiting', symptom: 's', actor: 'DSP', door: 'd', due: '2026-12-10T08:00:00.000Z', verify: 'v', succession: ['MK', 'OP'], step: 0, status: 'open', at: ago(10) })).join('\n') + '\n');
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  expect([o.outcome, o.prescription, o.why.endsWith(`prescription cap ${cap}/h reached`)]).toEqual(['breach', null, true]);
  expect(new Set(frontRows(rx(root, 'mk')).map(r => r.id)).size).toBe(cap);   // no new prescription id (the stale OLD-* rows close · TC-STALE-PRESCRIPTION-CLOSE)
});

test('r1b m-a (#47294): sub-coordinator rows never spend the general hourly cap — subcoord rows at the cap ⊕ a new one this tick ⊕ a TC breach → both written', async () => {
  const { assignCap } = await import('./coordinator-observe.js');
  const cap = assignCap('tc')!;
  const root = ledger([{ id: 'TC-OLD', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(1500) }]);
  const p = prescriptionsPath(root, 'tc');
  mkdirSync(join(root, 'elan', 'organs', 'tc'), { recursive: true });
  writeFileSync(p, Array.from({ length: cap }, (_, i) => JSON.stringify({ kind: 'rx', id: `tc:subcoord:idle:SUB-${i}@${ago(30)}`, elan: 'TC', kpi: `subcoord_breached:SUB-${i}`, symptom: 's', actor: `SUB-${i}`, door: 'd', due: ago(-30), verify: `subcoord_breached:SUB-${i} <= 0`, succession: ['COS', 'OP'], step: 0, status: 'open', at: ago(30) })).join('\n') + '\n');
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), actPort: false,
    mail: { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c },
    stageFacts: () => ({ facts: {}, ageMin: 1 }), stageTargets: () => ({ lands_per_hour: 30, greens_per_hour: 10 }),
    subTicks: () => ({ 'TRAIN-MANAGER': { ageMin: 2, kpiOk: false, kpiLine: 'lands_per_hour 12 /h (target ≥ 50)', acted: 1 } }) });
  expect([o.outcome, o.prescription?.unit, o.why.includes('prescription cap')]).toEqual(['breach', 'TC-OLD@0.4.10', false]);
  const ids = readRx(p).map(r => r.id);
  expect(ids.filter(i => i.startsWith('tc:subcoord:off-phase:TRAIN-MANAGER@')).length).toBe(1);
  expect(ids.filter(i => i.startsWith('tc:TC-OLD@0.4.10')).length).toBe(1);
});

test('MACHINE-MAIL-NOT-CELL (real msg store · #47079 r1c): a machine request posted through MsgStore (needsAck defaulted) stays a lane event · a person behind a machine id remains unread', async () => {
  const root = ledger([]);
  const storePath = join(root, 'msg.db');
  const st = openMsgStore(storePath);
  try {
    st.post({ from: 'LAND-GRAPH', to: 'TC', kind: 'request', body: '[land-graph incident] pr-46600-tsc changed-tsc=1' } as Parameters<typeof st.post>[0]);
    st.post({ from: 'GUARDIAN', to: 'TC', kind: 'request', crownDirective: 'crown-1217-0300', body: 'TC 슈퍼 엘란 1순위' } as Parameters<typeof st.post>[0]);
  } finally { st.close(); }
  const goals: string[] = [];
  const port = { ...liveOrganMail(storePath), fileGoal: (id: string) => { goals.push(id); return id; }, reply: () => {} };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(), organs: shipped(), mail: port });
  expect([o.mail?.lanes, goals.length, o.mail?.read]).toEqual([{ 'TRAIN-MANAGER': 1 }, 0, 1]);
  expect(readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.startsWith('tc:mail#')).map(r => [r.status, r.door, r.why])).toEqual([['open', 'fleet-goal', 'Human request remains with its owner']]);
  expect(port.unread('TC', 100).map(m => m.from)).toEqual(['GUARDIAN']);
});

test('MACHINE-DECISION-NOT-PERSON (TC-MAIL-CELL-GEN-STOP · 12-17 live 415071/415231/414700): a machine organ\'s own «decision» mail stays a lane event · a crown mark and a seat request stay unread', async () => {
  const root = ledger([]);
  const storePath = join(root, 'msg.db');
  const st = openMsgStore(storePath);
  try {
    st.post({ from: 'GUARDIAN', to: 'TC', kind: 'request', intent: 'decision', refs: ['hq-cpu-budget:2026-12-16T22:other'], body: '[HQ CPU] other: 13977 CPU-s/h > 3600 CPU-s/h' } as Parameters<typeof st.post>[0]);
    st.post({ from: 'JUDGE-BUTLER', to: 'TC', kind: 'request', intent: 'decision', refs: ['evidence-command-missing:0.4.18:X:TC'], body: 'Evidence command missing for X.' } as Parameters<typeof st.post>[0]);
    st.post({ from: 'GUARDIAN', to: 'TC', kind: 'request', intent: 'decision', crownDirective: 'crown-1217-0700', body: 'TC 가 직접' } as Parameters<typeof st.post>[0]);
    st.post({ from: 'HAND-02', to: 'TC', kind: 'request', intent: 'decision', body: '승인해 주세요' } as Parameters<typeof st.post>[0]);
  } finally { st.close(); }
  const goals: string[] = [];
  const port = { ...liveOrganMail(storePath), fileGoal: (id: string) => { goals.push(id); return id; }, reply: () => {} };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(), organs: shipped(), mail: port });
  expect([o.mail?.lanes, goals.length]).toEqual([{ GUARDIAN: 1, 'cell-owner': 1 }, 0]);
  expect(readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.startsWith('tc:mail#')).map(r => [r.status, r.door, r.why])).toEqual([['open', 'fleet-goal', 'Human request remains with its owner'], ['open', 'fleet-goal', 'Human request remains with its owner']]);
  expect(port.unread('TC', 100).map(m => m.from)).toEqual(['GUARDIAN', 'HAND-02']);
});

test('TC-MAIL-CELL-GEN-STOP: one machine «decision» mail (GUARDIAN · the live 12-17 shape) → 0 TC-MAIL cells · 1 machine-lane row', async () => {
  const root = ledger([]);
  const storePath = join(root, 'msg.db');
  const st = openMsgStore(storePath);
  try {
    st.post({ from: 'GUARDIAN', to: 'TC', kind: 'request', intent: 'decision', needsAck: true, refs: ['guardian-voice-esc:mail:415222:TC'], body: '[수호자 → TC] RES #415222: host-ready red 3' } as Parameters<typeof st.post>[0]);
  } finally { st.close(); }
  const goals: string[] = [];
  const port = { ...liveOrganMail(storePath), fileGoal: (id: string) => { goals.push(id); return id; }, reply: () => {} };
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(), organs: shipped(), mail: port });
  const lane = readFileSync(join(prescriptionsPath(root, 'tc'), '..', 'machine-lane.jsonl'), 'utf8').trim().split('\n');
  expect([goals.length, lane.length, (JSON.parse(lane[0]!) as { lane?: string }).lane]).toEqual([0, 1, 'GUARDIAN']);
});

test('TC-MAIL-MACHINE-SENDERS-FROM-REGISTRY (OP 12-17 (가)): DSP · BRD info mail → 0 cells, own lanes · a DSP request stays open without a cause · coordinator organs are never derived', async () => {
  const pol = mailPolicy();
  const ms = pol.route.machineSenders;
  expect<unknown[]>([ms.DSP, ms.BRD?.lane, ms.TC, ms.MK, ms.UX]).toEqual([{ lane: 'DSP', infoOnly: true }, 'BRD', undefined, undefined, undefined]);
  // r1 should ①: intent wins over kind — no intent + kind notice → machine lane · kind info but intent request → a real ask (files)
  expect(machineSenderOf({ id: 1, from: 'DSP', body: 'x', kind: 'notice' }, pol)?.lane).toBe('DSP');
  expect(machineSenderOf({ id: 2, from: 'DSP', body: 'x', kind: 'info', intent: 'request' }, pol)).toBeNull();
  const root = ledger([]);
  const storePath = join(root, 'msg.db');
  const st = openMsgStore(storePath);
  try {
    st.post({ from: 'DSP', to: 'TC', kind: 'info', intent: 'info', body: '[DSP (배정자) → TC] HAND-01 mail#41 배정 알림' } as Parameters<typeof st.post>[0]);
    st.post({ from: 'BRD', to: 'TC', kind: 'info', intent: 'info', body: '[BRD] ready 칸 공급 현황' } as Parameters<typeof st.post>[0]);
    st.post({ from: 'DSP', to: 'TC', kind: 'request', intent: 'request', body: 're_success_ratio 0.34 원인 조사 요청' } as Parameters<typeof st.post>[0]);
  } finally { st.close(); }
  const goals: string[] = [];
  const port = { ...liveOrganMail(storePath), fileGoal: (id: string) => { goals.push(id); return id; }, reply: () => {} };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(), organs: shipped(), mail: port });
  expect([o.mail?.lanes, goals.length]).toEqual([{ DSP: 1, BRD: 1 }, 0]);
  expect(readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.startsWith('tc:mail#')).map(r => [r.status, r.door, r.why])).toEqual([['open', 'fleet-goal', 'cause not known']]);
  expect(port.unread('TC', 100).map(m => m.from)).toEqual(['DSP']);
});

// TC-STALE-PRESCRIPTION-CLOSE (지시 12-18 13:2x — tc-super-agent «acted-0 205분» on a front-red row whose cell WIN-BUNDLED-PWSH7-RUNTIME
// had landed (#47711) 3355 min before): the cell's evidence names the landed PR → the open row closes «done» with the reason on the same
// tick · the landed cell leaves the hand KPI (landedYellow) · the next red gets its own row.
test('STALE-CLOSE: the front red lands → its row closes done · the landed cell leaves the hand KPI · the next red is prescribed', async () => {
  const root = ledger([{ id: 'TC-LANDS', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(3355) },
    { id: 'TC-NEXT', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(1500) }]);
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec('ALTER TABLE assignments ADD COLUMN evidence TEXT; CREATE TABLE evidence (feature_id TEXT, version TEXT, ref TEXT, at TEXT, by TEXT);');
  db.close();
  // the train ledger is the measured fact behind a «#N MERGED» claim (#47893 r1t m1)
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), `${JSON.stringify({ event: 'train.done', landed: [47711], at: ago(10) })}\n`);
  // r1t m5: rows whose cell is off the window (a cut board · 0.4.9) or not on the ledger at all are never closed by this rule
  const offRoot = new Database(join(root, 'release', 'features.sqlite'));
  offRoot.run("INSERT INTO features VALUES ('TC-OFF', 'TC-OFF', 'TC', NULL, ?)", [ago(5000)]);
  offRoot.run("INSERT INTO assignments (feature_id, version, status, owner, updated_at, updated_by, priority, evidence) VALUES ('TC-OFF', '0.4.9', 'yellow', NULL, ?, 'sim', NULL, '#47711 MERGED')", [ago(5000)]);
  offRoot.close();
  mkdirSync(join(root, 'elan', 'organs', 'tc'), { recursive: true });
  const kept = (cell: string) => JSON.stringify({ kind: 'rx', id: `tc:${cell}@${ago(5000)}`, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 's', actor: 'DSP', door: 'd',
    due: '2026-12-10T08:00:00.000Z', verify: 'oldest_cell_wait_min <= 1440', succession: ['TC', 'OP'], step: 0, status: 'open', at: ago(5000) });
  writeFileSync(prescriptionsPath(root, 'tc'), `${kept('TC-OFF@0.4.9')}\n${kept('TC-GONE@0.4.10')}\n`);
  const first = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped() });
  expect([first.prescription?.unit, first.kpi.oldestCellWaitMin, first.staleClosed]).toEqual(['TC-LANDS@0.4.10', 3355, undefined]);
  // the hand's PR lands: «#47711 MERGED» on the assignment evidence (a refused landing «착지 대기» would not count)
  const w = new Database(join(root, 'release', 'features.sqlite'));
  w.run("UPDATE assignments SET evidence = '#47711 MERGED 12-18 07:47 · head 646e0ae6' WHERE feature_id = 'TC-LANDS'");
  w.run("INSERT INTO evidence VALUES ('TC-NEXT', '0.4.10', 'PR #47999 착지 대기', ?, 'sim')", [NOW.toISOString()]);
  w.close();
  const later = new Date(NOW.getTime() + 5 * 60_000);
  const second = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: later, organs: shipped() });
  expect(second.staleClosed).toEqual([`tc:TC-LANDS@0.4.10@${ago(3355)}`]);
  expect(second.landedYellow).toEqual([{ unit: 'TC-LANDS@0.4.10', pr: 47711 }]);
  expect([second.kpi.seatCellsWaiting, second.kpi.oldestCellWaitMin, second.prescription?.unit, second.prescribedNew]).toEqual([1, 1505, 'TC-NEXT@0.4.10', true]);
  const rows = readRx(prescriptionsPath(root, 'tc'));
  const closed = rows.filter(r => r.id === `tc:TC-LANDS@0.4.10@${ago(3355)}`).at(-1)!;
  expect([closed.status, (closed.why ?? '').includes('landed (#47711)')]).toEqual(['done', true]);
  // the off-window and unknown cells' rows are not closed by this rule — they stay owed on their own ladder (TC-ELAN-ACT-ZERO: these
  // pre-ladder [TC, OP] rows are read on the declared ladder · 5000 min old → handed to GUARDIAN, never «done»)
  expect(readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.startsWith('tc:TC-OFF@') || r.id.startsWith('tc:TC-GONE@')).map(r => [r.status, r.actor])).toEqual([['handoff', 'GUARDIAN'], ['handoff', 'GUARDIAN']]);
  // the next tick does not close it twice and keeps the new red's row open
  const third = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(later.getTime() + 60_000), organs: shipped() });
  expect(third.staleClosed).toBeUndefined();
});

test('TC-MAIL-475582: train-manager receipt remains complete in the TC prescription', async () => {
  const root = ledger([]);
  const request = 'fail:0F759371CA807C295B79-1127,fail:6CD63FD74B692DD35D48-1129,fail:171427F813171328FCE3-1130,fail:CF1EA53FA7FC3771F696-684,fail:8D454D0E0622E4B5BA06-1415,fail:17D91E1684FCAECE7AB3-1417,fail:14B8F66F53D34EB0B336-1491,fail:B8E28EAC030D51C1E94E-1492,fail:09CF9DB3557CDF6C7613-1493,fail:CD0C76C86EA23DFA7CC5-1494,fail:1C692B6C269F29099D7E-1495,fail:598637AE691E6D5F9D08-1496';
  const body = `[TRAIN-MANAGER] ${JSON.stringify({ reason: 'in-queue', before: 121, count: 162, owner: 'RUN-DOCTOR', request })}`;
  const box = new Map([[475582, { id: 475582, from: 'TRAIN-MANAGER', kind: 'request', body }]]);
  const port = {
    unread: (address: string) => address === 'TC' ? [...box.values()] : [],
    reply: () => {},
    ack: (_address: string, id: number) => { box.delete(id); },
    fileGoal: (cell: string) => cell,
    cosCard: () => true,
  };
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  const row = readRx(prescriptionsPath(root, 'tc')).find(r => r.id === 'tc:mail#475582');
  expect(row?.symptom).toContain(body);
  expect(row?.symptom).toContain(request);
});

describe('coordinator responsibility split', () => {
  test('mail intake lives outside the coordinator entrypoint', () => {
    const entry = readFileSync(join(import.meta.dir, 'coordinator-observe.ts'), 'utf8');
    const mail = readFileSync(join(import.meta.dir, 'coordinator-mail.ts'), 'utf8');
    expect(entry).not.toContain('export function intakeOrganMail(');
    expect(mail).toContain('export function intakeOrganMail(');
    expect(mail).not.toContain("from './coordinator-observe.js'");
    expect(intakeOrganMail).toBe(coordinatorMail.intakeOrganMail);
    expect(liveOrganMail).toBe(coordinatorMail.liveOrganMail);
  });
});
