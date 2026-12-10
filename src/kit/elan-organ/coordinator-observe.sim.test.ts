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
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observationPath, observeCoordinatorOrgan, prescriptionsPath } from './coordinator-observe.js';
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
const rx = (root: string, organ: string): Record<string, string>[] => (existsSync(prescriptionsPath(root, organ))
  ? readFileSync(prescriptionsPath(root, organ), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, string>) : []);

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
    succession: ['MK', 'OP', 'DIRECTOR'], step: 0, status: 'open' });
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 5 * 60_000), organs: shipped() });
  expect(rx(root, 'mk').map(r => r.unit)).toEqual(['MK-11@0.4.10']);
});

test('OK: under every target → ok, no prescription row', async () => {
  const root = ledger(mkCells(10));
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  expect([o.outcome, o.kpi.seatCellsWaiting, o.prescription]).toEqual(['ok', 10, null]);
  expect(rx(root, 'mk')).toEqual([]);
});

test('SYNTH-EVENT: the front red turns green → the next tick prescribes the next oldest', async () => {
  const root = ledger(mkCells(12));
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.run("UPDATE assignments SET status = 'green', updated_at = ? WHERE feature_id = 'MK-12'", [NOW.toISOString()]);
  db.close();
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped() });
  expect([o.outcome, o.kpi.seatCellsWaiting]).toEqual(['breach', 11]);
  expect(rx(root, 'mk').map(r => r.unit)).toEqual(['MK-12@0.4.10', 'MK-11@0.4.10']);
});

test('SWEEP (kit/elan-ledger): target holds again → the row is verified · due passes unmet → the organ\'s own address takes it', async () => {
  const root = ledger(mkCells(11));
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.run("UPDATE assignments SET status = 'green', updated_at = ? WHERE feature_id = 'MK-11'", [NOW.toISOString()]);
  db.close();
  const ok = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped() });
  expect([ok.outcome, ok.prescription]).toEqual(['ok', null]);
  expect(readRx(prescriptionsPath(root, 'mk')).map(r => [r.id, r.status])).toEqual([[`mk:MK-11@0.4.10@${ago(200)}`, 'verified']]);

  const late = ledger(mkCells(11));
  await observeCoordinatorOrgan({ stateRoot: late, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  await observeCoordinatorOrgan({ stateRoot: late, agentId: 'mk-super-agent', now: new Date(NOW.getTime() + 25 * 3_600_000), organs: shipped() });
  expect(readRx(prescriptionsPath(late, 'mk')).map(r => [r.status, r.actor, r.step])).toEqual([['handoff', 'MK', 1]]);
  expect(rx(late, 'mk').map(r => r.unit)).toEqual(['MK-11@0.4.10', 'MK-11@0.4.10']);   // the step line keeps the organ's unit (once-per-head reader)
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

test('ALIGN: the TC organ convenes JUDGE-BUTLER (green signing) · UX escalates to TC (B) while MK escalates to the org parent', async () => {
  const tc = shipped().find(o => o.id === 'tc')!;
  expect(tc.members.find(m => m.role === 'judge')?.agent).toBe('judge-butler');
  expect(tc.signals.subscribers.includes('judge')).toBe(true);
  const seat = (id: string) => { const c = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents', id), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled!; return [c.supervisor, supervisorSeat(c.supervisor, 'OP', {}, c.address)]; };
  expect(seat('ux-super-agent')).toEqual([{ liaison: 'up' }, 'TC']);
  expect(seat('mk-super-agent')[0]).toEqual({ duty: 'escalation-parent' });
});

test('MAIL: a mail to TC → the next tick reads it into one intake Rx row (actor TC · succession OP) · receipt reply · ack · never twice', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const box = new Map<number, { id: number; from: string; body: string }>([[346913, { id: 346913, from: 'OP', body: 'TC 정렬 표 회신 부탁\n멤버 6' }]]);
  const replies: string[] = []; const acks: number[] = [];
  const port = {
    unread: (address: string) => (address === 'TC' ? [...box.values()] : []),
    reply: (to: string, from: string, body: string, replyTo: number) => { replies.push(`${from}→${to}#${replyTo} ${body.slice(0, 40)}`); },
    ack: (_a: string, id: number) => { acks.push(id); box.delete(id); },
  };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect(o.mail).toEqual({ read: 1, rows: ['tc:mail#346913'] });
  expect([acks, replies]).toEqual([[346913], ['TC→OP#346913 [TC 기관 접수] #346913 → 처방 원장 행 tc:mail#346']]);
  const row = readRx(prescriptionsPath(root, 'tc')).find(r => r.id === 'tc:mail#346913')!;
  expect([row.actor, row.succession, row.symptom, row.due]).toEqual(['TC', ['OP', 'DIRECTOR'], 'mail #346913 from OP: TC 정렬 표 회신 부탁 멤버 6', '2026-12-09T09:00:00.000Z']);
  const again = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped(), mail: port });
  expect([again.mail, acks.length]).toEqual([{ read: 0, rows: [] }, 1]);
  const broken = { ...port, unread: () => { throw new Error('store locked'); } };
  const b = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: broken });
  expect(b.why.endsWith('mail intake failed: store locked')).toBe(true);
});

test('MAIL-STALE: a day-old backlog is acked without rows or replies · fresh mail still intakes · mail rows never fill the prescription cap', async () => {
  const root = ledger([{ id: 'TC-NEW', version: '0.4.10', status: 'yellow', featureOwner: 'TC', updated: ago(10) }]);
  const old = (i: number) => ({ id: 179000 + i, from: 'TC-H-CX-2', body: `old ${i}`, at: new Date(NOW.getTime() - 3 * 24 * 60 * 60_000).toISOString() });
  const box = new Map<number, { id: number; from: string; body: string; at?: string }>([...Array.from({ length: 60 }, (_, i) => [179000 + i, old(i)] as const),
    [346913, { id: 346913, from: 'OP', body: 'fresh', at: new Date(NOW.getTime() - 5 * 60_000).toISOString() }]]);
  const replies: string[] = []; const acks: number[] = [];
  const port = {
    unread: (address: string, max: number) => (address === 'TC' ? [...box.values()].sort((a, b) => a.id - b.id).slice(0, max) : []),
    reply: (to: string, _from: string, _b: string, replyTo: number) => { replies.push(`${to}#${replyTo}`); },
    ack: (_a: string, id: number) => { acks.push(id); box.delete(id); },
  };
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: shipped(), mail: port });
  expect([o.mail?.read, o.mail?.stale, replies]).toEqual([0, 50, []]);   // the batch (5 + 50) held only old mail: 50 acked, no row
  const o2 = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + 60_000), organs: shipped(), mail: port });
  expect([o2.mail?.read, o2.mail?.stale, o2.mail?.rows, replies]).toEqual([1, 10, ['tc:mail#346913'], ['OP#346913']]);
  expect(box.size).toBe(0);
  const mailRows = readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.startsWith('tc:mail#')).length;
  expect([mailRows, o2.why.includes('prescription cap')]).toEqual([1, false]);
});

test('AUTHORITY: TC declares the seven decisions (brain-swap via GUARDIAN only) · the hourly cap stops new rows', async () => {
  const { parse } = await import('yaml');
  const doc = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml'), 'utf8')) as { organs: Record<string, { decisions: Record<string, { mode: string; owner: string }> }> };
  expect(Object.keys(doc.organs.tc!.decisions)).toEqual(['assign', 'decompose', 'relaunch', 'brain-swap', 'reviewer-swap', 'land-repair', 'close']);
  expect([doc.organs.tc!.decisions['brain-swap']!.mode, doc.organs.tc!.decisions['brain-swap']!.owner]).toEqual(['guardian', 'GUARDIAN']);
  const { assignCap } = await import('./coordinator-observe.js');
  const cap = assignCap('mk')!;
  const root = ledger(mkCells(11));
  const p = prescriptionsPath(root, 'mk');
  mkdirSync(join(root, 'elan', 'organs', 'mk'), { recursive: true });
  writeFileSync(p, Array.from({ length: cap }, (_, i) => JSON.stringify({ kind: 'rx', id: `mk:OLD-${i}@0.4.10@x`, elan: 'MK', kpi: 'seat_cells_waiting', symptom: 's', actor: 'DSP', door: 'd', due: '2026-12-10T08:00:00.000Z', verify: 'v', succession: ['MK', 'OP'], step: 0, status: 'open', at: ago(10) })).join('\n') + '\n');
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'mk-super-agent', now: NOW, organs: shipped() });
  expect([o.outcome, o.prescription, o.why.endsWith(`prescription cap ${cap}/h reached`)]).toEqual(['breach', null, true]);
  expect(rx(root, 'mk').length).toBe(cap);
});
