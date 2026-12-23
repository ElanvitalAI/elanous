// COORD-PROBE-30M scenes (대표 12-05 08:43 · 내부 문서 `FEDERATION-HOMEOSTASIS` §6) — the live cycle over fake ports, literal expectations.
// Diagnosis only: every scene checks rows and cards, never an action on a host or agent.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentDump } from '../../loop-agent/v3/loop-dump.js';
import { runLoopDump, type DumpRun } from '../../loop-agent/v3/loop-dump-cli.js';
import { readJsonlSince, type ReadStats } from '../../loop-agent/v3/jsonl-cursor.js';
import { abandonCycle, commitCycle, homeostasisRollupLine, liveCyclePorts, loadHomeostasisPolicy, observeCycle, runHomeostasisCycle, type CyclePorts } from './live.js';
import { infraOf, type InfraSource } from './index.js';
import { readQueue } from '../homeostasis/ledger.js';
import { auditBrain } from '../../ux-sim/sim-world/supervisors/guardian-brain-key-card-false.js';


const policy = loadHomeostasisPolicy();
const T0 = Date.parse('2026-12-05T00:00:00Z');
const at = (min: number): Date => new Date(T0 + min * 60_000);

interface AgentOver { id: string; unread?: number; oldest?: number; liveness?: string; lastTickAgeMin?: number | null; triggers?: number; acted?: number; failed?: number;
  kpiOk?: boolean | null; breached?: boolean; host?: string; voiceFailures?: number | null }
function fakeDump(o: AgentOver): AgentDump {
  const addr = o.id.toUpperCase();
  return {
    v: 1, kind: 'loop', at: '', sinceMin: 60,
    identity: { id: o.id, address: addr, name: o.id, host: o.host ?? 'hq', space: 'OP', l0: 'OP', rank: null, level: 'live', levelBy: 'yaml', liveness: (o.liveness ?? 'alive') as never,
      lastTickAt: null, lastTickAgeMin: o.lastTickAgeMin === undefined ? 5 : o.lastTickAgeMin, cadenceMin: 30, staleAfterMin: 90, refused: null, rightsProfile: null,
      llm: { voiceModel: null, turnsPerHour: null, modelsUsed: [] } },
    triggers: Array.from({ length: o.triggers ?? 1 }, () => ({ fires: [] })) as never,
    timeline: [], counts: { acted: o.acted ?? 3, refused: 0, denied: 0, failed: o.failed ?? 0, deferred: 0, execs: 0, execFailed: 0 },
    lastAction: null, lastTick: null, childRuns: null, scale: null,
    inbox: { unread: o.unread ?? 0, ledgerUnread: o.unread ?? 0, oldestUnreadMin: o.oldest ?? (o.unread ? 10 : null), answered: 0, escalated: 0, unreadRows: [], sent: [], bus: [] },
    kpi: { lines: o.kpiOk === null ? [] : [{ line: 'k', ok: o.kpiOk ?? true }], breached: o.breached ?? false, trend: { first: null, last: null, n: 0, dir: '?' } },
    incidents: [], voice: { turns: 0, windowMin: 60, perHourMax: null, judgeTurns: null, judgeBudgetPerHour: null, failures: o.voiceFailures === undefined ? 0 : o.voiceFailures, tokens: null, latency: null },
    logs: null, blocker: { code: 'none', line: '' } as never, stallSuspect: null, unreadable: [],
  };
}
const host = (id: string, status = 'ok', facts: Record<string, unknown> = { ratio: 0.4 }, meta?: Record<string, unknown>) => ({ kind: 'host', id, status, facts: { ...facts, disk: { freeMb: 90_000 } }, ...(meta ? { meta } : {}) });
const pulse = (now: Date, rows: Array<Record<string, unknown>>): InfraSource => ({ ok: true, at: now.toISOString(), rows: rows as never });

let root = '';
let sent: Array<{ key: string; to: string; body: string; kind: string }> = [];
let keys = new Set<string>();
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'coord-homeo-')); sent = []; keys = new Set(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function ports(agents: () => AgentOver[], infra: () => InfraSource, extra: Partial<CyclePorts> = {}): Partial<CyclePorts> {
  return {
    async dump(): Promise<DumpRun> { return { at: '', dir: null, sinceMin: 60, hosts: [], hostErrors: [], loops: agents().map(fakeDump), seats: [], read: { bytes: 100, full: 0, incremental: 1, ms: 3 } }; },
    liaison: (a) => ({ owner: a === 'GUARDIAN' ? 'OP' : 'OP', slaMin: 30 }),
    fleet: () => ({ landsPerH: 18, target: 20 }),
    overduePromises: () => 0,
    infra,
    post(key, to, body, kind) { if (keys.has(key)) return null; keys.add(key); sent.push({ key, to, body, kind }); return sent.length; },
    async drill(id) { return { md: `# ${id} dump`, dump: fakeDump({ id }) }; },
    ...extra,
  };
}
const cycle = (now: Date, p: Partial<CyclePorts>) => runHomeostasisCycle({ stateRoot: root, now, policy, ports: p });
/** the stable «agent:sign» of an episode id «agent:sign@openedAt» */
const fk = (finding: string): string => finding.replace(/@[^@]*$/, '');
const rawRx = (): Array<{ finding: string; key?: string; state: string; action: string; restorer: string }> => {
  const p = join(root, policy.ledger);
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
};
const rxRows = (): Array<{ finding: string; state: string; action: string; restorer: string }> => rawRx().map(r => ({ ...r, finding: fk(r.finding) }));

describe('COORD-PROBE-30M · federation homeostasis scenes', () => {
  test('DSP unread 5 → 25 in one cycle → responsive warn · one drill · one card to its owner', async () => {
    let dspUnread = 5;
    const p = ports(() => [{ id: 'dsp', unread: dspUnread }, { id: 'guardian' }], () => pulse(at(0), [host('hq')]));
    const r1 = await cycle(at(0), p);
    expect(r1.diagnosis.newFindings.map(f => f.key)).toEqual([]);
    expect(sent.filter(m => m.key.startsWith('homeostasis:card:')).length).toBe(0);
    dspUnread = 25;
    const r2 = await cycle(at(30), { ...p, infra: () => pulse(at(30), [host('hq')]) });
    expect(r2.diagnosis.newFindings.map(f => f.key)).toEqual(['dsp:responsive']);
    expect(r2.diagnosis.newFindings[0]!.why).toBe('미답 25 · 가장 오래 10분(SLA 30분) · 추세 +20');
    expect(r2.drills.length).toBe(1);
    expect(readFileSync(r2.drills[0]!, 'utf8')).toContain('# 깊은 덤프 — DSP · 응답 경고');
    const cards = sent.filter(m => m.key.startsWith('homeostasis:card:'));
    expect(cards.length).toBe(1);
    expect(cards[0]!.to).toBe('OP');
    expect(cards[0]!.body.split('\n')[0]).toBe('[FED-AUDITOR · 항상성 진단] DSP 저하 — 응답 경고: 미답 25 · 가장 오래 10분(SLA 30분) · 추세 +20');
    expect(cards[0]!.body).toContain(`깊은 덤프: ${r2.drills[0]}`);
    expect(rxRows().length).toBe(0);   // a warn is watched, not prescribed
    expect(sent.filter(m => m.to === 'CROWN').length).toBe(0);
  });

  test('a never-ran agent (no trigger) = dead · flagged once over three cycles · one prescription row for GUARDIAN', async () => {
    const p = (n: number) => ports(() => [{ id: 'brd', liveness: 'never', lastTickAgeMin: null, triggers: 0 }], () => pulse(at(n), [host('hq')]));
    const r1 = await cycle(at(0), p(0));
    expect(r1.diagnosis.health[0]!.grade).toBe('dead');
    await cycle(at(30), p(30));
    await cycle(at(60), p(60));
    const cards = sent.filter(m => m.key.startsWith('homeostasis:card:'));
    expect(cards.length).toBe(1);
    expect(cards[0]!.body.split('\n')[0]).toBe('[FED-AUDITOR · 항상성 진단] BRD 죽음 — 살아있음 실패: 틱 기록 없음');
    expect(cards[0]!.body.split('\n')[1]).toBe('같이: 배선 실패 — 등록된 트리거 없음');
    const opened = rxRows().filter(r => r.state === 'open');
    expect(opened.map(r => `${r.finding}→${r.action}@${r.restorer}`).sort()).toEqual(['brd:alive→restart-tick@GUARDIAN', 'brd:wired→re-register-trigger@GUARDIAN']);
  });

  test('grade scenes: stock KPI green ⊕ outcome red ⊕ no action = sick · promise overdue = degraded', async () => {
    const p = ports(() => [{ id: 'brd', kpiOk: true, acted: 0, failed: 0 }, { id: 'tcs', acted: 2 }], () => pulse(at(0), [host('hq')]), {
      fleet: () => ({ landsPerH: 5, target: 20 }),
      overduePromises: (a) => (a === 'TCS' ? 2 : 0),
    });
    const r = await cycle(at(0), p);
    const g = Object.fromEntries(r.diagnosis.health.map(h => [h.id, h.grade]));
    expect(g).toEqual({ brd: 'sick', tcs: 'degraded' });
    expect(r.diagnosis.health.find(h => h.id === 'brd')!.signs.find(s => s.sign === 'honest_kpi')!.why).toBe('KPI 초록 · 착지 5/h(목표 20) · 행동 0');
  });

  test('prescription → GUARDIAN acts → next cycle closes it · an unhealed one past deadline → one OP escalation', async () => {
    let dspTicks = true;
    const agents = () => [{ id: 'dsp', liveness: dspTicks ? 'stalled' : 'alive', lastTickAgeMin: dspTicks ? 200 : 4 }, { id: 'brd', liveness: 'stalled', lastTickAgeMin: 200 }];
    await cycle(at(0), ports(agents, () => pulse(at(0), [host('hq')])));
    expect(rxRows().filter(r => r.state === 'open').map(r => r.finding).sort()).toEqual(['brd:alive', 'dsp:alive']);
    dspTicks = false;   // GUARDIAN restarted dsp's tick (brd untouched)
    const r2 = await cycle(at(40), ports(agents, () => pulse(at(40), [host('hq')])));
    expect(r2.diagnosis.prescriptions.map(p => `${p.state}:${fk(p.finding)}`).sort()).toEqual(['escalated:brd:alive', 'self-healed:dsp:alive']);
    const esc = sent.filter(m => m.key.startsWith('homeostasis:escalate:'));
    expect(esc.length).toBe(1);
    expect(esc[0]!.to).toBe('OP');
    await cycle(at(70), ports(agents, () => pulse(at(70), [host('hq')])));
    expect(sent.filter(m => m.key.startsWith('homeostasis:escalate:')).length).toBe(1);
  });

  test('edge · disk spike mid-cycle → one GUARDIAN card · the coordinator on that host cites it as cause', async () => {
    let full = false;
    const p = (n: number) => ports(() => [{ id: 'guardian', host: 'minih', liveness: full ? 'stalled' : 'alive', lastTickAgeMin: full ? 200 : 5 }],
      () => pulse(at(n), [host('minih', 'ok', { ratio: 0.5 }, full ? { diskHold: { held: true } } : undefined), host('hq')]));
    await cycle(at(0), p(0));
    full = true;
    const r = await cycle(at(30), p(30));
    expect(r.diagnosis.newFindings.map(f => f.key).sort()).toEqual(['guardian:alive', 'host:minih:disk']);
    const alive = r.diagnosis.prescriptions.find(x => fk(x.finding) === 'guardian:alive')!;
    expect(alive.why).toBe('마지막 틱 200분 전(기준 90분) ← minih 디스크 디스크 압박 보류(배치 제외) · 여유 90000MB');
    const disk = sent.filter(m => m.key.includes('host:minih:disk'));
    expect(disk.length).toBe(1);
    expect(disk[0]!.to).toBe('GUARDIAN');
  });

  test('edge · a host flapping reach → one card for the episode, not one per flip (flapping = warn, watched)', async () => {
    let n = 0;
    const states = ['ok', 'unreachable', 'ok', 'unreachable', 'ok', 'unreachable'];
    const run = async (): Promise<void> => { const now = at(n * 30); const s = states[n]!; await cycle(now, ports(() => [{ id: 'dsp' }], () => pulse(now, [host('gcp3', s)]))); n += 1; };
    for (let i = 0; i < states.length; i++) await run();
    const reach = sent.filter(m => m.key.includes('host:gcp3:reach'));
    expect(reach.map(m => m.body.split('\n')[0])).toEqual(['[FED-AUDITOR · 항상성 진단] gcp3 죽음 — 도달 실패: 도달 안 됨 — unreachable']);
  });

  test('edge · a 401 storm across coordinators → ONE storm card to OP (no per-owner flood)', async () => {
    const ids = ['dsp', 'brd', 'cos', 'guardian', 'run-doctor'];
    const r = await cycle(at(0), ports(() => ids.map(id => ({ id, voiceFailures: 6 })), () => pulse(at(0), [host('hq')])));
    expect(r.mail.storms).toBe(1);
    const storm = sent.filter(m => m.key.startsWith('homeostasis:storm:'));
    expect(storm.length).toBe(1);
    expect(storm[0]!.to).toBe('OP');
    expect(storm[0]!.body.startsWith('[FED-AUDITOR · 항상성 폭풍] 두뇌 새 징후 5건 한 주기 — ')).toBe(true);
    expect(sent.filter(m => m.key.startsWith('homeostasis:card:')).length).toBe(0);
  });

  test('edge · missing then corrupt pulse ledger → ONE «측정 불가» card across cycles', async () => {
    const pulsePath = join(root, policy.infra.source);
    mkdirSync(join(pulsePath, '..'), { recursive: true });
    const live = liveCyclePorts(root);
    const p = ports(() => [{ id: 'dsp' }], () => live.infra());
    await cycle(at(0), p);                         // missing
    writeFileSync(pulsePath, '{"at": "2026-12-05T00:2');   // corrupt
    await cycle(at(30), p);
    await cycle(at(60), p);
    const cards = sent.filter(m => m.key.startsWith('homeostasis:card:'));
    expect(cards.length).toBe(1);
    expect(cards[0]!.body.split('\n')[0]).toBe(`[FED-AUDITOR · 항상성 진단] ${policy.infra.source} 아픔 — 원장 실패: 측정 불가 — ${policy.infra.source} 없음`);
  });

  test('edge · a corrupt cycle state → ONE «측정 불가» note ⊕ the real findings still carded this cycle (once · no flood next cycle)', async () => {
    const home = join(root, 'loop-agents', 'fed-auditor', 'homeostasis');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'state.json'), 'not json');
    const ids = ['a1', 'a2', 'a3'];
    await cycle(at(0), ports(() => ids.map(id => ({ id, triggers: 0 })), () => pulse(at(0), [host('hq')])));
    expect(sent.filter(m => m.key.startsWith('homeostasis:card:')).map(m => m.body.split(' ')[4])).toEqual(['A1', 'A2', 'A3']);
    expect(sent.filter(m => m.key.startsWith('homeostasis:state-unmeasurable:')).length).toBe(1);
    await cycle(at(30), ports(() => ids.map(id => ({ id, triggers: 0 })), () => pulse(at(30), [host('hq')])));
    expect(sent.filter(m => m.key.startsWith('homeostasis:card:')).length).toBe(3);
  });

  test('one COS digest per changed cycle · CROWN never carded · hourly rollup line for fed snapshot', async () => {
    const p = (n: number) => ports(() => [{ id: 'dsp', triggers: 0 }, { id: 'cos' }], () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    await cycle(at(20), p(20));   // nothing changed (the prescription is not due yet) → no digest
    const digests = sent.filter(m => m.key.startsWith('homeostasis:digest:'));
    expect(digests.length).toBe(1);
    expect(digests[0]!.to).toBe('COS');
    expect(sent.some(m => m.to === 'CROWN')).toBe(false);
    expect(homeostasisRollupLine(root)).toBe('연방 항상성 67% (건강 2/3) · 조율자 50% (1/2) · 호스트 100% (1/1) · 나쁜 순 DSP 죽음 · 00:00Z');
  });
});

describe('COORD-PROBE-30M · Terra review fixes (one literal scene each)', () => {
  const cardsSent = (): typeof sent => sent.filter(m => m.key.startsWith('homeostasis:card:'));

  test('fix 1 · bounded re-alert: after a corrupt state the anomaly is carded at once, then reminded after renotify_every_min (never silenced)', async () => {
    expect(policy.renotifyEveryMin).toBe(360);
    const home = join(root, 'loop-agents', 'fed-auditor', 'homeostasis');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'state.json'), '{broken');
    const p = (n: number) => ports(() => [{ id: 'brd', triggers: 0 }], () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    expect(cardsSent().map(m => m.body.split('\n')[0])).toEqual(['[FED-AUDITOR · 항상성 진단] BRD 죽음 — 배선 실패: 등록된 트리거 없음']);
    await cycle(at(30), p(30));
    expect(cardsSent().length).toBe(1);
    await cycle(at(360), p(360));
    expect(cardsSent().map(m => m.key.slice(-16))).toEqual(['2026-12-05T00:00', '2026-12-05T06:00']);
  });

  test('fix 1 · a persisting anomaly in a healthy state is reminded once per renotify_every_min, not every cycle', async () => {
    const p = (n: number) => ports(() => [{ id: 'brd', triggers: 0 }], () => pulse(at(n), [host('hq')]));
    for (const n of [0, 30, 60, 90, 360, 390]) await cycle(at(n), p(n));
    expect(cardsSent().map(m => m.key.slice(-16))).toEqual(['2026-12-05T00:00', '2026-12-05T06:00']);
  });

  test('fix 2 · unknown is not healed: a vital that turns unknown or an unreadable infra ledger keeps the prescription open', async () => {
    let tick: number | null = 200; let pulseOk = true;
    const p = (n: number) => ports(() => [{ id: 'dsp', liveness: tick === null ? 'alive' : 'stalled', lastTickAgeMin: tick }],
      () => (pulseOk ? pulse(at(n), [host('minih', 'ok', { ratio: 0.5 }, { diskHold: { held: true } })]) : { ok: false, why: 'pulse 없음' }));
    await cycle(at(0), p(0));
    expect(rxRows().map(r => `${r.state}:${r.finding}`).sort()).toEqual(['open:dsp:alive', 'open:host:minih:disk']);
    tick = null; pulseOk = false;   // alive → unknown («틱 기록 없음» on a live agent) · the pulse ledger unreadable
    const r = await cycle(at(10), p(10));
    expect(r.diagnosis.prescriptions.map(x => `${x.state}:${fk(x.finding)}`)).toEqual(['open:source:loop-agents/guardian/last-pulse.json:ledger']);   // the ledger itself is the only new row
    expect(rxRows().filter(x => x.state === 'verified')).toEqual([]);
    expect(Object.keys(r.diagnosis.state.prescriptions).sort()).toEqual(['dsp:alive', 'host:minih:disk', 'source:loop-agents/guardian/last-pulse.json:ledger']);
    expect(r.diagnosis.cleared).toEqual([]);
  });

  test('fix 3 · a host that is unreachable NOW stays fail even when flapping (flapping is a separate mark)', () => {
    const rs = infraOf(pulse(at(0), [host('gcp3', 'unreachable')]), policy, at(0), { gcp3: [true, false, true, false, true] });
    expect(rs.filter(x => x.cls === 'reach')).toEqual([{ subject: 'gcp3', kind: 'host', cls: 'reach', state: 'fail', why: '도달 안 됨 — unreachable · 흔들림(최근 6주기 도달 바뀜 5회)', flapping: true }]);
    const up = infraOf(pulse(at(0), [host('gcp3', 'ok')]), policy, at(0), { gcp3: [true, false, true, false, true] });
    expect(up.find(x => x.cls === 'reach')).toEqual({ subject: 'gcp3', kind: 'host', cls: 'reach', state: 'warn', why: '도달 · 흔들림(최근 6주기 도달 바뀜 4회)', flapping: true });
  });

  test('fix 4 · findings cut by the card cap are queued: carded (with a deep dump) on the next cycle, not lost', async () => {
    const pol = { ...policy, stormMin: 100 };
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'];
    const p = (n: number) => ports(() => ids.map(id => ({ id, triggers: 0 })), () => pulse(at(n), [host('hq')]));
    await runHomeostasisCycle({ stateRoot: root, now: at(0), policy: pol, ports: p(0) });
    expect(cardsSent().length).toBe(6);
    const r2 = await runHomeostasisCycle({ stateRoot: root, now: at(10), policy: pol, ports: p(10) });
    expect(cardsSent().map(m => m.body.split(' ')[4]).sort()).toEqual(ids.map(i => i.toUpperCase()));
    expect(r2.drills.map(d => d.slice(-6)).sort()).toEqual(['-a7.md', '-a8.md']);
    await runHomeostasisCycle({ stateRoot: root, now: at(20), policy: pol, ports: p(20) });
    expect(cardsSent().length).toBe(8);
  });

  test('fix 5 · send before commit: a failed card retries next cycle · a failed escalation keeps the row open and escalates later', async () => {
    let down = true;
    const flaky = (key: string, to: string, body: string, kind: string): number | null | false => {
      if (down) return false;
      if (keys.has(key)) return null; keys.add(key); sent.push({ key, to, body, kind }); return sent.length;
    };
    const p = (n: number) => ports(() => [{ id: 'dsp', liveness: 'stalled', lastTickAgeMin: 200 }], () => pulse(at(n), [host('hq')]), { post: flaky });
    await cycle(at(0), p(0));
    expect(cardsSent().length).toBe(0);
    down = false;
    await cycle(at(10), p(10));
    expect(cardsSent().map(m => m.body.split('\n')[0])).toEqual(['[FED-AUDITOR · 항상성 진단] DSP 아픔 — 살아있음 실패: 마지막 틱 200분 전(기준 90분)']);
    down = true;
    await cycle(at(40), p(40));   // past the 30-min deadline · the escalation post fails
    expect(rxRows().filter(r => r.state === 'escalated')).toEqual([]);
    down = false;
    await cycle(at(50), p(50));
    expect(sent.filter(m => m.key.startsWith('homeostasis:escalate:')).length).toBe(1);
    expect(rxRows().filter(r => r.state === 'escalated').map(r => r.finding)).toEqual(['dsp:alive']);
  });
});

describe('COORD-PROBE-30M · Terra review round 2 (one literal scene each)', () => {
  test('a stale pulse ledger does not read accounts as ok — the keys prescription stays open', async () => {
    const acct = (status: string) => ({ kind: 'account', id: 'codex-1', status });
    await cycle(at(0), ports(() => [{ id: 'dsp' }], () => pulse(at(0), [host('hq'), acct('expired')])));
    expect(rxRows().map(r => `${r.state}:${r.finding}`)).toEqual(['open:account:account:codex-1:keys']);
    const r = await cycle(at(10), ports(() => [{ id: 'dsp' }], () => pulse(at(-50), [host('hq'), acct('ok')])));   // 60 min old
    expect(rxRows().filter(x => x.state === 'verified')).toEqual([]);
    expect(Object.keys(r.diagnosis.state.prescriptions)).toContain('account:account:codex-1:keys');
    await cycle(at(20), ports(() => [{ id: 'dsp' }], () => pulse(at(20), [host('hq'), acct('ok')])));   // fresh and ok → verified
    expect(rxRows().filter(x => x.state === 'self-healed').map(x => x.finding).sort()).toEqual(['account:account:codex-1:keys', 'source:loop-agents/guardian/last-pulse.json:ledger']);
  });

  test('promises: one unreadable ledger is unknown (not «0 = ok») and keeps the promises prescription open', async () => {
    let overdue: number | null = 2;
    const p = (n: number) => ports(() => [{ id: 'tcs' }], () => pulse(at(n), [host('hq')]), { overduePromises: () => overdue });
    await cycle(at(0), p(0));
    expect(rxRows().map(r => `${r.state}:${r.finding}`)).toEqual(['open:tcs:promises']);
    overdue = null;
    const r = await cycle(at(10), p(10));
    expect(r.diagnosis.health[0]!.signs.find(x => x.sign === 'promises')).toEqual({ sign: 'promises', state: 'unknown', why: '약속 원장 못 읽음 — 기한 지난 약속 ? · 자기가 쥔 사건 0' });
    expect(rxRows().filter(x => x.state === 'verified')).toEqual([]);
  });

  test('one cycle at a time: a second observe while one is pending is refused · a stale lock (crash) is taken over', async () => {
    const live = { observeCycle, commitCycle, abandonCycle };
    const p = ports(() => [{ id: 'dsp' }], () => pulse(at(0), [host('hq')]));
    const first = await live.observeCycle({ stateRoot: root, now: at(0), policy, ports: p });
    let busy = '';
    try { await live.observeCycle({ stateRoot: root, now: at(0), policy, ports: p }); } catch (e) { busy = (e as Error).constructor.name; }
    expect(busy).toBe('CycleBusyError');
    await live.commitCycle(first);
    const second = await live.observeCycle({ stateRoot: root, now: at(1), policy, ports: p });
    live.abandonCycle(second);
    const lock = join(root, 'loop-agents', 'fed-auditor', 'homeostasis', 'cycle.lock');
    writeFileSync(lock, JSON.stringify({ pid: 1, at: at(0).toISOString() }));   // a crashed cycle 30 min ago (lock_stale_min 20)
    const third = await live.observeCycle({ stateRoot: root, now: at(30), policy, ports: p });
    await live.commitCycle(third);
    expect(existsSync(lock)).toBe(false);
  });

  test('a recovery-only cycle (a warn clears, no prescription) still sends the COS digest', async () => {
    let oldest = 40;
    const p = (n: number) => ports(() => [{ id: 'dsp', unread: 2, oldest }], () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    oldest = 5;
    const r = await cycle(at(10), p(10));
    expect(r.diagnosis.cleared).toEqual(['dsp:responsive']);
    const digests = sent.filter(m => m.key.startsWith('homeostasis:digest:'));
    expect(digests.length).toBe(2);
    expect(digests[1]!.body.split('\n')[1]).toBe('새 징후 0 · 나빠짐 0 · 회복 1 — dsp:responsive');
  });
});

describe('COORD-PROBE-30M · Terra review round 3 (one literal scene each)', () => {
  test('an escalated prescription that heals is recorded verified for GUARDIAN (not just dropped)', async () => {
    let stalled = true;
    const p = (n: number) => ports(() => [{ id: 'dsp', liveness: stalled ? 'stalled' : 'alive', lastTickAgeMin: stalled ? 200 : 4 }], () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    await cycle(at(40), p(40));
    stalled = false;
    const r = await cycle(at(50), p(50));
    expect(rxRows().map(x => `${x.state}:${x.finding}`)).toEqual(['open:dsp:alive', 'escalated:dsp:alive', 'self-healed:dsp:alive']);
    expect(r.diagnosis.state.prescriptions).toEqual({});
  });

  test('the federation share is one number over coordinators ⊕ hosts', async () => {
    const r = await cycle(at(0), ports(() => [{ id: 'dsp', triggers: 0 }, { id: 'cos' }], () => pulse(at(0), [host('hq'), host('gcp3', 'unreachable')])));
    expect(r.diagnosis.federation.share).toBe(0.5);
    expect(r.line).toBe('연방 항상성 50% (건강 2/4) · 조율자 50% (1/2) · 호스트 50% (1/2) · 나쁜 순 DSP 죽음 · gcp3 죽음 · 00:00Z');
  });

  test('a stale pulse adds nothing to the reach history (old rows never feed flapping)', async () => {
    await cycle(at(0), ports(() => [{ id: 'dsp' }], () => pulse(at(0), [host('gcp3')])));
    const r = await cycle(at(30), ports(() => [{ id: 'dsp' }], () => pulse(at(-30), [host('gcp3', 'unreachable')])));
    expect(r.diagnosis.state.reach).toEqual({ gcp3: [true] });
  });

  test('loop dump: no row cap on the cursor (old scope kept) · a no-write run saves no cursor', async () => {
    const state = mkdtempSync(join(tmpdir(), 'coord-dump-'));
    try {
      const now = Date.now();
      const jdir = join(state, 'loop-agents', 'judge-butler', 'journal'); mkdirSync(jdir, { recursive: true });
      const day = new Date(now).toISOString().slice(0, 10);
      const rows = (n: number, from: number) => Array.from({ length: n }, (_, i) => `${JSON.stringify({ at: new Date(now - 600_000 + from + i).toISOString(), status: 'acted', action: 'a', target: 't' })}\n`).join('');
      writeFileSync(join(jdir, `${day}.jsonl`), rows(5000, 0));
      const opts = { agent: 'judge-butler', logs: false, seats: false, since: '120m', stateRoot: state };
      const a = await runLoopDump({ ...opts, write: false });
      expect(a.loops[0]!.counts.acted).toBe(5000);
      expect(existsSync(join(state, 'loop-dumps', '.cursor'))).toBe(false);
      const out = join(state, 'out');
      await runLoopDump({ ...opts, write: true, out });
      expect(existsSync(join(state, 'loop-dumps', '.cursor', 'judge-butler.json'))).toBe(true);
      appendFileSync(join(jdir, `${day}.jsonl`), rows(10, 5000));
      const c = await runLoopDump({ ...opts, write: true, out });
      expect(c.loops[0]!.counts.acted).toBe(5010);
      expect(c.read.incremental).toBeGreaterThan(0);
    } finally { rmSync(state, { recursive: true, force: true }); }
  });
});

describe('COORD-PROBE-30M · Terra review round 4 (one literal scene each)', () => {
  test('reach is read only from a known status — «unknown» / empty is not measured (no load · disk · history)', async () => {
    const rs = infraOf(pulse(at(0), [host('h1', 'unknown'), host('h2', '')]), policy, at(0), {});
    expect(rs.filter(x => x.kind === 'host')).toEqual([
      { subject: 'h1', kind: 'host', cls: 'reach', state: 'unknown', why: '도달 모름 — 상태 «unknown»' },
      { subject: 'h2', kind: 'host', cls: 'reach', state: 'unknown', why: '도달 모름 — 상태 «빈 값»' }]);
    const r = await cycle(at(0), ports(() => [{ id: 'dsp' }], () => pulse(at(0), [host('h1', 'unknown')])));
    expect(r.diagnosis.state.reach).toEqual({});
    expect(r.diagnosis.federation.hostsGraded).toBe(0);
  });

  test('a prescription past its deadline that cannot be measured goes to OP once, saying so', async () => {
    let seen = true;
    const p = (n: number) => ports(() => (seen ? [{ id: 'dsp', liveness: 'stalled', lastTickAgeMin: 200 }] : [{ id: 'cos' }]), () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    seen = false;
    await cycle(at(40), p(40));
    await cycle(at(70), p(70));
    const esc = rxRows().filter(x => x.state === 'escalated') as Array<{ finding: string; verifyWhy?: string }>;
    expect(esc.map(x => `${x.finding} ${x.verifyWhy}`)).toEqual(['dsp:alive 기한 지남 · 검증 불가(미측정 — 대상 관측 없음) · 수호자 소비 기록 없음']);
    expect(sent.filter(m => m.key.startsWith('homeostasis:escalate:')).length).toBe(1);
  });

  test('the cycle lock: a lock taken over by another cycle is not released by the old owner · a crashed takeover guard is cleared', async () => {
    const p = ports(() => [{ id: 'dsp' }], () => pulse(at(0), [host('hq')]));
    const lock = join(root, 'loop-agents', 'fed-auditor', 'homeostasis', 'cycle.lock');
    const first = await observeCycle({ stateRoot: root, now: at(0), policy, ports: p });
    writeFileSync(lock, JSON.stringify({ pid: 2, at: at(0).toISOString(), token: 'someone-else' }));   // taken over while we were stale
    let lost = '';
    try { await commitCycle(first); } catch (e) { lost = (e as Error).constructor.name; }
    expect(lost).toBe('CycleBusyError');   // the late, taken-over cycle writes nothing
    expect(existsSync(join(root, 'loop-agents', 'fed-auditor', 'homeostasis', 'state.json'))).toBe(false);
    expect(JSON.parse(readFileSync(lock, 'utf8')).token).toBe('someone-else');
    writeFileSync(lock, JSON.stringify({ pid: 2, at: at(0).toISOString(), token: 'crashed' }));
    writeFileSync(`${lock}.takeover`, '');
    utimesSync(`${lock}.takeover`, new Date(T0 - 3600_000), new Date(T0 - 3600_000));
    const again = await observeCycle({ stateRoot: root, now: at(30), policy, ports: p });
    abandonCycle(again);
    expect([existsSync(lock), existsSync(`${lock}.takeover`)]).toEqual([false, false]);
  });

  test('a probe of a state root cards into the message store of THAT root (never the live recipients)', () => {
    const post = liveCyclePorts(root).post('homeostasis:test:1', 'OP', 'isolation', 'info');
    expect(typeof post).toBe('number');
    expect(existsSync(join(root, 'msg', 'messages.db'))).toBe(true);
  });

  test('the live infra port reads the source of the SELECTED policy (diagnosis.table), not the default table', () => {
    const pol = { ...policy, infra: { ...policy.infra, source: 'custom/pulse.json' } };
    expect(liveCyclePorts(root, undefined, pol).infra()).toEqual({ ok: false, why: 'custom/pulse.json 없음' });
  });
});

describe('COORD-PROBE-30M · Terra review round 5 (one literal scene each)', () => {
  test('keys: an account that turns «unknown» is not measured — the 401 prescription stays open', async () => {
    const acct = (status: string) => ({ kind: 'account', id: 'codex-1', status });
    await cycle(at(0), ports(() => [{ id: 'dsp' }], () => pulse(at(0), [host('hq'), acct('401')])));
    const r = await cycle(at(10), ports(() => [{ id: 'dsp' }], () => pulse(at(10), [host('hq'), acct('unknown')])));
    expect(rxRows().filter(x => x.state === 'verified')).toEqual([]);
    expect(Object.keys(r.diagnosis.state.prescriptions)).toEqual(['account:account:codex-1:keys']);
  });

  test('a COS digest whose send failed is sent again next cycle even when nothing changes', async () => {
    let down = true;
    const flaky = (key: string, to: string, body: string, kind: string): number | null | false => {
      if (down && key.startsWith('homeostasis:digest:')) return false;
      if (keys.has(key)) return null; keys.add(key); sent.push({ key, to, body, kind }); return sent.length;
    };
    const p = (n: number) => ports(() => [{ id: 'brd', triggers: 0 }], () => pulse(at(n), [host('hq')]), { post: flaky });
    await cycle(at(0), p(0));
    expect(sent.filter(m => m.key.startsWith('homeostasis:digest:')).length).toBe(0);
    down = false;
    await cycle(at(10), p(10));   // nothing new this cycle — the kept digest goes out
    const dg = sent.filter(m => m.key.startsWith('homeostasis:digest:'));
    expect(dg.length).toBe(1);
    expect(dg[0]!.body.split('\n')[1]).toBe('새 징후 1 — BRD 배선 · 나빠짐 0 · 회복 0');
    await cycle(at(20), p(20));
    expect(sent.filter(m => m.key.startsWith('homeostasis:digest:')).length).toBe(1);
  });
});

describe('COORD-PROBE-30M · verify reads GUARDIAN consumption (#42826 ⊕ #42836 prescriptions-consumed.jsonl)', () => {
  // the real consumer row (src/kit/homeostasis/live.ts consume · #42836): { finding, host, agent, action, executed, by, trail, at, before?, after? }
  const consumedRow = (finding: string, executed: boolean, trail: string[], atIso: string, extra: Record<string, unknown> = {}) =>
    `${JSON.stringify({ finding, host: 'hq', agent: finding.split(':')[0], action: 'restart-tick', executed, by: 'GUARDIAN', trail, at: atIso, ...extra })}\n`;
  const consumedFile = () => { const f = join(root, policy.consumed); mkdirSync(join(f, '..'), { recursive: true }); return f; };

  test('the prescription id is the episode id «agent:sign@openedAt» (one GUARDIAN queue id per episode) — the state key stays «agent:sign»', async () => {
    await cycle(at(0), ports(() => [{ id: 'dsp', liveness: 'stalled', lastTickAgeMin: 200 }], () => pulse(at(0), [host('hq')])));
    expect(rawRx().map(r => `${r.finding}|${r.key}`)).toEqual([`dsp:alive@${at(0).toISOString()}|dsp:alive`]);
  });

  test('executed → verified carries who executed, the trail and the before/after receipt · unsupported → escalated now (re-route)', async () => {
    let dspTicks = false;
    const p = (n: number) => ports(() => [{ id: 'dsp', liveness: dspTicks ? 'alive' : 'stalled', lastTickAgeMin: dspTicks ? 4 : 200 }, { id: 'brd', triggers: 0 }], () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    const f = consumedFile();
    writeFileSync(f, consumedRow(`dsp:alive@${at(0).toISOString()}`, true, ['agent.retick dsp', 'ok'], at(5).toISOString(), { before: 'tick late 200m', after: 'tick ok 1m' })
      + consumedRow(`brd:wired@${at(0).toISOString()}`, false, ['unsupported re-register-trigger/wired'], at(5).toISOString()));
    dspTicks = true;
    const r = await cycle(at(10), p(10));   // before the 30-min deadline
    expect(r.diagnosis.prescriptions.map(x => ({ finding: fk(x.finding), state: x.state, verifyWhy: x.verifyWhy, consumed: x.consumed }))).toEqual([
      { finding: 'dsp:alive', state: 'verified', verifyWhy: '징후 정상 · 수호자 집행: GUARDIAN agent.retick dsp → ok · 재측정 tick late 200m → tick ok 1m',
        consumed: { executed: true, by: 'GUARDIAN', trail: ['agent.retick dsp', 'ok'], at: at(5).toISOString(), before: 'tick late 200m', after: 'tick ok 1m' } },
      { finding: 'brd:wired', state: 'escalated', verifyWhy: '수호자 집행 불가 — GUARDIAN unsupported re-register-trigger/wired · 다른 주인 필요',
        consumed: { executed: false, by: 'GUARDIAN', trail: ['unsupported re-register-trigger/wired'], at: at(5).toISOString() } },
    ]);
    const esc = sent.filter(m => m.key.startsWith('homeostasis:escalate:'));
    expect(esc.map(m => m.to)).toEqual(['OP']);
    // a re-route before the deadline is not called overdue — card title and digest count say «재배정»
    expect(esc[0]!.body.startsWith('[FED-AUDITOR · 처방 재배정(수호자 집행 불가)] BRD wired')).toBe(true);
    const digest = sent.filter(m => m.key.startsWith('homeostasis:digest:')).at(-1)!;
    expect(digest.body.split('\n')[2]!.startsWith('처방(수호자 원장) 새로 0 · 검증 닫힘 1 · Self-healed 0 · 기한 넘김 0 · 재배정 1 ·')).toBe(true);
    // the re-routed row heals next cycle (still before its deadline) → «재배정 뒤 회복», never «기한 넘긴 뒤»
    const r3 = await cycle(at(15), ports(() => [{ id: 'dsp', liveness: 'alive', lastTickAgeMin: 4 }, { id: 'brd' }], () => pulse(at(15), [host('hq')])));
    expect(r3.diagnosis.prescriptions.map(x => `${x.state}:${fk(x.finding)} ${x.verifyWhy}`)).toEqual(['self-healed:brd:wired 재배정 뒤 회복 · 수호자 집행 불가: GUARDIAN unsupported re-register-trigger/wired']);
  });

  test('a terminated host resolves its hold-out prescription instead of escalating a no-target receipt', async () => {
    const p = (n: number, status: string) => ports(() => [], () => pulse(at(n), [host('spot1', status)]));
    await cycle(at(0), p(0, 'unreachable'));
    const finding = rawRx().find(r => fk(r.finding) === 'host:spot1:reach')?.finding;
    expect(finding).toBeDefined();
    writeFileSync(consumedFile(), `${JSON.stringify({ finding, host: 'spot1', agent: '', action: 'hold-out-of-placement', executed: false, by: 'GUARDIAN', trail: ['no-target'], at: at(5).toISOString() })}\n`);
    const r = await cycle(at(10), p(10, 'terminated'));
    expect(r.diagnosis.prescriptions.map(x => ({ state: x.state, why: x.verifyWhy }))).toEqual([{ state: 'resolved', why: 'retired: host observation' }]);
    expect(r.diagnosis.state.prescriptions).toEqual({});
    expect(sent.filter(m => m.key.startsWith('homeostasis:escalate:'))).toHaveLength(0);
  });

  test('the NEWEST row speaks: executed:true then a later executed:false (a failed sub-run) = not healed → re-assigned now', async () => {
    const p = (n: number) => ports(() => [{ id: 'dsp', liveness: 'stalled', lastTickAgeMin: 200 + n }], () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    const id = `dsp:alive@${at(0).toISOString()}`;
    writeFileSync(consumedFile(), consumedRow(id, true, ['agent.retick dsp', 'ok'], at(3).toISOString())
      + consumedRow(id, false, ['agent.retick dsp', 'failed retick'], at(6).toISOString(), { before: 'tick late 203m', after: 'tick late 206m' }));
    const r = await cycle(at(10), p(10));
    expect(r.diagnosis.prescriptions.map(x => `${x.state}:${fk(x.finding)} ${x.verifyWhy}`)).toEqual([
      'escalated:dsp:alive 수호자 집행 불가 — GUARDIAN agent.retick dsp → failed retick · 재측정 tick late 203m → tick late 206m · 다른 주인 필요',
    ]);
  });

  test('a cycle that sees only an OLDER episode\'s rows ignores them — the new episode stays open (no false verify · no false escalate)', async () => {
    let stalled = true;
    const p = (n: number) => ports(() => [{ id: 'dsp', liveness: stalled ? 'stalled' : 'alive', lastTickAgeMin: stalled ? 200 : 4 }], () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));                    // episode 1 opens
    stalled = false; await cycle(at(10), p(10));  // healed by measure → verified · closed
    stalled = true; await cycle(at(20), p(20));   // episode 2 opens — a NEW id
    const ids = rawRx().filter(r => r.state === 'open').map(r => r.finding);
    expect(ids).toEqual([`dsp:alive@${at(0).toISOString()}`, `dsp:alive@${at(20).toISOString()}`]);
    // GUARDIAN's rows for episode 1 only: an executed:false for the old id, and a legacy bare-id row written before episode 2 opened
    writeFileSync(consumedFile(), consumedRow(ids[0]!, false, ['unsupported'], at(5).toISOString()) + consumedRow('dsp:alive', false, ['legacy'], at(15).toISOString()));
    const r = await cycle(at(30), p(30));        // before episode 2's deadline (30 min)
    expect(r.diagnosis.prescriptions).toEqual([]);   // nothing changed state
    expect(Object.keys(r.diagnosis.state.prescriptions)).toEqual(['dsp:alive']);
    expect(r.diagnosis.state.prescriptions['dsp:alive']!.finding).toBe(ids[1]);
  });
  test('the consumed port tells «no record» from «do not know»: missing = complete empty · longer than the tail = incomplete · malformed = null', () => {
    const pol = { ...policy, consumedTailBytes: 200 };
    expect(liveCyclePorts(root, undefined, pol).consumed()).toEqual({ rows: [], complete: true });
    const f = consumedFile();
    writeFileSync(f, consumedRow('old:alive@2026-12-04T00:00:00.000Z', true, ['x'.repeat(150)], '2026-12-04T00:05:00.000Z') + consumedRow('dsp:alive@2026-12-05T00:00:00.000Z', true, ['ok'], '2026-12-05T00:05:00.000Z'));
    expect(liveCyclePorts(root, undefined, pol).consumed()).toEqual({ rows: [{ finding: 'dsp:alive@2026-12-05T00:00:00.000Z', executed: true, by: 'GUARDIAN', trail: ['ok'], at: '2026-12-05T00:05:00.000Z' }], complete: false });
    writeFileSync(f, consumedRow('dsp:alive@2026-12-05T00:00:00.000Z', true, ['ok'], '2026-12-05T00:05:00.000Z') + `${JSON.stringify({ finding: 'brd:wired@2026-12-05T00:00:00.000Z', executed: 'yes', at: 'later' })}\n`
      + `${JSON.stringify({ finding: 'cos:alive@2026-12-05T00:00:00.000Z', executed: true, at: '2026-12-05T00:06:00.000Z' })}\n`);   // no by · no trail
    expect(liveCyclePorts(root, undefined, { ...policy }).consumed()).toEqual({ rows: [{ finding: 'dsp:alive@2026-12-05T00:00:00.000Z', executed: true, by: 'GUARDIAN', trail: ['ok'], at: '2026-12-05T00:05:00.000Z' }], complete: false });   // a row without the contract fields = not complete
    appendFileSync(f, '{"finding": "dsp:al\n');
    expect(liveCyclePorts(root, undefined, { ...policy }).consumed()).toBeNull();
  });

  test('an unreadable consumed ledger never claims «no record» — the overdue escalation says it does not know', async () => {
    let seen = true;
    const p = (n: number) => ports(() => (seen ? [{ id: 'dsp', liveness: 'stalled', lastTickAgeMin: 200 }] : [{ id: 'cos' }]), () => pulse(at(n), [host('hq')]));
    await cycle(at(0), p(0));
    writeFileSync(consumedFile(), 'not json\n');
    seen = false;
    await cycle(at(40), p(40));
    const esc = rxRows().filter(x => x.state === 'escalated') as Array<{ finding: string; verifyWhy?: string }>;
    expect(esc.map(x => `${x.finding} ${x.verifyWhy}`)).toEqual(['dsp:alive 기한 지남 · 검증 불가(미측정 — 대상 관측 없음) · 수호자 소비 기록 모름(원장 못 읽음 · 읽은 범위 밖)']);
  });
});

describe('COORD-PROBE-30M · light budget (incremental cursor over a large cases file)', () => {
  test('a 20 MB cases file: first read is the tail window · the second reads only the appended bytes · within the budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coord-cursor-'));
    try {
      const path = join(dir, 'cases.jsonl');
      const row = (i: number, t: number) => `${JSON.stringify({ at: new Date(t).toISOString(), kind: 'acted', subject: `s${i}`, why: 'x'.repeat(180) })}\n`;
      const old = Array.from({ length: 80_000 }, (_, i) => row(i, T0 - 3 * 3600_000 + i)).join('');
      writeFileSync(path, old);
      const cur = { v: 1 as const, files: {} };
      const tail = 2_000_000;
      const s1: ReadStats = { bytes: 0, full: 0, incremental: 0 };
      const t1 = performance.now();
      readJsonlSince(path, cur, T0 - 3600_000, tail, s1, 4000);
      const ms1 = performance.now() - t1;
      expect(s1.full).toBe(1);
      expect(s1.bytes).toBe(tail);
      const added = Array.from({ length: 10 }, (_, i) => row(90_000 + i, T0 + i)).join('');
      appendFileSync(path, added);
      const s2: ReadStats = { bytes: 0, full: 0, incremental: 0 };
      const t2 = performance.now();
      const rows = readJsonlSince<{ subject: string }>(path, cur, T0 - 3600_000, tail, s2, 4000);
      const ms2 = performance.now() - t2;
      expect(s2).toEqual({ bytes: Buffer.byteLength(added), full: 0, incremental: 1 });
      expect(rows.slice(-1)[0]!.subject).toBe('s90009');
      expect(ms1 + ms2).toBeLessThan(policy.lightBudgetMs);
      expect(s1.bytes + s2.bytes).toBeLessThan(policy.lightBudgetReadBytes);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

test('a registered retired host closes its placement hold without re-routing a failed consumption', async () => {
  const id = 'spot-retired';
  const first = await cycle(at(0), ports(() => [], () => pulse(at(0), [host(id, 'unreachable')])));
  const finding = first.diagnosis.prescriptions[0]!.finding;
  const next = await cycle(at(120), ports(() => [], () => pulse(at(120), []), {
    retiredHosts: () => new Set([id]),
    consumed: () => ({ complete: true, rows: [{ finding, executed: false, by: 'GUARDIAN', trail: ['no-target'], at: at(30).toISOString() }] }),
  }));
  expect(next.diagnosis.prescriptions.map(r => [r.finding, r.state, r.verifyWhy])).toEqual([[finding, 'resolved', 'retired: host registry']]);
  expect(next.mail.escalations).toBe(0);
  expect(next.diagnosis.state.prescriptions).toEqual({});
  expect(next.diagnosis.state.open[`host:${id}:reach`]).toBeUndefined();

  // Once restored to service, the same unreachable host is a fresh episode.
  const restored = await cycle(at(150), ports(() => [], () => pulse(at(150), [host(id, 'unreachable')]), {
    retiredHosts: () => new Set(),
  }));
  expect(restored.diagnosis.newFindings.map(f => f.key)).toContain(`host:${id}:reach`);
  expect(restored.diagnosis.prescriptions.filter(r => r.state === 'open').map(r => r.finding)).toHaveLength(1);
  expect(restored.diagnosis.prescriptions.find(r => r.state === 'open')!.finding).not.toBe(finding);
});

test('retiring one host preserves unknown reach findings for other hosts', async () => {
  const first = await cycle(at(0), ports(() => [], () => pulse(at(0), [host('retired', 'unreachable'), host('other', 'unreachable')])));
  expect(Object.keys(first.diagnosis.state.open)).toContain('host:other:reach');
  const next = await cycle(at(10), ports(() => [], () => pulse(at(10), []), { retiredHosts: () => new Set(['retired']) }));
  expect(next.diagnosis.state.open['host:retired:reach']).toBeUndefined();
  expect(next.diagnosis.state.open['host:other:reach']).toEqual(first.diagnosis.state.open['host:other:reach']);
});

describe('OP-RX-NO-DEPUTY · hand-duty-to-deputy only for an agent that declares a deputy (12-14 · 15 rows «no deputy declared» 12-05..12-13)', () => {
  const consumedRow = (finding: string, executed: boolean, trail: string[], atIso: string) =>
    `${JSON.stringify({ finding, host: 'hq', agent: finding.split(':')[0], action: 'hand-duty-to-deputy', executed, by: 'GUARDIAN', trail, at: atIso })}\n`;
  const consumedFile = () => { const f = join(root, policy.consumed); mkdirSync(join(f, '..'), { recursive: true }); return f; };
  const breached = (id: string): AgentOver => ({ id, breached: true, acted: 0, failed: 0 });

  test('the live port reads agent.yaml homeostasis.deputy — GUARDIAN declares run-doctor · the doctors and the super agents declare none', () => {
    const live = liveCyclePorts(root);
    expect(['guardian', 'run-doctor', 'bottleneck-doctor', 'mk-super-agent', 'judge-butler', 'train-manager'].map(a => `${a}:${live.hasDeputy!(a)}`))
      .toEqual(['guardian:true', 'run-doctor:false', 'bottleneck-doctor:false', 'mk-super-agent:false', 'judge-butler:false', 'train-manager:false']);
    // the fallback is an action GUARDIAN executes (its consume-prescriptions map), never another unsupported row
    const consume = readFileSync(join(import.meta.dir, '../../../graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml'), 'utf8');
    expect(policy.noDeputyPrescribe).toBe('restart-tick');
    expect(consume).toContain('      restart-tick: graphs/loop-agents/guardian/homeostasis/agent-retick.yaml');
  });

  test('a new acting finding: no deputy → restart-tick · a declared deputy → hand-duty-to-deputy · unknown (null) → the table action', async () => {
    await cycle(at(0), ports(() => [breached('brd'), breached('guardian'), breached('odd')], () => pulse(at(0), [host('hq')]),
      { hasDeputy: a => (a === 'guardian' ? true : a === 'odd' ? null : false) }));
    expect(rxRows().filter(r => r.finding.endsWith(':acting')).map(r => `${r.finding}→${r.action}`).sort())
      .toEqual(['brd:acting→restart-tick', 'guardian:acting→hand-duty-to-deputy', 'odd:acting→hand-duty-to-deputy']);
    // the owner card names the row's action, not the table's (terra r1 must #1)
    const rxLine = (id: string) => sent.find(m => m.key.startsWith(`homeostasis:card:${id}:acting:`))!.body.split('\n').find(l => l.startsWith('처방: '));
    expect(rxLine('brd')).toBe('처방: restart-tick → GUARDIAN 원장 행 (대리 RUN-DOCTOR) · 기한 60분 · 다음 주기에 검증');
    expect(rxLine('guardian')).toBe('처방: hand-duty-to-deputy → GUARDIAN 원장 행 (대리 RUN-DOCTOR) · 기한 60분 · 다음 주기에 검증');
  });

  test('the backlog: an escalated «no deputy declared» row still failing is resolved and re-prescribed restart-tick — no second escalation', async () => {
    const agents = () => [breached('brd'), breached('guardian')];
    const before = { hasDeputy: () => null };   // the cycle before this fix: the table action is written as is
    await cycle(at(0), ports(agents, () => pulse(at(0), [host('hq')]), before));
    writeFileSync(consumedFile(), consumedRow(`brd:acting@${at(0).toISOString()}`, false, ['hq:deputy=fail', 'hq:done', 'failed hq:deputy'], at(5).toISOString())
      + consumedRow(`guardian:acting@${at(0).toISOString()}`, true, ['hq:deputy=done', 'hq:done'], at(5).toISOString()));
    const r1 = await cycle(at(10), ports(agents, () => pulse(at(10), [host('hq')]), before));
    expect(r1.diagnosis.prescriptions.map(x => `${x.state}:${fk(x.finding)}`)).toEqual(['escalated:brd:acting']);
    expect(sent.filter(m => m.key.startsWith('homeostasis:escalate:'))).toHaveLength(1);

    const r2 = await cycle(at(20), ports(agents, () => pulse(at(20), [host('hq')]), { hasDeputy: a => a === 'guardian' }));
    expect(r2.diagnosis.prescriptions.map(x => `${x.state}:${fk(x.finding)}:${x.action}`)).toEqual(['resolved:brd:acting:hand-duty-to-deputy', 'open:brd:acting:restart-tick']);
    expect(r2.diagnosis.prescriptions[0]!.verifyWhy).toBe('대리 미선언 — restart-tick 로 다시 처방 · 수호자 집행 불가: GUARDIAN hq:deputy=fail → hq:done → failed hq:deputy');
    expect(r2.diagnosis.prescriptions[1]!.finding).toBe(`brd:acting@${at(20).toISOString()}`);
    expect(sent.filter(m => m.key.startsWith('homeostasis:escalate:'))).toHaveLength(1);
    expect(Object.fromEntries(Object.entries(r2.diagnosis.state.prescriptions).map(([k, p]) => [k, `${p.state}:${p.action}`])))
      .toEqual({ 'guardian:acting': 'open:hand-duty-to-deputy', 'brd:acting': 'open:restart-tick' });
    // GUARDIAN's own queue reader (src/kit/homeostasis/ledger.ts readQueue · the consume-prescriptions duty's input) over the rows this
    // cycle wrote: the old episode is no longer work, the new restart-tick episode is (guardian's row is open, not yet consumed again)
    const q = readQueue({ kind: 'queue', file: `{state}/${policy.ledger}`, consumed: `{state}/${policy.consumed}`, id: 'finding', deadline: 'deadline' }, root, root, at(20).getTime());
    expect(q.why).toBe('ok');
    expect(q.open.map(r => `${String(r.finding)}→${String(r.action)}`)).toEqual([`brd:acting@${at(20).toISOString()}→restart-tick`]);
  });

  test('the re-tick ran and the sign still fails at the deadline → «기한 지남 · 여전히 …» to OP, never «수호자 집행 불가»', async () => {
    const agents = () => [breached('brd')];
    const p = (n: number) => ports(agents, () => pulse(at(n), [host('hq')]), { hasDeputy: () => false });
    await cycle(at(0), p(0));
    const id = `brd:acting@${at(0).toISOString()}`;
    writeFileSync(consumedFile(), `${JSON.stringify({ finding: id, host: 'hq', agent: 'brd', action: 'restart-tick', executed: true, by: 'GUARDIAN', trail: ['hq:retick=done', 'hq:done'], at: at(5).toISOString(), before: 'late:- · unmeasured:- · ok:1', after: 'late:- · unmeasured:- · ok:1' })}\n`);
    expect((await cycle(at(30), p(30))).diagnosis.prescriptions).toEqual([]);   // executed, before the deadline — still open
    const r = await cycle(at(61), p(61));
    expect(r.diagnosis.prescriptions.map(x => `${x.state}:${fk(x.finding)}:${x.action}`)).toEqual(['escalated:brd:acting:restart-tick']);
    expect(r.diagnosis.prescriptions[0]!.verifyWhy).toBe('기한 지남 · 여전히 KPI 위반인데 행동 0(창 안) · 수호자 집행: GUARDIAN hq:retick=done → hq:done · 재측정 late:- · unmeasured:- · ok:1 → late:- · unmeasured:- · ok:1');
    const esc = sent.filter(m => m.key.startsWith('homeostasis:escalate:'));
    expect(esc).toHaveLength(1);
    expect(esc[0]!.body.startsWith('[FED-AUDITOR · 처방 기한 넘김] BRD acting — 기한 지남 · 여전히')).toBe(true);
  });

  test('a «no deputy» row whose sign is no longer a fail is not re-prescribed (warn/unknown keeps the old path)', async () => {
    let failing = true;
    const agents = () => [failing ? breached('brd') : { id: 'brd', kpiOk: null }];
    await cycle(at(0), ports(agents, () => pulse(at(0), [host('hq')]), { hasDeputy: () => null }));
    failing = false;
    const r = await cycle(at(10), ports(agents, () => pulse(at(10), [host('hq')]), { hasDeputy: () => false }));
    expect(r.diagnosis.prescriptions.filter(x => x.state === 'resolved')).toEqual([]);
    expect(rxRows().filter(x => x.action === 'restart-tick' && x.finding === 'brd:acting')).toEqual([]);
  });
});

test('two self-addressed GUARDIAN messages do not produce a swap-brain prescription', () => {
  const { swaps, findings } = auditBrain(false);
  expect(swaps).toHaveLength(0);
  expect(findings).toContainEqual(expect.objectContaining({ sign: 'escalation_route', why: '자기 자신에게 올림 2' }));
});
