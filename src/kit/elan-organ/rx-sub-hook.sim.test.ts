// TC-RX-SUB-READER — the reader ⊕ the lever table ⊕ the hook (the whole loop on the TC tick = sim-world supervisors/TC-RX-SUB-LOOP).
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../elan-ledger/index.js';
import { COUNCIL_ACTS_KEY, councilExecutes } from '../council-acts/index.js';
import { setOpsValue } from '../ops-values/door.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { prescriptionsPath } from './coordinator-observe.js';
import { owedRx, readRxStrict } from './rx-actor.js';
import { evidenceCells, liveLevers, liveSubRxTick, liveSubRxTickFor, rxDoorLine, subRxAtDoor, supplyAddressOf } from './rx-levers-live.js';
import { loadAuthority, loadRxLeverPolicy, parseRxLeverPolicy, rxCauseOf, subRxTick } from './rx-sub-hook.js';
import { landRepairLaneLever, liveLandRepairPorts } from './rx-levers-bodies.js';

const NOW = new Date('2026-12-17T05:00:00.000Z');
const withRoot = (f: (root: string) => void) => { const root = mkdtempSync(join(tmpdir(), 'rx-sub-hook-')); try { f(root); } finally { rmSync(root, { recursive: true, force: true }); } };
const row = (id: string, actor: string) => rxRow({ id, elan: 'TC', kpi: 'judge_queue_median_wait', symptom: 's', actor, door: 'd', due: new Date(NOW.getTime() + 3_600_000).toISOString(),
  verify: 'judge_queue_median_wait <= 240', succession: ['COS', 'OP'] }, NOW, loadElanLedgerPolicy());

test('the shipped lever table parses · every lever names an authority the same sub owns', () => {
  const p = loadRxLeverPolicy();
  expect(p.families).toEqual(['stage-jam', 'subcoord', 'stage-capacity']);
  expect(p.levers['REVIEW-LOOP']?.['stage-judge']).toEqual({ lever: 'judge-evidence-rerequest', authority: 'judge-rerequest' });
  expect(p.levers['JUDGE-BUTLER']).toBeUndefined(); // an old name resolves to REVIEW-LOOP: a table under it is never read
  for (const [actor, causes] of Object.entries(p.levers)) for (const r of Object.values(causes)) if (r.none === undefined) expect(loadAuthority(p.organ, r.authority)?.owner).toBe(actor); else expect(r.none).toMatch(/ — /u);
  expect(parseRxLeverPolicy({ schema: 'rx-levers@1', organ: 'tc', families: ['stage-jam'], levers: { 'GATE-DESK': { x: { none: 'why', lever: 'l' } } } }).errors.join(' | ')).toContain('none = a reason, alone');
  const steps = Object.entries(p.levers).flatMap(([actor, causes]) => Object.values(causes).flatMap(r => r.lever && r.next ? [[actor, r.next.lever, loadAuthority(p.organ, r.next.authority)?.owner]] : []));
  expect([...new Set(steps.map(s => s.join(' ')))]).toEqual(['REVIEW-LOOP review-queued-refire REVIEW-LOOP', 'GATE-DESK closed-hosts-recheck GATE-DESK']);
  withRoot(root => { for (const [actor, lever] of steps) expect(liveLevers(actor!, root)).toHaveProperty(lever!); });
  const odd = (extra: object, rule: object) => parseRxLeverPolicy({ schema: 'rx-levers@1', no_act_door_to: 'OP', organ: 'tc', families: ['stage-jam'], levers: { A: { x: { lever: 'l', authority: 'a', ...rule } } }, ...extra }).errors;
  expect([odd({}, {}), odd({ stop: { after_fails: 0, rest_min: 60 } }, {}).length, odd({}, { next: { lever: 'l', authority: 'a' } }).length]).toEqual([[], 1, 1]);
  expect(parseRxLeverPolicy({ schema: 'rx-levers@1', organ: 'tc', families: [], levers: { 'judge-butler': { x: {} } } }).errors.join(' | ')).toContain('families');
});

test('row cause: stage-jam → <cause> · subcoord → subcoord-<kind> · other rows are not the hook\'s', () => {
  expect(rxCauseOf('tc:stage-jam:judge:judge-queue-jam@2026-12-17T05:00:00.000Z')).toEqual({ family: 'stage-jam', cause: 'judge-queue-jam' });
  expect(rxCauseOf('tc:subcoord:off-phase:TRAIN-MANAGER@2026-12-17T05:00:00.000Z')).toEqual({ family: 'subcoord', cause: 'subcoord-off-phase' });
  expect(rxCauseOf('tc:TC-OLD@0.4.18@2026-12-16T00:00:00.000Z')).toBeNull();
  // PIPELINE-STAGE-CAPACITY-OWNER: the capacity council rows
  expect(rxCauseOf('tc:conductor:rail-install@2026-12-18T04:05:00.000Z')).toEqual({ family: 'stage-capacity', cause: 'stage-rail-install' });
  expect(rxCauseOf('tc:conductor:rail--install@2026-12-18T04:05:00.000Z')).toBeNull();
  expect(rxCauseOf('tc:stage-capacity:stage:review@2026-12-18T04:05')).toEqual({ family: 'stage-capacity', cause: 'stage-review' });
  expect(rxCauseOf('tc:stage-capacity:organ:REVIEW-LOOP:dead_reviewers@2026-12-18T04:05')).toEqual({ family: 'stage-capacity', cause: 'dead_reviewers' });
  expect(rxCauseOf('tc:stage-capacity:request:resource:pregate@2026-12-18T04:05')).toEqual({ family: 'stage-capacity', cause: 'request-resource' });
});

test('owedRx: only the actor\'s owed rows · a torn ledger is «unreadable», never an empty list', () => withRoot(root => {
  const file = prescriptionsPath(root, 'tc');
  appendRx(file, [row('tc:stage-jam:judge:judge-queue-jam@2026-12-17T05:00:00.000Z', 'JUDGE-BUTLER'), row('tc:stage-jam:land:land-queue-jam@2026-12-17T05:00:00.000Z', 'TRAIN-MANAGER')]);
  expect(owedRx(root, 'judge-butler', ['tc']).rows.map(r => [r.organ, r.id.split('@')[0]])).toEqual([['tc', 'tc:stage-jam:judge:judge-queue-jam']]);
  appendFileSync(file, '{"id":"torn\n');
  const r = owedRx(root, 'JUDGE-BUTLER', ['tc']);
  expect([r.rows.length, r.unreadable.map(u => u.organ)]).toEqual([0, ['tc']]);
  expect(readRxStrict(file).why).toContain('line 3');
}));

test('the per-hour cap of the authority holds the row (owed · not handed up) · the live post lands in THIS root\'s mail store', () => withRoot(root => {
  const home = join(root, 'loop-agents', 'judge-butler'); mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: NOW.toISOString(), queue: [{ cell: 'EV-1', lane: 'evidence', reason: 'missing', why: 'x', since: NOW.toISOString() }] }));
  const cap = loadAuthority('tc', 'judge-rerequest')!.perHourMax!;
  const ids = Array.from({ length: cap + 1 }, (_, i) => `tc:stage-jam:judge:judge-queue-jam@2026-12-17T04:${String(10 + i).padStart(2, '0')}:00.000Z`);
  appendRx(prescriptionsPath(root, 'tc'), ids.map(id => row(id, 'JUDGE-BUTLER')));
  const h = subRxTick({ stateRoot: root, actor: 'JUDGE-BUTLER', now: NOW, levers: liveLevers('JUDGE-BUTLER', root), organIds: ['tc'] });
  expect([h.pulled.length, h.held.length, h.handedUp.length]).toEqual([cap, 1, 0]);
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try { expect(store.listByRecipient('DSP', 0, 50).length).toBe(cap); } finally { store.close(); }
  expect(readRx(prescriptionsPath(root, 'tc')).filter(r => r.status === 'done').length).toBe(cap);
  // each pull logs its intent first, then its result (r1 should: no double pull after a crash) · the held row logs once
  expect(readFileSync(join(root, 'elan', 'rx-levers', 'REVIEW-LOOP.jsonl'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { result: string }).result).filter(x => x !== 'intent').length).toBe(cap + 1);
  expect(dirname(prescriptionsPath(root, 'tc')).startsWith(root)).toBe(true);
}));

test('r1 should: a crash after the lever (pulled logged · row still owed) closes the row without a second pull · a pull that died mid-lever (intent only) is handed up, never re-pulled', () => withRoot(root => {
  const done = 'tc:stage-jam:judge:judge-queue-jam@2026-12-17T04:10:00.000Z';
  const dead = 'tc:stage-jam:judge:judge-queue-jam@2026-12-17T04:20:00.000Z';
  appendRx(prescriptionsPath(root, 'tc'), [row(done, 'JUDGE-BUTLER'), row(dead, 'JUDGE-BUTLER')]);
  const log = join(root, 'elan', 'rx-levers', 'JUDGE-BUTLER.jsonl'); mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, [{ rx: done, lever: 'judge-evidence-rerequest', result: 'intent' }, { rx: done, lever: 'judge-evidence-rerequest', result: 'pulled', why: 'w' }, { rx: dead, lever: 'judge-evidence-rerequest', result: 'intent' }]
    .map(l => JSON.stringify({ at: NOW.toISOString(), ...l })).join('\n') + '\n');
  const calls: string[] = [];
  const h = subRxTick({ stateRoot: root, actor: 'JUDGE-BUTLER', now: NOW, levers: { 'judge-evidence-rerequest': (r) => { calls.push(r.id); return { ok: true, why: 'x' }; } }, organIds: ['tc'] });
  expect(calls).toEqual([]);
  expect(h.pulled.map(p => [p.rx, p.why])).toEqual([[done, 'pulled on an earlier tick']]);
  expect(h.handedUp.map(x => [x.rx, x.to, x.why.includes('died mid-pull')])).toEqual([[dead, 'COS', true]]);
  expect(readRx(prescriptionsPath(root, 'tc')).filter(r => r.id === done).at(-1)?.status).toBe('done');
}));

test('evidence cells: evidence lane only, oldest first', () => {
  expect(evidenceCells([{ cell: 'B', lane: 'evidence', since: '2026-12-17T02:00:00Z' }, { cell: 'S', lane: 'butler', since: '2026-12-16T00:00:00Z' }, { cell: 'A', lane: 'evidence', since: '2026-12-17T01:00:00Z' }]).map(c => c.cell)).toEqual(['A', 'B']);
});

// ── review r1 should-2 · should-3 (#47330) — address from the organ spec · the door step on every door (fail-open) ──────────────

test('should-2: the receipt supplier is the organ\'s supply member (liaison address), never a literal', () => {
  expect(supplyAddressOf('tc')).toBe('DSP');
  expect(supplyAddressOf('no-such-organ')).toBeNull();
});

test('should-3: the door step — a throwing hook never reaches the tick (error summary ⊕ file) · the row of a failed lever stays with its owner and is written · an ungoverned agent writes nothing', () => withRoot(root => {
  const home = (id: string) => join(root, 'loop-agents', id);
  const last = (id: string) => JSON.parse(readFileSync(join(home(id), 'rx-levers-last.json'), 'utf8')) as Record<string, unknown>;
  // (a) the hook throws → the door returns an error summary and the tick goes on
  const thrown = subRxAtDoor(root, 'judge-butler', home('judge-butler'), NOW, () => { throw new Error('ledger lock'); });
  expect(thrown).toEqual({ rxLevers: { error: 'rx hook failed: ledger lock' } });
  expect(last('judge-butler').rxLevers).toEqual({ error: 'rx hook failed: ledger lock' });
  expect(rxDoorLine(thrown)).toBe('  TC 처방 훅 오류: rx hook failed: ledger lock');
  // (b) a governed sub whose lever fails on its own facts (live levers · TRAIN-MANAGER · no land ledger here) → it stays its owner's for the next tick, with the reason
  appendRx(prescriptionsPath(root, 'tc'), [row('tc:stage-jam:land:land-queue-jam@2026-12-17T05:00:00.000Z', 'TRAIN-MANAGER')]);
  const unwired = subRxAtDoor(root, 'train-manager', home('train-manager'), NOW, (s, id, now) => liveSubRxTickFor(s, id, now));
  const r = unwired.rxLevers && 'handedUp' in unwired.rxLevers ? unwired.rxLevers : { handedUp: [], held: [] };
  expect([r.handedUp, r.held.map(h => h.why.includes('lever land-repair-lane failed: nothing for the repair lane'))]).toEqual([[], [true]]);
  expect((last('train-manager').rxLevers as { held: unknown[] }).held.length).toBe(1);
  expect(readRx(prescriptionsPath(root, 'tc'))[0]).toMatchObject({ status: 'open', actor: 'TRAIN-MANAGER' });
  // (c) an agent the table does not govern: nothing to say · no file
  // ORG-SUPPLY-UNDER-TC: dsp is governed now (dsp-reassign) — mail-only actors stay ungoverned
  expect(subRxAtDoor(root, 'admin', home('admin'), NOW)).toEqual({});
  expect(() => readFileSync(join(home('admin'), 'rx-levers-last.json'))).toThrow();
}));

test('stage train repair write failure identifies the actual conflict head in the prescription log', () => withRoot(root => {
  const id = 'tc:stage-capacity:stage:train@2026-12-17T05:00:00.000Z';
  appendRx(prescriptionsPath(root, 'tc'), [row(id, 'TRAIN-MANAGER')]);
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), `${JSON.stringify({ at: NOW.toISOString(), event: 'train.conflict', pr: 901, head: 'a'.repeat(40), why: 'conflict' })}\n`);
  const ports = liveLandRepairPorts(root);
  const result = subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: NOW, organIds: ['tc'], repair: () => 'SIM-REPAIR',
    levers: { 'land-repair-lane': landRepairLaneLever({ ...ports, writeWake: () => { throw new Error('disk unavailable'); } }) } });
  expect(result.held.map(h => h.why).join(' | ')).toContain(`repair wake write failed for #901@${'a'.repeat(40)}`);
  const logged = readFileSync(join(root, 'elan', 'rx-levers', 'TRAIN-MANAGER.jsonl'), 'utf8');
  expect(logged).toContain(`repair wake write failed for #901@${'a'.repeat(40)}`);
  expect(readRx(prescriptionsPath(root, 'tc'))[0]?.status).toBe('open');
}));

test('council-disabled: doorless stage-capacity row is carded once with no_act_door while actionable council row stays untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rx-sub-hook-council-'));
  try {
    await setOpsValue({ key: COUNCIL_ACTS_KEY, value: false, by: 'OP', why: 'CEO 12-23' }, { stateRoot: root });
    expect(councilExecutes(root)).toBe(false);
    const file = prescriptionsPath(root, 'tc');
    const handsId = `tc:stage-capacity:hands@${NOW.toISOString()}`;
    const pregateId = `tc:stage-capacity:stage:pregate@${NOW.toISOString()}`;
    appendRx(file, [row(handsId, 'DSP'), row(pregateId, 'GATE-DESK')]);
    expect(owedRx(root, 'DSP', ['tc']).rows).toEqual([]);
    expect(owedRx(root, 'DSP', ['tc'], { includeCouncil: true }).rows.map(r => r.id)).toEqual([handsId]);
    const dspTick = liveSubRxTick(root, 'DSP', NOW);
    const gateTick = liveSubRxTick(root, 'GATE-DESK', NOW);
    expect(dspTick.why).toBeNull();
    expect(dspTick.result?.carded).toEqual([handsId]);
    expect(gateTick.why).toBeNull();
    expect(gateTick.result?.pulled).toEqual([]);
    expect(gateTick.result?.carded).toBeUndefined();
    const rows = readRx(file);
    expect(rows.find(r => r.id === handsId)).toMatchObject({ status: 'carded', no_act_door: 'no lever for hands in rx-levers.yaml' });
    expect(rows.find(r => r.id === pregateId)?.status).toBe('open');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
