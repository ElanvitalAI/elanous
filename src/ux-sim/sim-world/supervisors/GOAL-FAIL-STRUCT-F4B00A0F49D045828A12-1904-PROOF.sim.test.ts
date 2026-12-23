import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { CAP_ANCHOR, GATE_ANCHOR, NOW, REAL_HOSTS, STALE_AT } from './GOAL-FAIL-STRUCT-F4B00A0F49D045828A12-1904-PROOF.js';

test('scene GOAL-FAIL-STRUCT-F4B00A0F49D045828A12-1904-PROOF passes on both engines', async () => {
  const only = 'GOAL-FAIL-STRUCT-F4B00A0F49D045828A12-1904-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'fleet-room-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);

/** E1 runs the collapse in a fresh subprocess against a patched COPY of fleet.ts (same directory, so its
 *  relative imports resolve; the worktree file itself is never touched): with the snapshot gate reading
 *  an unreadable snapshot as capacity zero — the pre-repair behavior — the rooms collapse to []. The
 *  un-mutated fleet.ts runs first as the baseline: the same probe must see the rooms pass through (5 · 5),
 *  so a mock leak can never masquerade as the mutation's effect. The live mocks hand over RoomHost
 *  objects — fleetRoom matches facts by h.host and slots by h.free. */
test('E1: reading an unreadable snapshot as zero collapses the room again (baseline guards the harness)', () => {
  const wt = resolve(import.meta.dir, '../../../..');
  const root = mkdtempSync(join(tmpdir(), 'fleet-room-off-'));
  const fleetPath = join(wt, 'src/kit/review-loop/fleet.ts');
  const mutatedCopy = join(wt, 'src/kit/review-loop/.e1-mutated-fleet.ts');
  const runner = join(root, 'runner.ts');
  const roomList = `[${REAL_HOSTS.map(host => `{ host: '${host}', free: 1 }`).join(', ')}]`;
  const probe = (module: string) => [
    `const { mock } = await import('bun:test');`,
    `const { mkdirSync, writeFileSync } = await import('node:fs');`,
    `const { join } = await import('node:path');`,
    `const factsMod = ${JSON.stringify(join(wt, 'src/kit/resource-facts/index.js'))};`,
    `const liveMod = ${JSON.stringify(join(wt, 'src/kit/gate-desk/live.js'))};`,
    `const jfMod = ${JSON.stringify(join(wt, 'src/kit/gate-desk/judge-fleet.js'))};`,
    `const REAL = ${JSON.stringify(REAL_HOSTS)};`,
    `const FACTS = REAL.map((host) => ({ host, source: 'ledger', state: 'active', ncpu: 32, load1: 1, memAvailGb: 64, loadAt: new Date(${NOW}).toISOString() }));`,
    `const realFacts = await import(factsMod);`,
    `mock.module(factsMod, () => ({ ...realFacts, resourceFacts: () => ({ hosts: FACTS }) }));`,
    `const realLive = await import(liveMod);`,
    `mock.module(liveMod, () => ({ ...realLive, liveRoom: () => ${roomList} }));`,
    `const realJf = await import(jfMod);`,
    `mock.module(jfMod, () => ({ ...realJf, liveJudgeFleet: () => ({ bodies: ${roomList} }) }));`,
    `const snapDir = join(${JSON.stringify(root)}, 'loop-agents/guardian');`,
    `mkdirSync(snapDir, { recursive: true });`,
    'writeFileSync(join(snapDir, \'stage-slots.json\'), JSON.stringify({ at: new Date(' + STALE_AT + ').toISOString(), stages: { review: { cap: 2 }, judge: { cap: 3 } } }));', // 출처: #1920 — 칸 FAIL-STRUCT-F4B00A0F49D045828A12-1904 재발 실패의 C1 fixture · cap 2/3·host 5는 절단 시연용 fixture 값(정책 상수 아님)
    `const { liveFleetRoom } = await import(${JSON.stringify(module)});`,
    `console.log(JSON.stringify(liveFleetRoom(${JSON.stringify(root)}, ${NOW})));`,
  ].join('\n');
  const run = (module: string) => {
    writeFileSync(runner, probe(module));
    const proc = Bun.spawnSync(['bun', 'run', runner], { cwd: wt, stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) throw Error('E1 probe failed: ' + proc.stderr.toString().slice(0, 400));
    return JSON.parse(proc.stdout.toString()) as { review: string[]; judge: string[] };
  };
  try {
    const source = readFileSync(fleetPath, 'utf8');
    if (!source.includes(GATE_ANCHOR) || !source.includes(CAP_ANCHOR)) throw Error('E1 mutation anchor missing in fleet.ts');
    // Baseline: the repaired fleet.ts reads the unreadable snapshot as unreadable — rooms pass through.
    expect(run(fleetPath)).toEqual({ review: REAL_HOSTS, judge: REAL_HOSTS });
    // The mutation restores the pre-repair collapse: an unreadable snapshot reads as capacity zero.
    writeFileSync(mutatedCopy, source.replace(GATE_ANCHOR, 'return 0;'));
    expect(run(mutatedCopy)).toEqual({ review: [], judge: [] });
  } finally {
    rmSync(mutatedCopy, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
