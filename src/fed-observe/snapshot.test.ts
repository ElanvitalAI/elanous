import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blockedOn, buildFedSnapshot, formatAnomalies, formatSnapshot, type FedSources } from './snapshot.js';
import { isOwnDeadlineTerm, latestAnomalyBlock, liveTopBlocker, readLatestSnapshot, runFedSnapshotCli, saveSnapshot } from './fed-observe-cli.js';
import { readFedAnomalyDigest } from '../op-control/pulse-digest.js';

const NOW = new Date('2026-11-26T14:30:00.000Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

function quiet(over: Partial<FedSources> = {}): FedSources {
  return {
    now: NOW, installedSha: 'abc1234def', panes: [], pool: [], turns: [], errors: [], queues: [], mail: [], hands: [], blocks: [],
    landingFreeze: null, landHolds: [], commitments: { seat: 'OP', open: 2, overdue: 0, action: 0 },
    land: { lastAt: ago(5), landedToday: 3, pending: 1, mode: 'live' }, judge: { queue: 1, medianWaitMin: 4 },
    loops: { windowMin: 60, ok: 10, goalNotMet: 0, failed: 0, stale: 0, running: 0, failing: [] },
    release: { version: '0.3.37', green: 3, yellow: 5, total: 8 }, kpi: { landedPerHour: 4, opInboundPerHour: 9, idleWithWork: [] }, unmeasured: [],
    ...over,
  };
}

describe('fed snapshot (pure)', () => {
  test('a quiet federation has no anomalies and prints «anomalies: none»', () => {
    const s = buildFedSnapshot(quiet({ panes: [{ seat: 'OP', coordinator: true, status: { state: 'IDLE' }, build: { sha: 'abc', desired: 'abc' }, unreadMail: { count: 0 } }] }));
    expect(s.anomalies).toEqual([]);
    expect(formatSnapshot(s)).toContain('anomalies: none');
    expect(formatAnomalies(s)).toBe('');
  });

  test('memo skips appear beside successful and failed fires', () => {
    const sources = quiet();
    const s = buildFedSnapshot({ ...sources, loops: { ...sources.loops!, memoSkipped: 3 } });
    expect(formatSnapshot(s)).toContain('ok 10 · memo-skipped 3 · goal-not-met 0 · failed 0 · running 0');
  });

  test('pane unread counter wins over the msg store; no-pane hands are hidden unless --all', () => {
    const s = buildFedSnapshot(quiet({
      panes: [{ seat: 'OP', coordinator: true, status: { state: 'IDLE' }, unreadMail: { count: 2, oldestCreatedAt: ago(3) } }],
      mail: [{ seat: 'OP', unacked: 40, oldestAt: ago(20_000) }, { seat: 'GONE', unacked: 1, oldestAt: ago(1) }],
      pool: [{ seat: 'GONE', home: 'TC', state: 'no-pane' }],
    }));
    const op = s.seats.find(r => r.seat === 'OP')!;
    expect(op.mail).toEqual({ unacked: 2, oldestAgeMin: 3 });
    expect(formatSnapshot(s)).not.toContain('GONE ');
    expect(formatSnapshot(s)).toContain('1 declared hands without a pane hidden');
    expect(formatSnapshot(s, { all: true })).toContain('GONE ');
  });

  test('stale build = running sha differs from the desired sha', () => {
    const s = buildFedSnapshot(quiet({ panes: [{ seat: 'TC', coordinator: true, status: { state: 'IDLE' }, build: { sha: '1111111aaa', desired: '2222222bbb', age: 'older' } }] }));
    expect(s.anomalies.map(a => a.rule)).toEqual(['stale-build']);
    expect(s.anomalies[0]!.why).toBe('TC runs build 1111111aaa, desired 2222222bbb (older)');
  });

  test('blocks group by the awaited seat; HOLD words mark a hold; old blocks do not count', () => {
    const groups = blockedOn([
      { by: 'H1', on: 'TC', cell: 'A', reason: '시험 HOLD 유지', at: ago(5) },
      { by: 'H2', on: 'TC', cell: 'B', reason: 'waiting', at: ago(10) },
      { by: 'H3', on: 'JUD', cell: 'C', reason: 'verdict', at: ago(2) },
      { by: 'H4', on: 'TC', cell: 'D', reason: 'HOLD', at: ago(300) },
    ], NOW);
    expect(groups).toEqual([
      { on: 'TC', hands: ['H1', 'H2'], hold: true, sample: 'A: 시험 HOLD 유지' },
      { on: 'JUD', hands: ['H3'], hold: false, sample: 'C: verdict' },
    ]);
  });

  test('a running last turn of a coordinator is not an anomaly; failed and no-op are', () => {
    const panes = ['OP', 'TC', 'UX'].map(seat => ({ seat, coordinator: true, status: { state: 'WORKING' } }));
    const s = buildFedSnapshot(quiet({ panes, turns: [
      { seat: 'OP', at: ago(1), outcome: 'running' }, { seat: 'TC', at: ago(2), outcome: 'failed', why: 'no reply' }, { seat: 'UX', at: ago(3), outcome: 'no-op', why: 'ended on «HH:MM에 확인» with no action' },
    ] }));
    expect(s.anomalies.map(a => `${a.rule}:${a.seat}`)).toEqual(['last-turn-failed:TC', 'last-turn-no-op:UX']);
  });

  test('anomaly block is capped (≤1500 chars) and says how many were cut', () => {
    const hands = Array.from({ length: 80 }, (_, i) => ({ id: 1000 + i, from: `H${i}`, to: 'TC', blockedSeat: `H${i}`, reason: 'x'.repeat(60), waitedMs: 5 * 3_600_000 }));
    const s = buildFedSnapshot(quiet({ hands }));
    const block = formatAnomalies(s);
    expect(block.length).toBeLessThanOrEqual(1500);
    expect(block).toMatch(/… \d+ more — eln fed snapshot --anomalies$/);
    expect(block.startsWith('[fed snapshot ')).toBe(true);
  });

  test('null sources print «?» and are not read as zero', () => {
    const s = buildFedSnapshot(quiet({ pool: null, errors: null, queues: null, hands: null, blocks: null, land: null, judge: null, loops: null, kpi: null, commitments: null, unmeasured: ['logs(boom)'] }));
    const text = formatSnapshot(s);
    expect(text).toContain('hands ?');
    expect(text).toContain('✋ open ?');
    expect(text).toContain('unmeasured: logs(boom)');
    expect(text).toContain('idle-with-work ? (pane idle · work ready · = fed kpi)');
    expect(s.anomalies).toEqual([]);
  });

  // OP-OBSERVE-LANDED neighbour (11-27 22:39): «hands idle 0» next to `fed kpi` «idle-with-work 11» — two measures, both named.
  test('head line names the pool count (free · no cell) and the KPI idle-with-work count side by side', () => {
    const s = buildFedSnapshot(quiet({
      panes: [{ seat: 'H-1', status: { state: 'IDLE' } }, { seat: 'H-2', status: { state: 'IDLE' } }, { seat: 'H-4', status: { state: 'EXITED' } }],
      pool: [{ seat: 'H-1', home: 'TC', state: 'idle' }, { seat: 'H-2', home: 'TC', state: 'working', cell: 'CELL-A' }, { seat: 'H-3', home: 'TC', state: 'no-pane' }],
      kpi: { landedPerHour: 4, opInboundPerHour: 9, idleWithWork: ['H-1', 'H-2', 'H-3', 'H-4'] },
    }));
    const head = formatSnapshot(s).split('\n')[0]!;
    expect(head).toContain('· hands free 1 (no cell) · holding 0 · working 1 (cell or busy) · no-pane 1');
    expect(head).toContain('· idle-with-work 1 (pane idle · work ready · = fed kpi)');
    expect(s.anomalies.filter(a => a.rule === 'idle-with-work').map(a => a.seat)).toEqual(['H-1']);
    expect(head).not.toContain('hands idle');
  });
});

describe('fed snapshot CLI · saving · pulse digest', () => {
  test('a fresh idle-wake receipt makes the saved idle blocker AUTO', () => {
    const root = mkdtempSync(join(tmpdir(), 'fed-idle-wake-'));
    const loops = join(root, 'loops');
    mkdirSync(loops);
    const ledger = join(loops, 'idle-wake.jsonl');
    const snap = buildFedSnapshot(quiet({
      panes: [{ seat: 'HAND-1', status: { state: 'IDLE' } }],
      kpi: { landedPerHour: 4, opInboundPerHour: 9, idleWithWork: ['HAND-1'] },
    }));
    const rank = () => liveTopBlocker(snap, {}, NOW, { fedRoot: root, instanceRoot: root }).top;
    writeFileSync(ledger, [
      { at: ago(11), posted: ['HAND-1'] },
      { at: ago(1), posted: [], would: ['HAND-1'] },
    ].map(row => JSON.stringify(row)).join('\n'));
    expect(rank()).toMatchObject({ kind: 'idle-with-work', ids: ['HAND-1'], owner: 'DSP', route: 'owner', result: null });
    writeFileSync(ledger, JSON.stringify({ at: ago(2), posted: [], claimed: ['HAND-1'] }) + '\n');
    expect(rank()).toMatchObject({ kind: 'idle-with-work', ids: ['HAND-1'], owner: 'DSP', route: 'auto', result: 'posted 0 · claimed 1 (14:28Z)' });
  });

  test('save rotates to the newest N and writes latest.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fed-snap-'));
    for (let i = 0; i < 5; i++) expect(saveSnapshot(buildFedSnapshot(quiet({ now: new Date(NOW.getTime() + i * 60_000) })), dir, 3)).toBe(true);
    expect(readdirSync(dir).filter(f => f.startsWith('snap-')).length).toBe(3);
    expect(readLatestSnapshot(dir)!.at).toBe('2026-11-26T14:34:00.000Z');
  });

  test('--anomalies prints only the block; the snapshot is saved through the seam', async () => {
    const lines: string[] = []; let saved = 0;
    const code = await runFedSnapshotCli({ anomalies: true }, {
      now: () => NOW, out: l => lines.push(l), save: () => { saved++; return true; },
      collect: async () => ({ sources: quiet({ landingFreeze: { reason: 'cut 0.3.37', by: 'REL', until: null } }) }),
    });
    expect(code).toBe(0); expect(saved).toBe(1);
    expect(lines).toEqual(['[fed snapshot ' + NOW.toTimeString().slice(0, 5) + ' · 1 anomalies (1 red)]\n✘ [landing-freeze] landing frozen by REL: cut 0.3.37']);
  });

  test('latestAnomalyBlock: fresh → text · old → stale with no text · missing → stale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fed-latest-'));
    expect(latestAnomalyBlock({ dir, now: NOW.getTime() })).toEqual({ text: null, stale: true });
    saveSnapshot(buildFedSnapshot(quiet({ landingFreeze: { reason: 'r', by: 'OP', until: null } })), dir);
    expect(latestAnomalyBlock({ dir, now: NOW.getTime() + 60_000 }).text).toContain('[landing-freeze]');
    expect(latestAnomalyBlock({ dir, now: NOW.getTime() + 60_000 }).stale).toBe(false);
    expect(latestAnomalyBlock({ dir, now: NOW.getTime() + 30 * 60_000 })).toEqual({ text: null, stale: true });
  });

  test('pulse digest: stale snapshot asks for one refresh; text is capped at 1500', () => {
    let refreshed = 0;
    expect(readFedAnomalyDigest({ latest: () => ({ text: null, stale: true }), refresh: () => { refreshed++; } })).toBeNull();
    expect(refreshed).toBe(1);
    const long = readFedAnomalyDigest({ latest: () => ({ text: 'y'.repeat(4000), stale: false }), refresh: () => { refreshed++; } })!;
    expect(long.length).toBe(1500); expect(refreshed).toBe(1);
    expect(readFedAnomalyDigest({ latest: () => { throw new Error('x'); } })).toBeNull();
  });
});

describe('Terra r1 must-fix regressions (snapshot)', () => {
  test('#2 a failed save is reported on stderr (also with --quiet) and as saved:false in --json', async () => {
    const out: string[] = []; const err: string[] = [];
    const deps = { now: () => NOW, out: (l: string) => out.push(l), err: (l: string) => err.push(l), save: () => false, collect: async () => ({ sources: quiet() }) };
    expect(await runFedSnapshotCli({ quiet: true }, deps)).toBe(0);
    expect(err.length).toBe(1);
    expect(err[0]).toMatch(/^fed snapshot: not saved to .*snapshots \(write failed\)/);
    expect(out).toEqual([]);
    await runFedSnapshotCli({ json: true }, deps);
    expect((JSON.parse(out[0]!) as { saved: boolean }).saved).toBe(false);
    expect(err.length).toBe(2);
    await runFedSnapshotCli({ json: true, save: false }, deps);
    expect(err.length).toBe(2);
  });
});

describe('LOOP-TAB-PARITY ② — loop agents as seat rows', () => {
  const op = { seat: 'OP', coordinator: true, status: { state: 'IDLE' }, build: { sha: 'abc', desired: 'abc' }, unreadMail: { count: 0 } };
  const cos = { agent: 'steward-mail', address: 'COS', space: 'OP', l0: 'OP', level: 'live', state: 'alive' as const, lastTickAt: ago(3),
    unread: 2, oldestUnreadAt: ago(40), action: 'fold mail#227440 — 판정 우편 접음' };

  test('a loop agent becomes a role=loop row (space · tick age · unread · action) and is not counted as a seat', () => {
    const s = buildFedSnapshot(quiet({ panes: [op], loopAgents: [cos] }));
    const row = s.seats.find(r => r.seat === 'COS')!;
    expect(row.role).toBe('loop');
    expect(row.workspace).toBe('OP');
    expect(row.pane).toBe('LIVE');
    expect(row.lastTurn).toEqual({ seat: 'COS', at: '2026-11-26T14:27:00.000Z', outcome: 'tick', why: 'fold mail#227440 — 판정 우편 접음' });
    expect(row.mail).toEqual({ unacked: 2, oldestAgeMin: 40 });
    expect(row.loop).toEqual({ agent: 'steward-mail', space: 'OP', l0: 'OP', level: 'live', state: 'alive', lastTickAgeMin: 3, action: 'fold mail#227440 — 판정 우편 접음' });
    expect(s.totals.seats).toBe(1);
    expect(s.totals.loopAgents).toBe(1);
    const text = formatSnapshot(s);
    expect(text).toContain('loop agents 1');
    const line = text.split('\n').find(l => l.startsWith('COS'))!;
    expect(line).toContain('tick 3m ago');
    expect(line).toContain('OP/L0 OP · fold mail#227440 — 판정 우편 접음');
    expect(s.anomalies.filter(a => a.rule === 'loop-stalled')).toEqual([]);
  });

  test('a pane of the same address keeps its pane facts and gains the loop field; the «↻ LOOPS» tab line hides unless --all', () => {
    const s = buildFedSnapshot(quiet({
      panes: [op, { seat: 'COS', status: { state: 'IDLE' }, unreadMail: { count: 5 } }, { seat: '↻ LOOPS (35)', status: { state: 'IDLE' } }],
      loopAgents: [cos],
    }));
    const rows = s.seats.filter(r => r.seat === 'COS');
    expect(rows.length).toBe(1);
    expect(rows[0]!.pane).toBe('IDLE');
    expect(rows[0]!.mail).toEqual({ unacked: 5, oldestAgeMin: null });
    expect(rows[0]!.loop?.agent).toBe('steward-mail');
    expect(formatSnapshot(s)).not.toContain('↻ LOOPS (35)');
    expect(formatSnapshot(s, { all: true })).toContain('↻ LOOPS (35)');
    expect(formatSnapshot(buildFedSnapshot(quiet({ panes: [op, { seat: '↻ LOOPS (35)', status: { state: 'IDLE' } }] })))).toContain('↻ LOOPS (35)');
  });

  test('a live loop agent that stopped or never ticked is a yellow loop-stalled anomaly naming its L0; off is not', () => {
    const s = buildFedSnapshot(quiet({ panes: [op], loopAgents: [
      { ...cos, agent: 'guardian', address: 'GUARDIAN', space: 'OP', state: 'stalled', lastTickAt: ago(95), unread: 0, action: null },
      { ...cos, agent: 'judge-butler', address: 'JUDGE-BUTLER', space: 'JUD', l0: 'JUD', state: 'never', lastTickAt: null, unread: null, action: null },
      { ...cos, agent: 'rail-canary', address: 'RAIL-CANARY', level: 'off', state: 'off', lastTickAt: null, unread: 0, action: null },
    ] }));
    const stalled = s.anomalies.filter(a => a.rule === 'loop-stalled');
    expect(stalled.map(a => [a.seat, a.severity, a.why])).toEqual([
      ['GUARDIAN', 'yellow', 'GUARDIAN loop agent last tick 1h35m ago (L0 OP · space OP) — eln loop view guardian'],
      ['JUDGE-BUTLER', 'yellow', 'JUDGE-BUTLER loop agent never ticked (L0 JUD · space JUD) — eln loop view judge-butler'],
    ]);
    expect(s.seats.find(r => r.seat === 'JUDGE-BUTLER')!.mail).toBeNull();
    expect(s.seats.find(r => r.seat === 'RAIL-CANARY')!.pane).toBe('OFF');
  });
});

describe('FED-OBSERVE-TRIGGER-FAIL — a run TERMed by its own hard deadline says why on stderr', () => {
  test('wedged collector · deadline 1 s → exit 124 · stderr names the hard deadline (was: silent signal death)', async () => {
    const { spawn } = await import('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'fed-dl-'));
    const script = join(dir, 'wedged.ts');
    writeFileSync(script, `import { runFedSnapshotCli } from ${JSON.stringify(join(import.meta.dir, 'fed-observe-cli.ts'))};
setInterval(() => {}, 1000);
await runFedSnapshotCli({ quiet: true }, {
  collect: () => new Promise(() => {}),
  flight: { policy: { ttlMs: 0, waitMs: 0, staleLockMs: 60_000, pollMs: 50, deadlineMs: 1_000, graceMs: 2_000, advancedMaxAgeMs: 900_000 }, lockDir: ${JSON.stringify(dir)} },
} as never);
`);
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr!.on('data', (c: Buffer) => { err += c.toString('utf8'); });
    const code = await new Promise<number | null>(r => { const t = setTimeout(() => { child.kill('SIGKILL'); r(-1); }, 10_000); child.once('close', c => { clearTimeout(t); r(c); }); });
    expect(code).toBe(124);
    expect(err).toContain('fed snapshot: hard deadline 1s reached');
  }, 15_000);

  test('an outside TERM before the deadline is named as such (exit 143) — not mistaken for the hard deadline', async () => {
    const { spawn } = await import('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'fed-dl-'));
    const script = join(dir, 'wedged.ts');
    writeFileSync(script, `import { runFedSnapshotCli } from ${JSON.stringify(join(import.meta.dir, 'fed-observe-cli.ts'))};
setInterval(() => {}, 1000);
await runFedSnapshotCli({ quiet: true }, {
  collect: () => new Promise(() => {}),
  flight: { policy: { ttlMs: 0, waitMs: 0, staleLockMs: 60_000, pollMs: 50, deadlineMs: 60_000, graceMs: 2_000, advancedMaxAgeMs: 900_000 }, lockDir: ${JSON.stringify(dir)} },
} as never);
`);
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr!.on('data', (c: Buffer) => { err += c.toString('utf8'); });
    await new Promise(r => setTimeout(r, 1_500));
    child.kill('SIGTERM');
    const code = await new Promise<number | null>(r => { const t = setTimeout(() => { child.kill('SIGKILL'); r(-1); }, 10_000); child.once('close', c => { clearTimeout(t); r(c); }); });
    expect(code).toBe(143);
    expect(err).toContain('fed snapshot: terminated by SIGTERM after');
    expect(err).not.toContain('hard deadline 60s reached');
  }, 15_000);

  test('boundary: a TERM exactly at the deadline is the own deadline · 1 ms before is outside · the monotonic clock is read before the watchdog spawns', () => {
    expect(isOwnDeadlineTerm(1_000, 241_000, 240_000)).toBe(true);
    expect(isOwnDeadlineTerm(1_000, 240_999, 240_000)).toBe(false);
    const src = readFileSync(join(import.meta.dir, 'fed-observe-cli.ts'), 'utf8');
    expect(src.indexOf('const armedAt = performance.now();')).toBeGreaterThan(-1);
    expect(src.indexOf('const armedAt = performance.now();')).toBeLessThan(src.indexOf('const disarmDog ='));
    expect(src).toContain('const now = performance.now();');
  });
});
