// GUARDIAN-LOAD-ACT-BODY proof scene (CEO 12-19 13:3x «수호자가 부하를 줄일 수 있는 몸도 조치»).
// S: 12-19 a lane host ran load 10× its cores for days — two orphaned sim-world-runner processes (PPID 1 · 2 days · hand work trees)
//    and a runaway file-event daemon; the guardian named organs it had no body for.
// Q: on the product's own entry (kit/host-load-relief runHostLoadReliefLive · real host clamp / RES hold files · the shipped policy),
//    does a sustained 10× host get drained once, its 2 certain orphans reaped by exact PID, the daemon / els holder / a live-leased
//    runner / a TUI left alone with one OP card, and the drain released on recovery — and does turning the repair off reap nothing?
// A: fakes are the boundary only — the clock, the ssh process table (observe), the ssh kill, the OP mail port.
// 점검표(SIM-EDGE-COMMON-CHECKLIST) 1 실제 진입점 · 2 경계만 가짜 · 3 수리 끄면 RED(enabled:false → 회수 0·drain 0) · 4 읽기 포트 실패 주입 ·
//   5 같은 틱 재실행 멱등(행·카드 중복 0) · 6 읽기 실패 → 회수·카드 0 · 9 시간 축(지속 전 0 · 회복 뒤 해제) · 10 빈 수요(차가운 호스트 행동 0) ·
//   11 측정 불가 호스트 = unmeasured(상태 보존) · 12 그림자 없음 · 7·8 해당 없음(한 작성자 · 맥박 직렬 · kill 은 reap 잠금 안).
import { mkdirSync } from 'node:fs';
import { writeHostClamp } from '../../../kit/res-organs/index.js';
import { liveStageSlotsPolicy, withGuardianClamp } from '../../../kit/stage-slots/live.js';
import { join } from 'node:path';
import { activeHolds, readHostClamps } from '../../../kit/res-organs/index.js';
import { loadReliefPolicy, readReliefRows, runHostLoadReliefLive } from '../../../kit/host-load-relief/live.js';
import type { ReliefHostIn, ReliefPolicy } from '../../../kit/host-load-relief/index.js';
import type { ReapCandidate, Registration } from '../../../kit/reap/index.js';
import type { SimWorldScenario } from '../types.js';

const DAY_S = 86_400;
const etime = (sec: number): string => {
  const d = Math.floor(sec / DAY_S); const h = Math.floor((sec % DAY_S) / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return d ? `${d}-${p(h)}:${p(m)}:${p(s)}` : `${p(h)}:${p(m)}:${p(s)}`;
};

interface FakeProc { pid: number; ppid: number; pgid: number; ageS: number; cpu: number; rssKb: number; user: string; cmd: string }

function table(user: string, procs: readonly FakeProc[]): string {
  return [user, ...procs.map(p => `${p.pid} ${p.ppid} ${p.pgid} ${etime(p.ageS)} ${p.cpu.toFixed(1)} ${p.rssKb} ${p.user} ${p.cmd}`)].join('\n');
}

/** The stage allocator's consumer read for one stage — the product entry (kit/stage-slots withGuardianClamp: host clamps → stage clamp
 *  ceiling · the live stage floor) over a one-host lane at `cap`: what the hot host is assigned. */
function assignedTo(stateRoot: string, nowMs: number, stage: string, cap: number, lane: readonly string[], host: string): number {
  const read = withGuardianClamp(stage, { cap, hostOrder: [...lane], why: '' }, { now: nowMs, stateRoot });
  return read.hostOrder.includes(host) ? read.cap : 0;
}

async function runOnce(root: string, seed: number, policy: ReliefPolicy, oneHostLane = false): Promise<Record<string, unknown>> {
  mkdirSync(root, { recursive: true });
  const stateRoot = join(root, 'state'); const resRoot = join(root, 'res');
  const hot = `sim-lane-${seed}`; const cool = `sim-cool-${seed}`; const dark = `sim-dark-${seed}`;
  const me = 'simuser';
  const t0 = Date.UTC(2026, 11, 19, 4, 0, 0) + seed * 60_000;
  const leasePgid = 7000 + seed;
  let procs: FakeProc[] = [
    { pid: 4101, ppid: 1, pgid: 4101, ageS: 2 * DAY_S + 3600, cpu: 145, rssKb: 900_000, user: me, cmd: 'bun scripts/sim-world-runner.ts --world land --seed 3' },
    { pid: 4102, ppid: 1, pgid: 4102, ageS: 2 * DAY_S + 7200, cpu: 120, rssKb: 700_000, user: me, cmd: 'bun /srv/x/hands/HAND-05/mission-ask-wait/run.ts' },
    { pid: 88, ppid: 1, pgid: 88, ageS: 9 * DAY_S, cpu: 310, rssKb: 27_000_000, user: 'root', cmd: '/System/Library/Frameworks/CoreServices.framework/Versions/A/Support/fseventsd' },
    { pid: 5200, ppid: 1, pgid: 5200, ageS: 3 * DAY_S, cpu: 95, rssKb: 400_000, user: me, cmd: 'bun /srv/x/els/src/holder-main.ts --space OP' },
    // a runner whose group a live registration holds (a live lease) — never an orphan
    { pid: leasePgid, ppid: 1, pgid: leasePgid, ageS: 3 * 3600, cpu: 90, rssKb: 300_000, user: me, cmd: 'bun scripts/sim-world-runner.ts --world gate --seed 9' },
    // a 2-day TUI session — a person's, card only
    { pid: 6100, ppid: 6000, pgid: 6100, ageS: 2 * DAY_S, cpu: 85, rssKb: 600_000, user: me, cmd: 'eln --name opt' },
    { pid: 6000, ppid: 1, pgid: 6000, ageS: 2 * DAY_S, cpu: 0, rssKb: 9_000, user: me, cmd: '/bin/zsh -l' },
  ];
  const kills: Array<{ host: string; pids: number[] }> = [];
  const cards: Array<{ key: string; body: string }> = [];
  const cardKeys = new Set<string>();
  let observeFails = false;
  const registry: Registration[] = [{ host: hot, pid: leasePgid, pgid: leasePgid, cmd: 'bun scripts/sim-world-runner.ts --world gate', at: new Date(t0).toISOString(), ttlMs: 6 * 3600_000, by: 'lease:HAND-02' }];
  const ports = {
    observe: (host: string) => (observeFails ? null : host === hot ? table(me, procs) : table(me, [])),
    registry: (host: string) => (host === hot ? registry : []),
    kill: (host: string, cands: readonly ReapCandidate[]) => {
      const pids = cands.map(c => c.pid).filter(pid => procs.some(p => p.pid === pid && p.cmd.slice(0, 60) === procs.find(q => q.pid === pid)!.cmd.slice(0, 60)));
      kills.push({ host, pids }); procs = procs.filter(p => !pids.includes(p.pid));
      return { killed: pids, skipped: cands.map(c => c.pid).filter(pid => !pids.includes(pid)) };
    },
  };
  const post = (key: string, body: string): number | null => { if (cardKeys.has(key)) return 0; cardKeys.add(key); cards.push({ key, body }); return cards.length; };
  const hostsAt = (hotLoad: number): ReliefHostIn[] => [
    { host: hot, reachable: true, load1: hotLoad, ncpu: 32 },
    { host: cool, reachable: true, load1: 4, ncpu: 16 },
    { host: dark, reachable: false, load1: null, ncpu: null },
  ];
  // another writer's live clamp on the same host (stage test) — the drain must not overwrite it and the release must leave it
  writeHostClamp(stateRoot, { stage: 'test', host: hot, untilMs: t0 + 24 * 3600_000, why: 'GATE-DESK runner-loss hold', at: new Date(t0).toISOString() }, t0);
  // OP 결정 12-19 14:0x (a): a one-host lane (stage cap 4 · floor 1) — the drain cuts the stage to its floor, never below
  // the one-host lane's floors are the shipped stage-slots floors (the allocator never cuts below them — the drain cuts TO them)
  const LANE_CAP = 4; const floorOf = (stage: string): number => liveStageSlotsPolicy().stages[stage as 'test']?.floor ?? 1;
  const lanes = { hosts: () => (oneHostLane ? [hot] : [hot, cool]), cap: () => LANE_CAP, floor: floorOf };
  const tick = (min: number, hotLoad: number) => runHostLoadReliefLive({ stateRoot, resRoot, hosts: hostsAt(hotLoad), nowMs: t0 + min * 60_000, localHost: 'sim-hq', post, ports, policy, lanes });
  const assigned = (min: number) => policy.drainStages.map(st => assignedTo(stateRoot, t0 + min * 60_000, st, LANE_CAP, [hot], hot));
  const clampsOf = (host: string) => readHostClamps(stateRoot).filter(c => c.host === host).map(c => c.stage).sort();

  // ① first sighting: over, not yet sustained → no act
  const a = tick(0, 320);
  const assignedBefore = assigned(0);
  const afterFirst = { status: a.hosts.find(h => h.host === hot)?.status, clamps: clampsOf(hot), kills: kills.length };
  // ② a read failure on the sustained pulse → drain (load is measured) but no reap, no card
  observeFails = true;
  const b = tick(policy.sustainMin, 320);
  const afterReadFail = { status: b.hosts.find(h => h.host === hot)?.status, kills: kills.length, cards: cards.length, clamps: clampsOf(hot) };
  observeFails = false;
  // ③ sustained with a readable table → reap the 2 certain orphans · one card · drain already held (no second drain row)
  const c = tick(policy.sustainMin + 1, 320);
  // ④ the same pulse again → idempotent (no new kill · no second card · no new act rows)
  const rowsBefore = readReliefRows(stateRoot).filter(r => r.kind === 'host-load-act').length;
  tick(policy.sustainMin + 1, 320);
  const rowsAfter = readReliefRows(stateRoot).filter(r => r.kind === 'host-load-act').length;
  const assignedMid = assigned(policy.sustainMin + 1);
  const heldMid = activeHolds(resRoot, t0 + (policy.sustainMin + 1) * 60_000).has(hot);
  const clampsMid = clampsOf(hot);
  // ⑤ recovery under the recover line → drain released
  const e = tick(policy.sustainMin + 20, 20);
  const assignedAfter = assigned(policy.sustainMin + 20);
  const rows = readReliefRows(stateRoot);
  const acts = rows.filter(r => r.kind === 'host-load-act');
  return {
    afterFirst, afterReadFail, assignedBefore, assignedMid, assignedAfter, floors: policy.drainStages.map(floorOf),
    reaped: kills.flatMap(k => k.pids).sort((x, y) => x - y),
    killCalls: kills.length,
    cards: cards.length,
    cardNames: cards[0] ? ['fseventsd', 'holder-main', 'eln --name opt'].filter(n => cards[0]!.body.includes(n)) : [],
    leaseKilled: kills.some(k => k.pids.includes(leasePgid)),
    third: c.hosts.find(h => h.host === hot)?.reaped.length ?? null,
    idempotent: rowsAfter === rowsBefore,
    heldMid, clampsMid,
    drainRows: acts.filter(r => r.action === 'drain').length,
    releaseRows: acts.filter(r => r.action === 'drain-release' && r.ok).length,
    afterRows: acts.filter(r => r.action === 'act-after').map(r => [(r.facts as { act?: string } | undefined)?.act ?? '?', r.before, r.after]),
    theirsKept: readHostClamps(stateRoot).some(c => c.host === hot && c.stage === 'test' && c.why.startsWith('GATE-DESK')),
    clampsAfterRecover: clampsOf(hot),
    heldAfterRecover: activeHolds(resRoot, t0 + (policy.sustainMin + 20) * 60_000).has(hot),
    coolActed: [a, b, c, e].some(x => x.hosts.find(h => h.host === cool)?.acted),
    darkStatus: e.hosts.find(h => h.host === dark)?.status,
    observeFailedRows: acts.filter(r => r.action === 'observe-failed').length,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-LOAD-ACT-BODY',
  title: 'A sustained 10x host is drained, its certain orphans reaped by exact PID, the rest carded, and released on recovery',
  async run(ctx) {
    const base = join(ctx.universeRoot, `guardian-load-act-body-${ctx.engine}-${ctx.seed}`);
    const shipped = loadReliefPolicy();
    const on = await runOnce(join(base, 'on'), ctx.seed, shipped);
    // 수리 끄면 RED: the same world with the repair switch off → nothing reaped, nothing drained
    const off = await runOnce(join(base, 'off'), ctx.seed, { ...shipped, enabled: false });
    ctx.recorder.event('guardian.host-load-relief', { synthetic: true, on, off });
    const okOn = JSON.stringify(on.afterFirst) === JSON.stringify({ status: 'over', clamps: ['test'], kills: 0 })
      && (on.afterReadFail as { kills: number }).kills === 0 && (on.afterReadFail as { cards: number }).cards === 0
      && JSON.stringify((on.afterReadFail as { clamps: string[] }).clamps) === JSON.stringify([...shipped.drainStages].sort())
      && JSON.stringify(on.reaped) === JSON.stringify([4101, 4102]) && on.killCalls === 1
      && on.cards === 1 && (on.cardNames as string[]).length === 3 && on.leaseKilled === false && on.third === 2
      && on.idempotent === true && on.heldMid === true && on.drainRows === 1 && on.releaseRows === 1
      && JSON.stringify(on.clampsAfterRecover) === JSON.stringify(['test']) && on.theirsKept === true && on.heldAfterRecover === false
      && on.coolActed === false && on.darkStatus === 'unmeasured' && on.observeFailedRows === 1
      && JSON.stringify(on.afterRows) === JSON.stringify([['drain', 320, 320], ['orphan-reap', 320, 20]]);
    // the one-host lane: drain host assignment ≤ 1 (the floor) while drained · orphan reap and the card unchanged · back after release
    const lane = await runOnce(join(base, 'one-host-lane'), ctx.seed, shipped, true);
    ctx.recorder.event('guardian.host-load-relief.one-host-lane', { synthetic: true, lane });
    // by the real consumer read (withGuardianClamp): drained → each stage at min(lane cap, its floor) · a stage whose floor is under the
    // lane cap is really cut (at least one must be, or the drain blocks nothing on a one-host lane)
    const floors = lane.floors as number[]; const mid = lane.assignedMid as number[];
    const okLane = (lane.assignedBefore as number[]).every(n => n === 4) && mid.every((n, i) => n === Math.min(4, Math.max(1, floors[i]!)))
      && mid.some(n => n < 4)
      && (lane.assignedAfter as number[]).every(n => n === 4)
      && JSON.stringify(lane.reaped) === JSON.stringify([4101, 4102]) && lane.cards === 1 && lane.leaseKilled === false;
    const okOff = (off.reaped as number[]).length === 0 && off.drainRows === 0 && off.cards === 0 && JSON.stringify(off.clampsMid) === JSON.stringify(['test']);
    return okOn && okOff && okLane
      ? { ok: true }
      : { ok: false, reason: `host-load relief ladder diverged (on ${okOn} · off ${okOff} · one-host-lane ${okLane})`, diff: JSON.stringify({ on, off, lane }) };
  },
}];
