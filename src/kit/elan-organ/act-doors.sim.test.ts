// TC-ACT-DOORS (내부 문서 `TC-SUPER-ELAN` §4.4 A1 · A6 · crown 12-17 03:0x) — the TC organ's own L2 doors on the shipped
// coordinator-authority.yaml ⊕ a temp release ledger. No shadow mode: the organ tick, the door runner and the ledgers are live code;
// only the cell port is a recorder.
//   SHIPPED     tc has mail-drain ⊕ close as act doors (undo ⊕ machine verify) · assign stays prescribe (DSP's door)
//   DRAIN       machine-mail TC-MAIL cells close (undo file first · one act row each) · a person's TC-MAIL cell stays
//   CAP         over per_hour_max the rest waits for the next hour (no loss · capped counted)
//   REFUSE      a door without a machine verify is left out when loaded (never acts · the others stay)
//   ORGAN-TICK  the shipped TC organ tick drains its own machine-mail cells through the door (mail_route.machine_senders)
//   PORT-FAIL   a refusing port = ok false row with its reason · it does not use the hourly room
// Expected values are independent literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actsPath, loadActDoors, mailDrainItems, readActDoors, runActDoor, yellowMachineMailCells, type ActItem } from './act-doors.js';
import { observeCoordinatorOrgan } from './coordinator-observe.js';
import { loadOrgans } from './spec.js';

const NOW = new Date('2026-12-17T04:00:00.000Z');
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const MACHINE = { 'LAND-GRAPH': { lane: 'TRAIN-MANAGER' }, 'RUN-DOCTOR': { lane: 'RUN-DOCTOR' }, 'GRAPH-TRIGGER': { lane: 'trigger-owner' } };

function ledger(cells: readonly { id: string; title: string; status?: string }[]): string {
  const root = mkdtempSync(join(tmpdir(), 'act-doors-')); roots.push(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));`);
  db.exec('BEGIN');
  cells.forEach((c, i) => {
    db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [c.id, c.title, 'TC', '2026-12-16T00:00:00.000Z']);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [c.id, '0.4.16', c.status ?? 'yellow', `2026-12-16T00:${String(i).padStart(2, '0')}:00.000Z`, 'sim']);
  });
  db.exec('COMMIT');
  db.close();
  return root;
}

describe('TC-ACT-DOORS', () => {
  test('SHIPPED: tc act doors = rail-now ⊕ mail-drain ⊕ close (undo ⊕ machine verify) · ux/mk have none', () => {
    expect(loadActDoors('tc').map(d => [d.id, d.perHourMax, d.verify])).toEqual([['rail-now', 1, 'kpi:ops_install_lag_min<=0'], ['mail-drain', 100, 'kpi:tc_mail_cells_yellow<=20'], ['close', 20, 'probe:door-ran:close#<cell>']]);
    expect([loadActDoors('ux'), loadActDoors('mk')]).toEqual([[], []]);
  });

  test('DRAIN: machine-mail cells close through the door (undo first) · a person mail cell stays', async () => {
    const root = ledger([
      { id: 'TC-MAIL-1', title: '[LAND-GRAPH mail#1] [land-graph incident] pr-1-tsc' },
      { id: 'TC-MAIL-2', title: '[BRD mail#2] ready→claim 차단' },
      { id: 'TC-MAIL-3', title: '[RUN-DOCTOR mail#3] HAND-07 stalled' },
      { id: 'TC-MAIL-4', title: '[GRAPH-TRIGGER mail#4] [graph-trigger exception] x', status: 'green' },
    ]);
    const cells = yellowMachineMailCells(root, 'TC-MAIL-', Object.keys(MACHINE), 400);
    expect(cells.map(c => c.id)).toEqual(['TC-MAIL-1', 'TC-MAIL-3']);
    const items = mailDrainItems(cells, MACHINE, () => ({ personBehind: false }));
    expect(items.map(i => i.id)).toEqual(['TC-MAIL-1', 'TC-MAIL-3']);
    const closed: string[] = [];
    const door = loadActDoors('tc').find(d => d.id === 'mail-drain')!;
    const r = runActDoor({ stateRoot: root, organ: 'tc', door, items, now: NOW, port: { run: (_d, i) => { closed.push(i.id); return true; } } });
    expect([closed, r.capped, r.acted.map(a => a.ok)]).toEqual([['TC-MAIL-1', 'TC-MAIL-3'], 0, [true, true]]);
    expect(JSON.parse(readFileSync(r.undoFile!, 'utf8')).items).toEqual([{ id: 'TC-MAIL-1', version: '0.4.16' }, { id: 'TC-MAIL-3', version: '0.4.16' }]);
    expect(readFileSync(actsPath(root, 'tc'), 'utf8').trim().split('\n').length).toBe(2);
  });

  test('CONTRACT (HQ-TICKS-FIT-THEIR-TIME): a cell only the judge can close is not tried', () => {
    const root = ledger([{ id: 'TC-MAIL-1', title: '[LAND-GRAPH mail#1] incident' }, { id: 'TC-MAIL-3', title: '[RUN-DOCTOR mail#3] stalled' }]);
    const db = new Database(join(root, 'release', 'features.sqlite'));
    db.exec("ALTER TABLE assignments ADD COLUMN goal_contract TEXT; UPDATE assignments SET goal_contract = '{}' WHERE feature_id = 'TC-MAIL-1'"); db.close();
    expect(yellowMachineMailCells(root, 'TC-MAIL-', Object.keys(MACHINE), 400).map(c => c.id)).toEqual(['TC-MAIL-3']);
  });

  test('PERSON (r1 m1): a machine-titled cell whose original mail has a person behind it · or no original · stays', () => {
    const cells = [{ id: 'TC-MAIL-5', title: '[GUARDIAN mail#5] TC 1순위' }, { id: 'TC-MAIL-6', title: '[LAND-GRAPH mail#6] gone' }, { id: 'TC-MAIL-7', title: '[RUN-DOCTOR mail#7] stalled' }];
    const orig: Record<number, { personBehind: boolean } | null> = { 5: { personBehind: true }, 6: null, 7: { personBehind: false } };
    expect(mailDrainItems(cells, MACHINE, id => orig[id] ?? null).map(i => i.id)).toEqual(['TC-MAIL-7']);
  });

  test('BACKLOG (r1 m4): 400 person cells at the head do not starve the machine cells behind them', async () => {
    const cells = [...Array.from({ length: 400 }, (_, i) => ({ id: `TC-MAIL-P${i}`, title: `[BRD mail#${1000 + i}] ask` })), { id: 'TC-MAIL-M1', title: '[LAND-GRAPH mail#9] incident' }];
    const root = ledger(cells);
    expect(yellowMachineMailCells(root, 'TC-MAIL-', Object.keys(MACHINE), 100).map(c => c.id)).toEqual(['TC-MAIL-M1']);
  });

  test('LOCK (r1 m2): a second holder while the first runs gets nothing (busy) — the hourly cap holds across concurrent ticks', () => {
    const root = ledger([]);
    const door = { id: 'close', door: 'd', perHourMax: 1, undo: 'u', verify: 'probe:door-ran:close#x' };
    let inner: ReturnType<typeof runActDoor> | null = null;
    const outer = runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'A', why: 'dup', version: '0.4.16' }], now: NOW,
      port: { run: () => { inner = runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'B', why: 'dup', version: '0.4.16' }], now: NOW, port: { run: () => true } }); return true; } } });
    expect([outer.acted.map(a => a.item), inner!.busy, inner!.acted.length]).toEqual([['A'], true, 0]);
  });

  test('NO-COORD (r1b m3): an item without its board coordinate is refused (no act · ok false)', () => {
    const root = ledger([]);
    const door = { id: 'close', door: 'd', perHourMax: 5, undo: 'u', verify: 'probe:door-ran:close#x' };
    const ran: string[] = [];
    const r = runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'A', why: 'dup' }], now: NOW, port: { run: (_d, i) => { ran.push(i.id); return true; } } });
    expect([ran, r.acted.map(a => [a.ok, a.why])]).toEqual([[], [[false, 'dup · no board coordinate — refused']]]);
  });

  test('CORRUPT (r1 should): a torn act ledger refuses the door (the hourly room is never freed by a parse failure)', () => {
    const root = ledger([]);
    mkdirSync(join(root, 'elan', 'organs', 'tc'), { recursive: true });
    writeFileSync(actsPath(root, 'tc'), '{"kind":"act","door":"close"\n');
    const door = { id: 'close', door: 'd', perHourMax: 5, undo: 'u', verify: 'probe:door-ran:close#x' };
    expect(() => runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'A', why: 'dup', version: '0.4.16' }], now: NOW, port: { run: () => true } })).toThrow();
  });

  test('CAP: past per_hour_max the rest waits (no loss) · the next hour takes it', () => {
    const root = ledger([]);
    const door = { id: 'close', door: 'd', perHourMax: 2, undo: 'u', verify: 'probe:door-ran:close#x' };
    const items: ActItem[] = ['A', 'B', 'C'].map(id => ({ id, why: 'dup', version: '0.4.16' }));
    const port = { run: () => true };
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items, port, now: NOW }).capped).toBe(1);
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items: items.slice(2), port, now: new Date(NOW.getTime() + 10 * 60_000) }).capped).toBe(1);
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items: items.slice(2), port, now: new Date(NOW.getTime() + 61 * 60_000) }).acted.map(a => a.item)).toEqual(['C']);
  });

  test('REFUSE: an act door without a machine verify is left out and named; the next door still loads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'act-auth-')); roots.push(dir);
    const p = join(dir, 'a.yaml');
    writeFileSync(p, "organs:\n  tc:\n    decisions:\n      close: { mode: act, door: d, per_hour_max: 5, undo: reopen, verify: 'no recurrence in 24 h' }\n      rail-now: { mode: act, door: d, per_hour_max: 1, undo: none, verify: 'kpi:x<=0' }\n");
    const read = readActDoors('tc', p);
    expect(read.doors.map(d => d.id)).toEqual(['rail-now']);
    expect(read.leftOut).toMatchObject([{ id: 'close', why: expect.stringContaining('an act door needs door · per_hour_max · undo · a machine verify') }]);
  });

  test('PORT-FAIL: a refusing door = ok false with the reason · does not spend the ok room (another item still acts)', () => {
    const root = ledger([]);
    const door = { id: 'close', door: 'd', perHourMax: 2, undo: 'u', verify: 'probe:door-ran:close#x' };
    const bad = runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'A', why: 'dup', version: '0.4.16' }], now: NOW, port: { run: () => { throw new Error('cell door rc=1'); } } });
    expect(bad.acted.map(a => [a.ok, a.why])).toEqual([[false, 'dup · door failed: cell door rc=1']]);
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'B', why: 'dup', version: '0.4.16' }], now: NOW, port: { run: () => true } }).acted.map(a => a.ok)).toEqual([true]);
  });

  // REFUSAL-MEMORY (12-17 13:1x OP P0): 12-17 02:10–04:10Z the TC mail-drain ran 2,798 acts, all «door refused», the same cells 48×.
  test('REFUSAL-MEMORY: a refused item is not retried within the hour · the reason rides on the row · next hour it is tried again', () => {
    const root = ledger([]);
    const door = { id: 'mail-drain', door: 'd', perHourMax: 10, undo: 'u', verify: 'kpi:tc_mail_cells_yellow<=20' };
    const A = { id: 'TC-MAIL-1', why: 'machine', version: '0.4.16' };
    let calls = 0;
    const refuse = { run: () => { calls += 1; return { ok: false, detail: 'rc=1 ❌ board 0.4.16 is published' }; } };
    const first = runActDoor({ stateRoot: root, organ: 'tc', door, items: [A], port: refuse, now: NOW });
    expect(first.acted.map(a => [a.ok, a.why])).toEqual([[false, 'machine · door refused: rc=1 ❌ board 0.4.16 is published']]);
    const again = runActDoor({ stateRoot: root, organ: 'tc', door, items: [A], port: refuse, now: new Date(NOW.getTime() + 5 * 60_000) });
    expect([again.acted.length, again.remembered, calls]).toEqual([0, 1, 1]);
    // the same id on another board is a different item (its own coordinate)
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ ...A, version: '0.4.18' }], port: { run: () => true }, now: new Date(NOW.getTime() + 6 * 60_000) }).acted.map(a => a.ok)).toEqual([true]);
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items: [A], port: { run: () => true }, now: new Date(NOW.getTime() + 61 * 60_000) }).acted.map(a => a.ok)).toEqual([true]);
  });

  test('REFUSAL-MEMORY (r1 must): the same (id, version) twice in one batch → one port call when the first is refused', () => {
    const root = ledger([]);
    const door = { id: 'mail-drain', door: 'd', perHourMax: 10, undo: 'u', verify: 'kpi:tc_mail_cells_yellow<=20' };
    const A = { id: 'TC-MAIL-1', why: 'machine', version: '0.4.16' };
    let calls = 0;
    const r = runActDoor({ stateRoot: root, organ: 'tc', door, items: [A, A, { ...A }], port: { run: () => { calls += 1; return { ok: false, detail: 'rc=1 no' }; } }, now: NOW });
    expect([calls, r.acted.length, r.remembered]).toEqual([1, 1, 2]);
  });

  test('REFUSAL-MEMORY boundary: remembered at 59 min · tried again at exactly 60 min · a transient failure (throw / timeout) is not remembered', () => {
    const door = { id: 'mail-drain', door: 'd', perHourMax: 10, undo: 'u', verify: 'kpi:tc_mail_cells_yellow<=20' };
    const A = { id: 'TC-MAIL-1', why: 'machine', version: '0.4.16' };
    const at = (min: number) => new Date(NOW.getTime() + min * 60_000);
    const root = ledger([]);
    runActDoor({ stateRoot: root, organ: 'tc', door, items: [A], port: { run: () => false }, now: NOW });
    let calls = 0; const count = { run: () => { calls += 1; return true; } };
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items: [A], port: count, now: at(59) }).remembered).toBe(1);
    expect(calls).toBe(0);
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items: [A], port: count, now: at(60) }).acted.map(a => a.ok)).toEqual([true]);
    const root2 = ledger([]);
    const t = runActDoor({ stateRoot: root2, organ: 'tc', door, items: [A], port: { run: () => ({ ok: false, transient: true, detail: 'rc=SIGTERM' }) }, now: NOW });
    expect([t.acted[0]!.transient, t.acted[0]!.why]).toEqual([true, 'machine · door failed: rc=SIGTERM']);
    expect(runActDoor({ stateRoot: root2, organ: 'tc', door, items: [A], port: { run: () => true }, now: at(5) }).acted.map(a => a.ok)).toEqual([true]);
  });

  test('REFUSAL-BREAKER: a door that refused per_hour_max items this hour stops for the hour (no child spawn storm)', () => {
    const root = ledger([]);
    const door = { id: 'mail-drain', door: 'd', perHourMax: 3, undo: 'u', verify: 'kpi:tc_mail_cells_yellow<=20' };
    const items: ActItem[] = ['A', 'B', 'C', 'D', 'E'].map(id => ({ id, why: 'machine', version: '0.4.16' }));
    let calls = 0;
    const refuse = { run: () => { calls += 1; return false; } };
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items, port: refuse, now: NOW }).acted.length).toBe(3);
    const stopped = runActDoor({ stateRoot: root, organ: 'tc', door, items, port: refuse, now: new Date(NOW.getTime() + 5 * 60_000) });
    expect([stopped.breaker, stopped.acted.length, calls]).toEqual([true, 0, 3]);
    expect(runActDoor({ stateRoot: root, organ: 'tc', door, items, port: refuse, now: new Date(NOW.getTime() + 61 * 60_000) }).breaker).toBeUndefined();
  });

  test('ORGAN-TICK: the TC organ tick closes its machine-mail cells itself (undo file · act rows) · a person cell and a crown relay stay', async () => {
    const root = ledger([
      { id: 'TC-MAIL-11', title: '[LAND-GRAPH mail#11] [land-graph incident] pr-1-tsc' },
      { id: 'TC-MAIL-12', title: '[UX mail#12] 위젯 렌더 계약' },
      { id: 'TC-MAIL-13', title: '[GUARDIAN mail#13] [HQ CPU] other' },
      { id: 'TC-MAIL-14', title: '[GUARDIAN mail#14] TC 슈퍼 엘란 1순위' },
    ]);
    // the originals: 14 carries a crown directive (a person behind a machine id) → its cell stays
    const originals: Record<number, { id: number; from: string; body: string; crownDirective?: string }> = {
      11: { id: 11, from: 'LAND-GRAPH', body: '[land-graph incident] pr-1-tsc' }, 13: { id: 13, from: 'GUARDIAN', body: '[HQ CPU] other' },
      14: { id: 14, from: 'GUARDIAN', body: 'TC 슈퍼 엘란 1순위', crownDirective: 'crown-1217-0300' } };
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => originals[id] ?? null };
    const closed: string[] = [];
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])),
      mail, actPort: { run: (_d, i) => { closed.push(i.id); return true; } } });
    expect(closed).toEqual(['TC-MAIL-11', 'TC-MAIL-13']);
    expect([o.acts?.door, o.acts?.acted, o.acts?.failed, o.acts?.capped, o.acts?.yellowSeen]).toEqual(['mail-drain', 2, 0, 0, 3]);
    expect(JSON.parse(readFileSync(o.acts!.undoFile!, 'utf8')).items).toEqual([{ id: 'TC-MAIL-11', version: '0.4.16' }, { id: 'TC-MAIL-13', version: '0.4.16' }]);
    // acts: false = the dry body (no door runs)
    const dry = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])), actPort: false });
    expect(dry.acts).toBeUndefined();
  });

  test('PAGE (r1b m4): 250 crown-relayed machine-titled cells ahead do not hide the plain machine cell behind them (cap after exclusions)', async () => {
    const cells = [...Array.from({ length: 250 }, (_, i) => ({ id: `TC-MAIL-C${String(i).padStart(3, '0')}`, title: `[GUARDIAN mail#${2000 + i}] relayed` })), { id: 'TC-MAIL-Z', title: '[LAND-GRAPH mail#9] incident' }];
    const root = ledger(cells);
    const closed: string[] = [];
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => (id === 9 ? { id, from: 'LAND-GRAPH', body: 'incident' } : { id, from: 'GUARDIAN', body: 'x', crownDirective: 'crown-1' }) };
    await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])),
      mail, actPort: { run: (_d, i) => { closed.push(i.id); return true; } } });
    expect(closed).toEqual(['TC-MAIL-Z']);
  });

  test('UNDO (r1c m3): one id on two boards ⊕ two door calls → each undo file names exactly its own (id, version) pairs', () => {
    const root = ledger([]);
    const door = { id: 'close', door: 'd', perHourMax: 10, undo: 'u', verify: 'probe:door-ran:close#x' };
    const port = { run: () => true };
    const a = runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'TC-MAIL-9', why: 'x', version: '0.4.16' }], now: NOW, port });
    const b = runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'TC-MAIL-9', why: 'x', version: '0.4.17' }, { id: 'TC-MAIL-8', why: 'x', version: '0.4.17' }], now: NOW, port });
    expect(a.undoFile).not.toBe(b.undoFile);
    expect([JSON.parse(readFileSync(a.undoFile!, 'utf8')).items, JSON.parse(readFileSync(b.undoFile!, 'utf8')).items]).toEqual([
      [{ id: 'TC-MAIL-9', version: '0.4.16' }], [{ id: 'TC-MAIL-9', version: '0.4.17' }, { id: 'TC-MAIL-8', version: '0.4.17' }]]);
  });

  test('CURSOR (r1c m4): the drain continues past a full scan window on the next tick', async () => {
    const cells = [...Array.from({ length: 450 }, (_, i) => ({ id: `TC-MAIL-C${String(i).padStart(3, '0')}`, title: `[GUARDIAN mail#${3000 + i}] relayed` })), { id: 'TC-MAIL-ZZ', title: '[LAND-GRAPH mail#9] incident' }];
    const root = ledger(cells);
    const closed: string[] = [];
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => (id === 9 ? { id, from: 'LAND-GRAPH', body: 'incident' } : { id, from: 'GUARDIAN', body: 'x', crownDirective: 'crown-1' }) };
    const organs = loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
    const wf = writeFileSync; const md = mkdirSync;
    // a cursor already deep in the list (a prior tick stopped at 440) — this tick reaches the machine cell at 450
    md(join(root, 'elan', 'organs', 'tc'), { recursive: true }); wf(join(root, 'elan', 'organs', 'tc', 'mail-drain.cursor'), '440');
    await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs, mail, actPort: { run: (_d, i) => { closed.push(i.id); return true; } } });
    expect(closed).toEqual(['TC-MAIL-ZZ']);
  });

  test('LOCK-2P (r1d): two real processes race the same door — successes ≤ the cap · the loser is busy (OS lock)', async () => {
    const root = ledger([]);
    const child = join(import.meta.dir, 'fixtures', 'act-door-child.ts');
    const items = (p: string) => JSON.stringify(['A', 'B', 'C', 'D'].map(id => ({ id: `${p}${id}`, why: 'dup', version: '0.4.16' })));
    const run = (tag: string) => Bun.spawn([process.execPath, child, 'door', root, tag, '3', items(tag)], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_OFFLOAD_CHILD: '1' } });
    const [a, b] = [run('X'), run('Y')];
    const out = await Promise.all([a, b].map(async p => { await p.exited; return JSON.parse((await new Response(p.stdout).text()).trim()) as { tag: string; ok: string[]; busy: boolean; undo: string | null }; }));
    const total = out.reduce((n, o) => n + o.ok.length, 0);
    expect(total).toBeLessThanOrEqual(3);
    expect(out.filter(o => o.busy).length + out.filter(o => o.ok.length > 0).length).toBe(2);
    // UNDO-2P: each process that acted wrote its own undo naming exactly what it changed (id · version)
    for (const o of out.filter(x => x.undo)) expect(JSON.parse(readFileSync(o.undo!, 'utf8')).items).toEqual(o.ok.map(id => ({ id, version: '0.4.16' })));
  }, 30_000);

  test('UNDO-CONCURRENT (r1d): two processes on two boards of one id, sequenced by the lock → each undo restores exactly its board', async () => {
    const root = ledger([]);
    const child = join(import.meta.dir, 'fixtures', 'act-door-child.ts');
    const one = (tag: string, version: string) => Bun.spawn([process.execPath, child, 'door', root, tag, '5', JSON.stringify([{ id: 'TC-MAIL-9', why: 'x', version }])], { stdout: 'pipe', stderr: 'pipe' });
    const first = await Promise.all([one('P', '0.4.16'), one('Q', '0.4.17')].map(async p => { await p.exited; return JSON.parse((await new Response(p.stdout).text()).trim()) as { tag: string; ok: string[]; busy: boolean; undo: string | null }; }));
    // a busy loser retries once after the winner (the next tick) — then both boards are acted, each with its own undo
    const retried = await Promise.all(first.map(async o => {
      if (!o.busy) return o;
      const p = one(o.tag, o.tag === 'P' ? '0.4.16' : '0.4.17'); await p.exited; return JSON.parse((await new Response(p.stdout).text()).trim()) as typeof o;
    }));
    const undos = retried.map(o => JSON.parse(readFileSync(o.undo!, 'utf8')).items).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
    expect(undos).toEqual([[{ id: 'TC-MAIL-9', version: '0.4.16' }], [{ id: 'TC-MAIL-9', version: '0.4.17' }]]);
  }, 30_000);

  test('BACKLOG-TICK (r1d): a real organ tick — 450 person cells ahead · 130 machine cells behind → exactly the cap (100) close', async () => {
    const cells = [...Array.from({ length: 450 }, (_, i) => ({ id: `TC-MAIL-P${String(i).padStart(3, '0')}`, title: `[BRD mail#${5000 + i}] ask` })),
      ...Array.from({ length: 130 }, (_, i) => ({ id: `TC-MAIL-M${String(i).padStart(3, '0')}`, title: `[LAND-GRAPH mail#${6000 + i}] incident` }))];
    const root = ledger(cells);
    const closed: string[] = [];
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => ({ id, from: 'LAND-GRAPH', body: 'incident' }) };
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: NOW, organs: loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])),
      mail, actPort: { run: (_d, i) => { closed.push(i.id); return true; } } });
    expect([closed.length, closed.every(id => id.startsWith('TC-MAIL-M')), o.acts?.acted]).toEqual([100, true, 100]);
    // r1f should: the cursor stopped right after the 100th machine cell (not the page end 130) — the next hour starts at the 101st even as
    // new yellow cells keep arriving behind
    const rf = readFileSync;
    // (the cursor counts machine-titled cells only — the query skips person cells)
    expect(Number(rf(join(root, 'elan', 'organs', 'tc', 'mail-drain.cursor'), 'utf8'))).toBe(100);
  }, 30_000);

  test('INFLOW (r1f · OP): new machine cells arrive behind every tick — the 250 cells already waiting all close within 3 hourly ticks', async () => {
    const pad = (n: number) => String(n).padStart(4, '0');
    const root = ledger(Array.from({ length: 250 }, (_, i) => ({ id: `TC-MAIL-A${pad(i)}`, title: `[LAND-GRAPH mail#${7000 + i}] incident` })));
    const add = (tick: number) => {   // 50 new machine cells per tick, newer than everything waiting
      const db = new Database(join(root, 'release', 'features.sqlite'));
      db.exec('BEGIN');
      for (let i = 0; i < 50; i++) {
        const id = `TC-MAIL-N${tick}${pad(i)}`;
        db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, `[RUN-DOCTOR mail#${9000 + tick * 100 + i}] stalled`, 'TC', '2026-12-16T00:00:00.000Z']);
        db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [id, '0.4.16', 'yellow', `2026-12-17T0${tick}:00:00.000Z`, 'sim']);
      }
      db.exec('COMMIT'); db.close();
    };
    const organs = loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
    const closed = new Set<string>();
    const mail = { unread: () => [], reply: () => {}, ack: () => {}, get: (id: number) => ({ id, from: 'LAND-GRAPH', body: 'incident' }) };
    for (let t = 0; t < 3; t++) {
      add(t + 1);
      await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(NOW.getTime() + t * 3_600_000 + t), organs, mail,
        actPort: { run: (_d, i) => { closed.add(i.id); return true; } } });   // the stub port leaves the rows yellow — the cursor alone moves on
    }
    const waiting = Array.from({ length: 250 }, (_, i) => `TC-MAIL-A${pad(i)}`);
    expect([waiting.filter(id => !closed.has(id)).length, closed.size]).toEqual([0, 300]);
  }, 60_000);
});
