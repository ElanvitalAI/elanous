// COORD-ACT-BODY-COMMON — «자기 위반 → 자기 지렛대» 공용 문 (대표 12-17 15:5x «몸이 없는 조율자 케이스 — 몸을 만들어주세요» ·
// 내부 문서 `TC-SUPER-ELAN` §3 B1 · §4.4). No shadow mode: the shipped runner (selfBreachTick) on a temp universe writes the real
// self ledger · undo files · the tc organ Rx ledger; the shipped tick door (subRxAtDoor) runs it after the TC-row hook.
// Fakes: the levers (counted pulls · a snapshot) · the authority read · the clock · the flow read. Literal expectations (OPS-RULES 11).
//   BASIC      lands 14/h (≥30) → lever A pulled · the undo file (snapshot) exists before the pull · 20 min later lands 22 → verified
//   SETTLE     A settling → B pulled (the next lever) · the shipped table names land-repair-lane for TRAIN-MANAGER
//   CAP        A at per_hour_max 1 → B pulled · B's hour cap spent too → no lever → ONE Rx row TC (succession COS → OP) per hour
//   NO-AUTH    A's authority owned by another actor · B unwired → escalated with both reasons · lever A never pulled
//   REFUSED    A fails → B pulled in the same tick · next tick: A refused this hour, B settling → escalated (A not retried)
//   TORN       a torn self ledger line → incident, act 0 (no pull) · UNMEASURED value null → act 0 · MET → act 0
//   CRASH      an intent row with no result (died mid-pull) → that lever skipped this hour, the next one pulled
//   SHARED     the TC-row hook pulled the same lever 5 min ago (rx-levers log) → settling here too (one door, one window)
//   REVERSE    (#47378 r1 m1) the own-breach door pulled lever A to its per_hour_max → a TC row for A arrives → the TC-row hook holds
//              it (0 pulls · «per_hour_max reached») — one cap over both doors (lever-pulls.ts)
//   DOOR       the shipped tick door: subRxAtDoor → selfBreach summary · self-breach-last.json · one printed line
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRx, rxPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { loadSelfAuthority, loadSelfBreachPolicy, rxLogPulls, selfBreachLogPath, selfBreachTick, type FlowRead, type SelfAuthority, type SelfBreachPolicy, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import { rxDoorLine, subRxAtDoor } from '../../../kit/elan-organ/rx-levers-live.js';
import { leverLogPath, subRxTick, type RxLeverPolicy } from '../../../kit/elan-organ/rx-sub-hook.js';
import { appendRx, rxRow } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-17T06:00:00.000Z'); // 15:00 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const lands = (v: number | null): FlowRead => ({ kpi: 'lands_per_hour', dir: 'at_least', value: v, target: 30 });
const POLICY: SelfBreachPolicy = { actors: { 'TRAIN-MANAGER': { kpi: 'lands_per_hour', escalate: ['TC', 'COS', 'OP'], levers: [
  { lever: 'lever-a', authority: 'dec-a', settleMin: 20 }, { lever: 'lever-b', authority: 'dec-b', settleMin: 20 }] } } };
const AUTH = (o: Partial<Record<string, SelfAuthority | null>> = {}) => (_organ: string, id: string): SelfAuthority | null =>
  (id in o ? o[id]! : { owner: 'TRAIN-MANAGER', perHourMax: 4, undo: `undo ${id}` });

function counter(ok: boolean | (() => boolean), why = 'pulled') {
  const calls: string[] = [];
  const lever: SelfLever = { snapshot: () => ({ before: calls.length }), pull: ({ now }) => { calls.push(now.toISOString()); const r = typeof ok === 'function' ? ok() : ok; return { ok: r, why: r ? why : 'nothing to do' }; } };
  return { lever, calls };
}
function root(ctx: SimWorldScenarioContext, name: string): string { const r = join(ctx.universeRoot, name); mkdirSync(r, { recursive: true }); return r; }
const tcRows = (r: string) => readRx(rxPath(r, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));

function basic(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'basic'); const a = counter(true); const b = counter(true);
  const t1 = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: { 'lever-a': a.lever, 'lever-b': b.lever }, policy: POLICY, authority: AUTH() });
  if (t1.pulled.length !== 1 || t1.pulled[0]!.lever !== 'lever-a' || a.calls.length !== 1 || b.calls.length !== 0) return fail('BASIC: lever A pulled once, B not', t1);
  const undo = t1.pulled[0]!.undo;
  if (!undo || !existsSync(undo)) return fail('BASIC: undo file written', t1);
  const u = JSON.parse(readFileSync(undo, 'utf8')) as { snapshot?: { before?: number }; undo?: string };
  if (u.snapshot?.before !== 0 || u.undo !== 'undo dec-a') return fail('BASIC: the undo holds the snapshot taken BEFORE the pull and the declared undo', u);
  const log = readFileSync(selfBreachLogPath(r, 'TRAIN-MANAGER'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { result: string }).result);
  if (log.join(',') !== 'intent,pulled') return fail('BASIC: intent before pulled', log);
  const t2 = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(20), flow: lands(22), levers: { 'lever-a': a.lever, 'lever-b': b.lever }, policy: POLICY, authority: AUTH() });
  if (t2.verified.length !== 1 || t2.verified[0]!.ok !== true || t2.verified[0]!.lever !== 'lever-a') return fail('BASIC: 14 → 22 after 20 min = verified', t2);
  return null;
}

function settle(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'settle'); const a = counter(true); const b = counter(true);
  const lv = { 'lever-a': a.lever, 'lever-b': b.lever };
  selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: lv, policy: POLICY, authority: AUTH() });
  const t = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(5), flow: lands(14), levers: lv, policy: POLICY, authority: AUTH() });
  if (t.pulled[0]?.lever !== 'lever-b' || !t.skipped.some(s => s.lever === 'lever-a' && /^settling/.test(s.why))) return fail('SETTLE: A settling → B', t);
  const shipped = loadSelfBreachPolicy();
  if (!shipped.actors['TRAIN-MANAGER']?.levers.some(l => l.lever === 'land-repair-lane') || shipped.actors['JUDGE-BUTLER']?.kpi !== 'greens_per_hour') return fail('SETTLE: shipped table', shipped);
  const auth = loadSelfAuthority('tc', 'land-repair');
  if (auth?.owner !== 'TRAIN-MANAGER' || auth.perHourMax !== 10) return fail('SETTLE: shipped authority land-repair owner TRAIN-MANAGER 10/h', auth);
  return null;
}

function cap(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'cap'); const a = counter(true); const b = counter(true);
  const lv = { 'lever-a': a.lever, 'lever-b': b.lever };
  const auth = AUTH({ 'dec-a': { owner: 'TRAIN-MANAGER', perHourMax: 1, undo: 'u' }, 'dec-b': { owner: 'TRAIN-MANAGER', perHourMax: 1, undo: 'u' } });
  const pol: SelfBreachPolicy = { actors: { 'TRAIN-MANAGER': { ...POLICY.actors['TRAIN-MANAGER']!, levers: [{ lever: 'lever-a', authority: 'dec-a', settleMin: 1 }, { lever: 'lever-b', authority: 'dec-b', settleMin: 1 }] } } };
  selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: lv, policy: pol, authority: auth });
  const t2 = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(5), flow: lands(14), levers: lv, policy: pol, authority: auth });
  if (t2.pulled[0]?.lever !== 'lever-b' || !t2.skipped.some(s => s.lever === 'lever-a' && s.why === 'cap 1/h reached')) return fail('CAP: A capped → B', t2);
  const t3 = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(10), flow: lands(14), levers: lv, policy: pol, authority: auth });
  if (t3.pulled.length || t3.escalated?.to !== 'TC' || a.calls.length !== 1 || b.calls.length !== 1) return fail('CAP: both capped → escalated to TC', t3);
  const t4 = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(15), flow: lands(14), levers: lv, policy: pol, authority: auth });
  const rows = tcRows(r).filter(x => x.id === 'tc:self-breach:train-manager:lands_per_hour@2026-12-17T06');
  if (t4.escalated || rows.length !== 1 || rows[0]!.actor !== 'TC' || rows[0]!.succession.join(',') !== 'COS,OP,DIRECTOR' || rows[0]!.verify !== 'lands_per_hour >= 30')
    return fail('CAP: one Rx row per hour · TC → COS → OP · verify on the target in force', { t4, rows });
  return null;
}

function noAuth(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'noauth'); const a = counter(true);
  const t = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: { 'lever-a': a.lever }, policy: POLICY,
    authority: AUTH({ 'dec-a': { owner: 'REVIEW-LOOP', perHourMax: 4, undo: 'u' } }) });
  if (a.calls.length || !t.escalated || !/lever-a: no authority .*owner REVIEW-LOOP/.test(t.escalated.why) || !/lever-b: not wired/.test(t.escalated.why)) return fail('NO-AUTH: escalated with both reasons, A never pulled', t);
  return null;
}

function refused(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'refused'); const a = counter(false); const b = counter(true);
  const lv = { 'lever-a': a.lever, 'lever-b': b.lever };
  const t1 = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: lv, policy: POLICY, authority: AUTH() });
  if (t1.failed[0]?.lever !== 'lever-a' || t1.pulled[0]?.lever !== 'lever-b') return fail('REFUSED: A fails → B in the same tick', t1);
  const t2 = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(10), flow: lands(14), levers: lv, policy: POLICY, authority: AUTH() });
  if (a.calls.length !== 1 || !t2.skipped.some(s => s.lever === 'lever-a' && /^refused this hour/.test(s.why)) || !t2.escalated) return fail('REFUSED: A not retried this hour · escalated', t2);
  return null;
}

function torn(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'torn'); const a = counter(true);
  const p = selfBreachLogPath(r, 'TRAIN-MANAGER'); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, '{"at":"2026-12-17T05:50:00.000Z","result":"pul\n');
  const t = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: { 'lever-a': a.lever }, policy: POLICY, authority: AUTH() });
  if (!t.incident || a.calls.length || t.escalated) return fail('TORN: incident · act 0', t);
  const u = root(ctx, 'unmeasured');
  const t2 = selfBreachTick({ stateRoot: u, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(null), levers: { 'lever-a': a.lever }, policy: POLICY, authority: AUTH() });
  const t3 = selfBreachTick({ stateRoot: u, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(31), levers: { 'lever-a': a.lever }, policy: POLICY, authority: AUTH() });
  if (a.calls.length || t2.escalated || t3.escalated || existsSync(selfBreachLogPath(u, 'TRAIN-MANAGER'))) return fail('UNMEASURED / MET: act 0', { t2, t3 });
  return null;
}

function crash(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'crash'); const a = counter(true); const b = counter(true);
  const p = selfBreachLogPath(r, 'TRAIN-MANAGER'); mkdirSync(join(p, '..'), { recursive: true });
  appendFileSync(p, `${JSON.stringify({ at: at(-5).toISOString(), actor: 'TRAIN-MANAGER', kpi: 'lands_per_hour', result: 'intent', lever: 'lever-a', value: 14, target: 30 })}\n`);
  const t = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: { 'lever-a': a.lever, 'lever-b': b.lever }, policy: POLICY, authority: AUTH() });
  if (a.calls.length || t.pulled[0]?.lever !== 'lever-b' || !t.skipped.some(s => s.lever === 'lever-a' && /died mid-pull/.test(s.why))) return fail('CRASH: A skipped · B pulled', t);
  return null;
}

function shared(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'shared'); const a = counter(true); const b = counter(true);
  const p = leverLogPath(r, 'TRAIN-MANAGER'); mkdirSync(join(p, '..'), { recursive: true });
  appendFileSync(p, `${JSON.stringify({ at: at(-5).toISOString(), rx: 'tc:stage-jam:land:land-queue-jam@x', lever: 'lever-a', result: 'pulled', why: 'TC row' })}\n`);
  const t = selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: { 'lever-a': a.lever, 'lever-b': b.lever }, policy: POLICY, authority: AUTH(), otherPulls: rxLogPulls(r, 'TRAIN-MANAGER') });
  if (a.calls.length || t.pulled[0]?.lever !== 'lever-b') return fail('SHARED: the TC-row pull 5 min ago keeps A settling', t);
  return null;
}

function door(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'door'); const home = join(r, 'loop-agents', 'train-manager'); const a = counter(true);
  const s = subRxAtDoor(r, 'train-manager', home, at(0), () => ({ result: null, why: null }),
    (st, _id, now) => ({ result: selfBreachTick({ stateRoot: st, actor: 'TRAIN-MANAGER', now, flow: lands(14), levers: { 'lever-a': a.lever }, policy: POLICY, authority: AUTH() }), why: null }));
  const sb = s.selfBreach;
  if (!sb || 'error' in sb || sb.pulled[0]?.lever !== 'lever-a') return fail('DOOR: selfBreach summary with the pull', s);
  if (!existsSync(join(home, 'self-breach-last.json'))) return fail('DOOR: self-breach-last.json written', home);
  const line = rxDoorLine(s);
  if (!line.includes('자기 위반 → 행동: lands_per_hour 14/30 · 당김 lever-a')) return fail('DOOR: one printed line', line);
  const err = subRxAtDoor(r, 'train-manager', home, at(1), () => ({ result: null, why: null }), () => { throw new Error('boom'); });
  if (!err.selfBreach || !('error' in err.selfBreach) || !/boom/.test(err.selfBreach.error)) return fail('DOOR: a throwing self hook is fail-open with the reason', err);
  return null;
}

function reverse(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const r = root(ctx, 'reverse'); const a = counter(true); const b = counter(true);
  const auth = AUTH({ 'dec-a': { owner: 'TRAIN-MANAGER', perHourMax: 2, undo: 'u' } });
  const pol: SelfBreachPolicy = { actors: { 'TRAIN-MANAGER': { ...POLICY.actors['TRAIN-MANAGER']!, levers: [{ lever: 'lever-a', authority: 'dec-a', settleMin: 1 }, { lever: 'lever-b', authority: 'dec-b', settleMin: 1 }] } } };
  selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(0), flow: lands(14), levers: { 'lever-a': a.lever, 'lever-b': b.lever }, policy: pol, authority: auth });
  selfBreachTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(2), flow: lands(14), levers: { 'lever-a': a.lever, 'lever-b': b.lever }, policy: pol, authority: auth });
  if (a.calls.length !== 2) return fail('REVERSE: the own door pulled A to its cap 2', a.calls);
  // a TC stage-jam row for TRAIN-MANAGER whose lever is A
  const ledger = loadElanLedgerPolicy();
  const row = rxRow({ id: 'tc:stage-jam:land:land-queue-jam@2026-12-17T06', elan: 'tc', kpi: 'lands_per_hour', symptom: 'land jam', actor: 'TRAIN-MANAGER', door: 'land repair lane',
    due: at(30).toISOString(), verify: 'lands_per_hour >= 30', succession: ['COS'] }, at(3), ledger);
  appendRx(rxPath(r, 'organ', { organ: 'tc' }, ledger), [row], () => ({ organ: 'tc', owner: 'TRAIN-MANAGER' }));
  const rxPol: RxLeverPolicy = { organ: 'tc', families: ['stage-jam'], levers: { 'TRAIN-MANAGER': { 'land-queue-jam': { lever: 'lever-a', authority: 'dec-a' } } } };
  let hookCalls = 0;
  const h = subRxTick({ stateRoot: r, actor: 'TRAIN-MANAGER', now: at(4), organIds: ['tc'], policy: rxPol, authority: (_o, id) => (id === 'dec-a' ? { owner: 'TRAIN-MANAGER', perHourMax: 2 } : null),
    levers: { 'lever-a': () => { hookCalls += 1; return { ok: true, why: 'x' }; } } });
  if (hookCalls !== 0 || h.held.length !== 1 || !/2\/h reached/.test(h.held[0]!.why)) return fail('REVERSE: the TC-row hook holds A — the own door already spent its cap', { hookCalls, h });
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const step of [basic, settle, cap, noAuth, refused, torn, crash, shared, reverse, door]) { const r = step(ctx); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'COORD-ACT-BODY-COMMON', title: '자기 흐름 KPI 위반 → 자기 지렛대(문 계약: undo 먼저 · 시간당 상한 · 기계 verify · 거절 기억) · 쿨다운이면 다음 지렛대 · 없으면 TC → COS → OP', run: scene },
];
