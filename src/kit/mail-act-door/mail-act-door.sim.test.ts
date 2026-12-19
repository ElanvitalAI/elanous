// GUARDIAN-CAPACITY-DOOR — the resource door (graphs/policies/doors/resource.yaml) on a test-universe MsgStore through the REAL
// own-inbox door (answerOwnInbox) with a fake argv port (synthetic events: OP «게이트 슬롯 2 늘려» · OP «현황» · near the cap ·
// over max_units · a bad argument · a plain question). Host names are neutral (RESOURCE-FACTS: no real host in a test).
// Expectations are independent literals (rule 11).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { answerOwnInbox } from '../../loop-agent/own-inbox.js';
import { agentRightsFor, checkArgv } from '../agent-rights/profile.js';
import { agentDoors, fillStep, loadDoor, matchDoor, parseDoor, runDoor, unitsOf, type DoorPorts, type StepRun } from './index.js';
import { monthSpend, readResBudget } from '../../res-graphs/spend.js';
import { resourceMeasures } from '../liaison/index.js';

const REPO = resolve(import.meta.dir, '../../..');
const root = mkdtempSync(join(tmpdir(), 'mail-act-door-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => new MsgStore(join(root, `u${++n}`, 'msg', 'messages.db'));

type Spend = { estKrw: number; capKrw: number; usdKrw: number } | 'broken';
/** A fake world: the argv the door ran, a spend JSON, and per-command outputs (`requestRc` 3 = the planner's needs-ceo). */
function fakePorts(spend: Spend, cards: Array<{ to: string; body: string }>, requestRc = 0): DoorPorts & { ran: string[][] } {
  const ran: string[][] = [];
  return {
    ran,
    async run(argv): Promise<StepRun> {
      ran.push([...argv]);
      const k = argv.slice(0, 4).join(' ');
      if (k === 'eln res spend --json') return spend === 'broken' ? { status: 'refused', rc: 1, out: '', line: 'rc=1 — no ledger' } : { status: 'done', rc: 0, out: `${JSON.stringify(spend)}\n`, line: 'rc=0' };
      if (k === 'eln res catalog') return { status: 'done', rc: 0, out: 'lan-a   local   64 GB  32 cpu  load 22\ncloud-b cloud   16 GB   4 cpu  not-ready\n', line: 'rc=0' };
      if (k === 'eln res lease list') return { status: 'done', rc: 0, out: 'L-cloud-b-20261201T0536 cloud-b active ttl 390m\n', line: 'rc=0' };
      if (k === 'eln hosts util') return { status: 'done', rc: 0, out: 'lan-a load 0.71 · pregate slots 4/5\n', line: 'rc=0' };
      if (k === 'eln res spend') return { status: 'done', rc: 0, out: '2026-12 추정 ₩5,754 / 상한 ₩3,000,000 (0%)\n', line: 'rc=0' };
      if (k === 'eln res lease request' || k === 'eln res lease ask') {
        return requestRc === 3 ? { status: 'refused', rc: 3, out: 'needs-ceo est $40 > budget $5\n', line: 'run «eln res lease request …» rc=3 — needs-ceo est $40 > budget $5' }
          : { status: 'done', rc: 0, out: 'requested L-cloud-c-20261201T0610 (cloud · $0.67/h)\n', line: 'rc=0' };
      }
      return { status: 'refused', rc: 1, out: '', line: `unknown ${k}` };
    },
    card(to, body) { cards.push({ to, body }); return 900 + cards.length; },
  };
}

const UNDER = { estKrw: 5754, capKrw: 3000000, usdKrw: 1400 };
const doors = [loadDoor('graphs/policies/doors/resource.yaml', REPO)];
const doorFor = (ports: DoorPorts) => async (m: { id: number; from: string; body: string; refs?: readonly string[] | null }) => {
  const match = matchDoor(doors, { refs: m.refs ?? [] });
  if (!match) return null;
  const r = await runDoor(match, { id: m.id, from: m.from, body: m.body, refs: m.refs ?? [] }, ports);
  return { reply: r.reply, refs: r.refs };
};
const pass = (store: MsgStore, ports: DoorPorts, voice?: (id: number) => void) => answerOwnInbox({ address: 'GUARDIAN', store, l0: 'OP', now: new Date(),
  voice: async (m) => { voice?.(Number(m.id)); return { reply: '부하 0.7', refs: [], folded: false }; }, door: doorFor(ports) as never });

describe('GUARDIAN-CAPACITY-DOOR · the declaration', () => {
  test('the resource door parses · the guardian declares it · the budget is 4,200,000 KRW (CEO 12-19 10:2x)', () => {
    const d = doors[0]!;
    expect(d.owner).toBe('GUARDIAN');
    expect(d.slaMin).toBe(5);
    expect(d.intents.map(i => i.id)).toEqual(['mesh-status', 'status', 'gate', 'need', 'release', 'onboard']);
    expect(d.intents.map(i => [i.id, i.maxUnits, i.ttlH])).toEqual([['mesh-status', null, null], ['status', null, null], ['gate', 4, 4], ['need', 1, 4], ['release', null, null], ['onboard', null, null]]);
    expect(agentDoors('guardian', REPO).map(x => x.id)).toEqual(['resource', 'guardian-levers']); // GUARDIAN-ACT-BODY: the lever door rides after it
    expect(readResBudget()).toEqual({ monthlyCapKrw: 4200000, usdKrw: 1400 });
  });

  test('a refused door: no intents · a prefix ref with no arg · a money intent with no max_units', () => {
    expect(parseDoor({ door: { id: 'x', owner: 'A', sla_min: 5, intents: {} } }).errors).toContain('door.intents must name at least one intent');
    expect(parseDoor({ door: { id: 'x', owner: 'A', sla_min: 5, intents: { a: { ref: 'x:', run: [{ label: 'l', argv: ['eln'] }] } } } }).errors).toContain("door.intents.a: a ref ending in ':' needs arg");
    expect(parseDoor({ door: { id: 'x', owner: 'A', sla_min: 5, budget: { spend: ['eln'], field: 'a', cap_field: 'b', fx_field: 'c', unit_usd_per_h: 1, over_to: 'OP' },
      intents: { a: { ref: 'x', budget: true, run: [{ label: 'l', argv: ['eln'] }] } } } }).errors)
      .toContain('door.intents.a: budget: true needs max_units (positive integer) and ttl_h > 0 — the worst-case estimate');
  });

  test('match by ref only (the prose is never read) · gate 3 slots → 2 machines · counts are 1–3 digits · a bad host token is refused', () => {
    expect(matchDoor(doors, { refs: ['res:gate:3'] })?.intent.id).toBe('gate');
    expect(matchDoor(doors, { refs: ['res:gate:'] })).toBe(null);
    expect(matchDoor(doors, { refs: [] })).toBe(null);
    expect(unitsOf(matchDoor(doors, { refs: ['res:gate:200'] })!)).toBe(100);
    expect(unitsOf(matchDoor(doors, { refs: ['res:gate:1000'] })!)).toBe(null);
    expect(unitsOf(matchDoor(doors, { refs: [`res:gate:${'9'.repeat(64)}`] })!)).toBe(null);
    expect(unitsOf(matchDoor(doors, { refs: ['res:gate:0'] })!)).toBe(null);
    const g = matchDoor(doors, { refs: ['res:gate:3'] })!;
    expect(fillStep(g.intent.run[0]!, { id: 7, from: 'op', body: '게이트 슬롯 3 늘려; rm -rf', refs: [] }, g, { room_usd: '2138' }))
      .toEqual(['eln', 'res', 'lease', 'request', '--ram', '16G', '--count', '2', '--ttl', '4h', '--budget', '2138', '--requester', 'OP', '--reason', 'msg:7 op: 게이트 슬롯 3 늘려 rm -rf']);
    const bad = matchDoor(doors, { refs: ['res:release:cloud-b;id'] })!;
    expect(fillStep(bad.intent.run[0]!, { id: 8, from: 'OP', body: '', refs: [] }, bad)).toBe(null);
  });
});

describe('GUARDIAN-CAPACITY-DOOR · sim (test universe msg store · real own-inbox door)', () => {
  test('OP «게이트 슬롯 2 늘려» → worst case checked → lease request with the room as planner budget → one receipt reply, no voice turn', async () => {
    const store = fresh(); const cards: Array<{ to: string; body: string }> = [];
    const ports = fakePorts(UNDER, cards);
    const id = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', refs: ['res:gate:2'], body: '게이트 슬롯 2 늘려' }).id;
    let voiced = 0;
    const rep = await pass(store, ports, () => { voiced += 1; });
    expect(voiced).toBe(0);
    expect(rep.answered).toBe(1);
    expect(ports.ran.map(a => a.slice(0, 4).join(' '))).toEqual(['eln res spend --json', 'eln res lease request']);
    expect(ports.ran[1]!.slice(4, 14)).toEqual(['--ram', '16G', '--count', '1', '--ttl', '4h', '--budget', '2138', '--requester', 'OP']);
    const reply = store.listReplies(id)[0]!;
    expect(reply.from).toBe('GUARDIAN');
    expect(reply.body).toContain('[GUARDIAN · resource 문 · gate] 완료 · 단계 1/1');
    expect(reply.body).toContain('예산 ₩5,754 + 최악 ₩5,600 < ₩3,000,000 · 플래너 상한 $2138');
    expect(reply.body).toContain('requested L-cloud-c-20261201T0610');
    expect(reply.body).toContain(`근거 msg:${id}`);
    expect(cards).toEqual([]);
  });

  test('OP «자원 현황» → four steps → one sheet (hosts · leases · load·slots · month spend)', async () => {
    const store = fresh(); const ports = fakePorts(UNDER, []);
    const id = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'question', refs: ['res:status'], body: '머신 현황?' }).id;
    await pass(store, ports);
    expect(ports.ran.map(a => a.join(' '))).toEqual(['eln res catalog', 'eln res lease list', 'eln hosts util', 'eln res spend']);
    const body = store.listReplies(id)[0]!.body;
    for (const want of ['단계 4/4', '■ 호스트', 'lan-a   local   64 GB', '■ 임대', 'L-cloud-b-20261201T0536 cloud-b active', '■ 부하·슬롯', 'pregate slots 4/5', '■ 월 지출', '₩5,754 / 상한 ₩3,000,000'])
      expect(body).toContain(want);
  });

  test('just under the cap · res:gate:8 (4 machines) → spend + worst case ≥ cap → nothing leased · one OP card', async () => {
    const store = fresh(); const cards: Array<{ to: string; body: string }> = [];
    const ports = fakePorts({ estKrw: 2990000, capKrw: 3000000, usdKrw: 1400 }, cards);
    const id = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', refs: ['res:gate:8'], body: '슬롯 8' }).id;
    await pass(store, ports);
    expect(ports.ran.map(a => a.slice(0, 4).join(' '))).toEqual(['eln res spend --json']);
    expect(cards.map(c => c.to)).toEqual(['OP']);
    expect(store.listReplies(id)[0]!.body).toContain('집행 0 — 이번 달 추정 ₩2,990,000 + 이 요청 최악 ₩22,400 ≥ 상한 ₩3,000,000 · OP 결정 카드 msg:901');
  });

  test('res:gate:200 (100 machines) → over max_units → no spend read, no lease · one OP card', async () => {
    const store = fresh(); const cards: Array<{ to: string; body: string }> = [];
    const ports = fakePorts(UNDER, cards);
    const id = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', refs: ['res:gate:200'], body: '슬롯 200' }).id;
    await pass(store, ports);
    expect(ports.ran).toEqual([]);
    expect(cards.map(c => c.to)).toEqual(['OP']);
    expect(store.listReplies(id)[0]!.body).toContain('집행 0 — 100대 요청 > 한 우편 상한 4대 · OP 결정 카드 msg:901');
  });

  test('res:need → the room is the planner budget · the planner refuses (needs-ceo rc 3) → one OP card, nothing leased', async () => {
    const store = fresh(); const cards: Array<{ to: string; body: string }> = [];
    const ports = fakePorts({ estKrw: 2993000, capKrw: 3000000, usdKrw: 1400 }, cards, 3);
    const id = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', refs: ['res:need'], body: '128GB 머신 둘 8시간' }).id;
    await pass(store, ports);
    expect(ports.ran[1]!.slice(0, 6)).toEqual(['eln', 'res', 'lease', 'ask', '--budget', '5']);
    expect(cards.map(c => c.to)).toEqual(['OP']);
    expect(store.listReplies(id)[0]!.body).toContain('집행 0 — 플래너가 남은 여유 $5 안에서 못 고름(needs-ceo)');
  });

  test('spend unmeasurable → fail closed (no start) · a plain question without a ref goes to the voice', async () => {
    const store = fresh(); const cards: Array<{ to: string; body: string }> = [];
    const ports = fakePorts('broken', cards);
    store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', refs: ['res:need'], body: '128GB 머신 하나 4시간' });
    const q = store.post({ from: 'TC', to: 'GUARDIAN', kind: 'question', body: 'lan-a 왜 느려?' }).id;
    const voiced: number[] = [];
    await pass(store, ports, id => voiced.push(id));
    expect(voiced).toEqual([q]);
    expect(ports.ran.length).toBe(1);
    expect(cards.length).toBe(1);
    expect(cards[0]!.body).toContain('이번 달 지출을 못 쟀다');
  });
});

describe('GUARDIAN-CAPACITY-DOOR · numbers', () => {
  test('month spend: only hours inside the month · a stopped lease ends at stoppedAt · cap and fx from the policy', () => {
    const s = monthSpend([
      { id: 'a', host: 'cloud-c', ttlMin: 60, budgetUsd: null, reason: 'r', requester: 'OP', state: 'stopped', requestedAt: '2026-11-30T23:00:00.000Z', startedAt: '2026-11-30T23:00:00.000Z', stoppedAt: '2026-12-01T02:00:00.000Z', ratePerHourUsd: 1 },
      { id: 'b', host: 'cloud-b', ttlMin: 600, budgetUsd: null, reason: 'r', requester: 'OP', state: 'active', requestedAt: '2026-12-01T04:00:00.000Z', startedAt: '2026-12-01T04:00:00.000Z', ratePerHourUsd: 0.5 },
      { id: 'c', host: 'lan-a', ttlMin: 60, budgetUsd: null, reason: 'r', requester: 'OP', state: 'requested', requestedAt: '2026-12-01T04:00:00.000Z', ratePerHourUsd: 9 },
    ], new Date('2026-12-01T06:00:00.000Z'), { monthlyCapKrw: 3000000, usdKrw: 1400 });
    expect(s).toEqual({ month: '2026-12', estUsd: 3, estKrw: 4200, capKrw: 3000000, usdKrw: 1400, leases: 2, source: 'lease-estimate',
      top: [{ id: 'a', host: 'cloud-c', usd: 2 }, { id: 'b', host: 'cloud-b', usd: 1 }] });
  });

  test('situation resource measures from the guardian snapshots', () => {
    expect(resourceMeasures({ world: [{ kind: 'host', facts: { ratio: 0.29 } }, { kind: 'host', facts: { ratio: 0.71 } }, { kind: 'supervisor', facts: {} }],
      kpi: [{ ok: true }, { ok: false }, { ok: false }] }, { ready: 3 })).toEqual({ resLoadPerCpuMax: 0.71, resSubsBreached: 2, resBurstReady: 3 });
    expect(resourceMeasures(null, null)).toEqual({ resLoadPerCpuMax: null, resSubsBreached: null, resBurstReady: null });
  });
});

describe('GUARDIAN-CAPACITY-DOOR · rights', () => {
  test('every filled door step passes the guardian rights profile (coordinator · allow)', () => {
    const eff = agentRightsFor('guardian', REPO)!;
    const d = doors[0]!;
    const mail = { id: 7, from: 'OP', body: '게이트 슬롯 2 늘려 · 128GB 머신 하나 4시간', refs: [] };
    const verdicts = d.intents.map(i => {
      const match = { door: d, intent: i, arg: i.arg ? (i.per > 1 ? '2' : 'cloud-b') : null };
      return [i.id, ...i.run.map(s => checkArgv(eff.profile, fillStep(s, mail, match, { room_usd: '2138' })!, []).verdict), ...(i.budget ? [checkArgv(eff.profile, d.budget!.spend, []).verdict] : [])].join(':');
    });
    expect(verdicts).toEqual(['mesh-status:allow', 'status:allow:allow:allow:allow', 'gate:allow:allow', 'need:allow:allow', 'release:allow', 'onboard:allow']);
  });
});
