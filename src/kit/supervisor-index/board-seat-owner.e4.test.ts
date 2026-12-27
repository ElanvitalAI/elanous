// BOARD-SEAT-OWNER (0.4.2 P1 · PR #40928 merged · renamed BOARD -> BRD) — Synthetic E4 verification covering:
//   (1) non-pool hand registration of BRD under OP (seat-roles.yaml + seatContract + federation ladder)
//   (2) ready-drought (L-SUPPLY) ownership by BRD when injected in the sim world (runFedSnapshotCli + liveTopBlocker + op-world.yaml + LEVERS)
//   (3) HQ-bus coordinator connection for BRD (busSpacesForSeat + busPost + busAck + busReaderSeen)
//   (4) Failure path 1 (mandatory): ready-drought absent -> BRD is NOT observed as owning the top blocker
//   (5) Failure path 2 (edge): concurrent registry sync -> zero duplicate BRD seat rows
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveTopBlocker, readLatestSnapshot, runFedSnapshotCli, saveSnapshot, snapshotDir } from '../../fed-observe/fed-observe-cli.js';
import type { FedSources, PaneIn } from '../../fed-observe/snapshot.js';
import { syncSeatRegistryFromEls } from '../../loops/msg-wake.js';
import type { SeatRegistryEntry } from '../../loops/seat-registry.js';
import { LEVERS } from '../../loops/throughput-controller.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { busAck, busPost } from '../../op-context-bus/bus.js';
import { busReaderSeen, busSpacesForSeat } from '../../op-context-bus/spaces.js';
import { parseTopBlockerPolicy } from '../top-blocker/index.js';
import { DEFAULT_ORG } from '../../org/org-map.js';
import { declaredSeatsOf, seatContract } from '../seat-area/contract.js';
import { loadSeatRoles } from '../seat-area/index.js';
import { leverOwnerRows } from './owners.js';

const repoRoot = resolve(import.meta.dir, '../../..');
const baseEpochMs = Date.UTC(2026, 10, 29, 11, 0, 0);
const oneMinuteMs = 60_000;
const oneDayMs = 86_400_000;

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSources(now: Date): FedSources {
  const ago = (minutes: number): string => new Date(now.getTime() - minutes * oneMinuteMs).toISOString();
  const workers = ['W-01', 'W-02', 'W-03', 'W-04'];
  const panes: PaneIn[] = [{
    seat: 'OP',
    coordinator: true,
    status: { state: 'WORKING' },
    build: { sha: 'cafe', desired: 'cafe' },
    unreadMail: { count: 22, oldestCreatedAt: ago(60) },
  }];
  return {
    now,
    installedSha: 'cafe',
    panes,
    pool: workers.map(seat => ({ seat, home: 'HND', state: 'idle' as const })),
    turns: [],
    errors: [],
    queues: [],
    mail: [],
    hands: [],
    blocks: [],
    landingFreeze: null,
    landHolds: [],
    commitments: { seat: 'OP', open: 1, overdue: 0, action: 0 },
    land: { lastAt: ago(5), landedToday: 3, pending: 1, mode: 'live' },
    judge: { queue: 12, medianWaitMin: 180 },
    loops: { windowMin: 60, ok: 10, goalNotMet: 0, failed: 0, stale: 0, running: 0, failing: [] },
    release: { version: '0.4.2', green: 40, yellow: 10, total: 50 },
    kpi: { landedPerHour: 0, opInboundPerHour: 30, idleWithWork: workers },
    openBlocks: null,
    unmeasured: [],
  };
}

async function runBlockerWorld(
  baseDir: string,
  now: Date,
  verdict: { verdict: string; lever: string; actor: 'machine' | 'op'; owner: string; sent: number } | null,
) {
  const fedRoot = join(baseDir, 'fed');
  const instanceRoot = join(baseDir, 'inst');
  const dir = snapshotDir(fedRoot);
  const policyText = readFileSync(join(repoRoot, 'graphs', 'policies', 'op-world.yaml'), 'utf8');
  mkdirSync(join(instanceRoot, 'loops'), { recursive: true });
  const rows = verdict
    ? [{
      at: now.toISOString(),
      verdict: verdict.verdict,
      lever: verdict.lever,
      signal: `sim ${verdict.verdict}`,
      actor: verdict.actor,
      owner: verdict.owner,
      sent: verdict.sent,
      inflight: 0,
      failed: 0,
    }]
    : [];
  writeFileSync(
    join(instanceRoot, 'loops', 'throughput-controller.jsonl'),
    rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''),
  );
  const out: string[] = [];
  await runFedSnapshotCli({}, {
    now: () => now,
    out: (line) => out.push(line),
    collect: async (n) => ({ sources: makeSources(n) }),
    save: (snap) => saveSnapshot(snap, dir),
    syncWaitingCases: () => {},
    syncBlockClock: () => null,
    topBlocker: (snap, results, n) => liveTopBlocker(snap, results, n, { fedRoot, instanceRoot, policyText }),
  });
  return {
    head: (out[0] ?? '').split('\n')[0] ?? '',
    top: readLatestSnapshot(dir)?.top ?? null,
  };
}

describe('BOARD-SEAT-OWNER (BRD) — E4 sim-world & failure paths', () => {
  test('E4: non-pool BRD is registered under OP, owns injected ready-drought (L-SUPPLY), and connects to HQ bus as coordinator', async () => {
    const now = new Date(baseEpochMs);

    // 1. Non-pool hand registration under OP
    const seatRoles = loadSeatRoles();
    const ladder = buildFederationLadder({ hq: 'OP', spaces: [], declared: declaredSeatsOf(seatRoles) });
    const contract = seatContract('BRD', { policy: seatRoles, ladder, defaultLeaseMin: 45, seatsRoot: '/x/hq' });
    expect([contract.registered, contract.kind, contract.pool, contract.scope, contract.handRaise]).toEqual([
      true,
      'hand',
      false,
      'OP',
      'OP',
    ]);

    // 2. Policy + lever ownership for ready-drought (L-SUPPLY)
    const kinds = parseTopBlockerPolicy(readFileSync(join(repoRoot, 'graphs', 'policies', 'op-world.yaml'), 'utf8')).kinds;
    const rows = leverOwnerRows(LEVERS, Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v.owner])));
    // BRD remains the seat address; the owner table displays its canonical lead name.
    expect(kinds['ready-drought']?.owner).toBe('BRD');
    expect(LEVERS['ready-drought'].owner).toBe('BRD');
    expect(rows).toContain('lever\tready-drought\tL-SUPPLY\tSUPPLY\tSUPPLY');

    // 3. Sim world injection of ready-drought -> BRD observed as top blocker owner
    const droughtRun = await runBlockerWorld(makeTempDir('board-drought-'), now, {
      verdict: 'ready-drought',
      lever: 'L-SUPPLY',
      actor: 'op',
      owner: 'BRD',
      sent: 0,
    });
    expect(droughtRun.top?.kind).toBe('ready-drought');
    expect(droughtRun.top?.owner).toBe('BRD');
    expect(droughtRun.head).toContain('owner BRD');

    // 4. HQ-bus coordinator connection
    expect(busSpacesForSeat('BRD', DEFAULT_ORG)).toEqual([
      { space: 'BRD', view: 'full' },
      { space: 'HQ', view: 'full' },
      { space: 'OP', view: 'addressed' },
    ]);
    const busRoot = makeTempDir('board-bus-');
    const posted = busPost(busRoot, { type: 'status', from: 'OP', body: 'supply sync check' }, { space: 'HQ', now: baseEpochMs });
    expect(posted.kind).toBe('posted');
    const entryId = posted.kind === 'posted' ? posted.entry.id : '';
    expect(busReaderSeen(busRoot, 'BRD', ['HQ'], baseEpochMs, oneDayMs)).toBe(false);
    busAck(busRoot, entryId, 'BRD', { space: 'HQ', now: baseEpochMs + oneMinuteMs });
    expect(busReaderSeen(busRoot, 'BRD', ['HQ'], baseEpochMs + 2 * oneMinuteMs, oneDayMs)).toBe(true);
  });

  test('Failure path 1 (mandatory): when ready-drought is NOT injected, BRD is NOT observed as owning the top blocker', async () => {
    const now = new Date(baseEpochMs);

    // Case A: no throughput verdict at all -> falls back to non-ready-drought blocker (not owned by BRD)
    const emptyRun = await runBlockerWorld(makeTempDir('board-no-drought-'), now, null);
    expect(emptyRun.top?.kind === 'ready-drought').toBe(false);
    expect(emptyRun.top?.owner === 'BRD').toBe(false);
    expect(emptyRun.head.includes('owner BRD')).toBe(false);

    // Case B: green-judge verdict injected instead -> owned by JUD, not BRD
    const judgeRun = await runBlockerWorld(makeTempDir('board-other-blocker-'), now, {
      verdict: 'green-judge',
      lever: 'L-GREEN-BATCH',
      actor: 'machine',
      owner: 'JUD',
      sent: 1,
    });
    expect(judgeRun.top?.kind).toBe('green-judge');
    expect(judgeRun.top?.owner).toBe('JUD');
    expect(judgeRun.head.includes('owner BRD')).toBe(false);
  });

  test('Failure path 2 (edge): concurrent registry synchronization never duplicates the BRD seat row', async () => {
    const dir = makeTempDir('board-registry-sync-');
    const registryPath = join(dir, 'seat-registry.json');
    const initial: SeatRegistryEntry = {
      address: 'BRD',
      host: 'local',
      wake: 'els',
      target: 'els:w0/t0/brd',
      replyBody: 'agent',
      optIn: true,
      runtime: 'eln',
    };
    writeFileSync(registryPath, JSON.stringify({ version: 1, seats: [initial] }));

    const livePanes = [
      { seat: 'BRD', address: 'w1/t1/p1', kind: 'eln' },
      { seat: 'OP', address: 'w1/t0/p0', kind: 'eln' },
    ];
    await Promise.all([
      Promise.resolve().then(() => syncSeatRegistryFromEls(livePanes, new Set(), { registryPath, seatStateRoot: dir })),
      Promise.resolve().then(() => syncSeatRegistryFromEls(livePanes, new Set(), { registryPath, seatStateRoot: dir })),
      Promise.resolve().then(() => syncSeatRegistryFromEls(livePanes, new Set(), { registryPath, seatStateRoot: dir })),
    ]);

    const persisted = JSON.parse(readFileSync(registryPath, 'utf8')) as { seats: SeatRegistryEntry[] };
    const brdRows = persisted.seats.filter(s => s.address === 'BRD');
    expect(brdRows.length).toBe(1);
    expect(brdRows[0]!.target).toBe('els:w1/t1/p1');

    // Subsequent sync is an idempotent no-op
    const repeat = syncSeatRegistryFromEls(livePanes, new Set(), { registryPath, seatStateRoot: dir });
    expect([repeat.written, repeat.changes]).toEqual([false, []]);
  });
});
