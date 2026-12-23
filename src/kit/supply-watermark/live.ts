import { goalFactReader } from '../fleet-conductor/goal-facts.js';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { hqLocalHostName } from '../../hq/hq.js';
import { declaredHqHost } from '../../hq/declaration.js';
import { activeHolds, readHolds, holdOverTarget } from '../../hold-ledger/hold-ledger.js';
import { landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';
import { withPrivateFileLock } from '../../nexus/api/private-file-lock.js';
import { activeBoardVersion } from '../../ops-dashboard/current-version.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { releaseBoards, releaseLine } from '../../release-loop/release-line.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';
import { liveBrainDoor } from '../brain-door/index.js';
import { childResultOf, graphOpenedPrOf, parseBatchOut } from '../fleet-conductor/index.js';
import { liveDeps } from '../fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy, type PipelineFacts } from '../pipeline-check/index.js';
import { liveWorkerCensus, handsUnknown } from '../../worker/census.js';
import { pickHost } from '../resource-facts/index.js';
import { difficultyRulesOf, loadLlmPack } from '../resource-facts/llm-pack.js';
import {
  extractOpenPrCellIds,
  loadWatermarkPolicy,
  selectGoalsAcrossBoards,
  supplyPaths,
  supplyTick,
  type OpenPrRef,
} from './index.js';

import { formatSupplyWatermark, supplyHome } from './kpi.js';
type Reservation = { cells: string[]; files?: string[]; version: string; host: string; at: string; key: string; reason?: string; released?: boolean; shipped?: { cell: string; pr: number }[] };
const hostKey = (host: string): string => host.toLowerCase().split('.')[0] ?? '';

interface WatermarkWorld {
  now(): Date;
  census(): ReturnType<typeof liveWorkerCensus>;
  version(): string;
  boards?(working: string, lookahead: number): string[];
  openPrs?(): readonly OpenPrRef[];
  checklist: typeof listChecklist;
  conductor: typeof liveDeps;
  pick: typeof pickHost;
  brain(host: string): ReturnType<ReturnType<typeof liveBrainDoor>['ask']>;
}

export async function liveSupplyWatermark(stateRoot: string): Promise<string> {
  const hq = declaredHqHost();
  if (!hq || hostKey(hq) !== hostKey(hqLocalHostName())) return 'supply watermark: HQ only';
  return runSupplyWatermark(stateRoot, {
    now: () => new Date(), census: liveWorkerCensus, version: activeBoardVersion,
    boards: (_working, lookahead) => releaseBoards(lookahead, releaseLine(lookahead, { ledgerRoot: stateRoot })),
    openPrs: () => { try { return readOpenPrSnapshotFile(stateRoot, { slug: null, cwd: process.cwd() })?.prs ?? []; } catch { return []; } },
    checklist: listChecklist,
    conductor: liveDeps, pick: pickHost, brain: host => liveBrainDoor().ask({ role: 'implement', host }),
  });
}

export async function runSupplyWatermark(stateRoot: string, world: WatermarkWorld): Promise<string> {
  const policy = loadWatermarkPolicy();
  const dir = supplyHome(stateRoot);
  const census = await world.census().catch(() => null);
  return withPrivateFileLock(join(dir, 'tick.lock'), () => {
    const now = world.now();
    const pipeline = loadPipelineCheckPolicy();
    const snapshotPath = join(stateRoot, pipeline.run.stateDir, 'last.json');
    const facts = existsSync(snapshotPath) ? (JSON.parse(readFileSync(snapshotPath, 'utf8')) as { facts?: PipelineFacts }).facts : undefined;
    const age = now.getTime() - Date.parse(facts?.at ?? '');
    const fresh = age >= 0 && age <= policy.observation_max_age_min * 60_000 ? facts : undefined;
    const queuePath = landTrainQueuePath(stateRoot);
    const queue = parseQueue(readFileSync(queuePath, 'utf8')).length;
    const placed = fresh?.measures.placed_batches;
    const hosts = fresh?.hosts ?? [];
    const active = hosts.reduce((count, host) => count + Math.max(host.placed ? 1 : 0, host.batches ?? 0), 0);
    const batches = active > 0 ? active : placed === 0 && hosts.length && hosts.every(h => h.batches === 0) ? 0 : null;
    const version = world.version();
    const boardVersions = [...new Set(world.boards ? world.boards(version, policy.lookahead_boards) : [version])];
    const conductor = world.conductor({ input: { vars: { stateRoot } } });
    const reservations = join(dir, 'reservations.jsonl');
    const appendReservation = (row: Reservation) => appendFileSync(reservations, JSON.stringify(row) + '\n');
    const rows = existsSync(reservations) ? readFileSync(reservations, 'utf8').split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as Reservation) : [];
    const ledger = join(dir, 'ledger.jsonl');
    const confirmedKeys = new Set(existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { event: string; batchKey?: string; reason?: string })
      .filter(row => row.event === 'supply.fire')
      .map(row => row.batchKey ?? /(?:^| · )(supply-[a-f0-9]{20})$/u.exec(row.reason ?? '')?.[1]) : []);
    const appendLedger = (row: object) => appendFileSync(ledger, JSON.stringify(row) + '\n');
    const latestByBatch = new Map(rows.map(row => [row.key, row]));
    const current = [...latestByBatch.values()].filter(r => !r.released);
    const busyHosts = new Set<string>();
    const busyFiles = new Set<string>();
    const nominated = new Set<string>();
    const boards = boardVersions.map(v => ({ version: v, items: world.checklist(v, stateRoot).items }));
    const checklist = boards.flatMap(b => b.items);
    const openPrIds = extractOpenPrCellIds(world.openPrs?.() ?? []);
    const openCells = new Set(checklist.filter(cell => cell.status === 'yellow' && !cell.evidence?.trim()).map(cell => cell.id));
    const protectShipped = (row: Reservation, shipped: NonNullable<Reservation['shipped']>) => {
      for (const { cell, pr } of shipped) {
        const state = conductor.ports.prView(pr)?.state;
        if (state === 'CLOSED') continue;
        if (openCells.has(cell)) nominated.add(cell);
        if (state !== 'MERGED') for (const file of row.files ?? []) busyFiles.add(file);
      }
    };
    for (const row of current) {
      if (row.shipped) {
        protectShipped(row, row.shipped);
        continue;
      }
      const raw = conductor.ports.readBatch(row.host, row.key);
      const result = typeof raw === 'string' ? parseBatchOut(raw) : null;
      const neverRan = (raw !== null && typeof raw === 'object' && 'died' in raw && /^prelaunch\b/u.test(raw.died)) || result?.slots === 0
        || !!result && row.cells.every(id => result.envelopes.some(e => e.id === id && e.state === 'refused'));
      if (neverRan) {
        appendReservation({ ...row, released: true });
        busyHosts.add(hostKey(row.host));
        continue;
      }
      if (!confirmedKeys.has(row.key) && result?.envelopes.some(e => row.cells.includes(e.id) && e.state !== 'refused' && e.state !== 'planned')) {
        appendLedger({ event: 'supply.fire', status: 'fired', batchKey: row.key, version: row.version, at: now.toISOString(),
          count: row.cells.length, host: row.host, reason: `${row.reason ?? 'watermark'} · confirmed by fleet receipt` });
        confirmedKeys.add(row.key);
      }
      const terminal = new Set(['done', 'failed', 'refused', 'stopped', 'timeout']);
      if (result && row.cells.every(id => result.envelopes.some(e => e.id === id && terminal.has(e.state)))) {
        const shipped = result.envelopes.filter(e => row.cells.includes(e.id)).flatMap(e => {
          const pr = childResultOf(e.summary)?.pr ?? graphOpenedPrOf(e.summary, { id: e.id, world: 'ops' }, true)?.pr;
          return pr ? [{ cell: e.id, pr }] : [];
        });
        appendReservation({ ...row, shipped });
        protectShipped(row, shipped);
        busyHosts.add(hostKey(row.host));
        continue;
      }
      if (boardVersions.includes(row.version)) for (const id of row.cells) nominated.add(id);
      for (const file of row.files ?? []) busyFiles.add(file);
      busyHosts.add(hostKey(row.host));
    }
    const latest = join(dir, 'latest.json');
    const previous = existsSync(latest) ? JSON.parse(readFileSync(latest, 'utf8')) as {
      status: string; at: string; version: string; exhaustionKey?: string; exhaustionSent?: boolean;
    } : null;
    const exhaustionKey = previous?.version === version && previous.status === 'exhausted' && previous.exhaustionKey
      ? previous.exhaustionKey : `supply-watermark:${version}:${now.toISOString()}`;
    const handCount = census && !handsUnknown(census) ? census.kpi.working : null;
    const emptyLanes = fresh ? hosts.filter(h => h.capsules === 0 && (h.batches ?? 0) === 0).length : null;
    const green30m = fresh?.measures.pregate_greens_30m ?? null;
    let exhaustionSent = previous?.exhaustionKey === exhaustionKey && previous.exhaustionSent === true;
    let batchKey: string | undefined;
    const result = supplyTick({
      queue, batches, pregate: fresh?.measures.pregate_waiting ?? null, hands: handCount, green30m, emptyLanes,
    }, policy, {
      goals: () => {
        const { raw } = loadLlmPack();
        if (!raw) throw new Error('hot-file policy unreadable');
        const holds = readHolds(stateRoot, now);
        const heldPaths = checklist.filter(cell => holdOverTarget(holds, cell.id, now)).flatMap(supplyPaths);
        const explicitPaths = activeHolds(holds, now).flatMap(hold => hold.cells).filter(target => target.includes('/'));
        return selectGoalsAcrossBoards(
          boards,
          [...difficultyRulesOf(raw).hotFiles, ...busyFiles, ...heldPaths, ...explicitPaths],
          id => nominated.has(id) || openPrIds.has(id) || !!holdOverTarget(holds, id, now),
          policy.batch_cells,
        );
      },
      place: (goals, reason) => {
        if (!fresh || handCount === null) return { host: null, detail: 'fleet or hand observations stale or missing' };
        const idle = new Set(fresh.idleHosts.filter(h => !busyHosts.has(hostKey(h)) && !Object.entries(census!.kpi.byHost).some(([name, count]) => hostKey(name) === hostKey(h) && count.working > 0) && hosts.some(x => hostKey(x.host) === hostKey(h) && x.capsules === 0)).map(hostKey));
        if (!idle.size) return { host: null, detail: 'no observed empty hand host' };
        const host = world.pick('hand-placement', { exclude: conductor.ports.hosts('hand-placement').filter(h => !idle.has(hostKey(h)) || conductor.ports.preemptible?.(h)), recordDispatch: false }).host;
        if (!host || !idle.has(hostKey(host)) || conductor.ports.preemptible?.(host)) return { host: null, detail: 'guardian refused empty hand host' };
        const brain = world.brain(host);
        if (!brain.ok) return { host: null, detail: brain.refused };
        const pin = conductor.ports.accountPin(host);
        if (!pin.env && !pin.account) return { host: null, detail: pin.why };
        // This door writes its own goal text: the cell body goes with it here too.
        const facts = goalFactReader(conductor.ports);
        const sent = goals.map(g => ({ ...g, goal: facts.text({ id: g.cell, version: g.version, picked: true }, g.goal) }));
        const cells = goals.map(g => g.cell);
        const key = 'supply-' + createHash('sha256').update(JSON.stringify([version, cells, now.toISOString()])).digest('hex').slice(0, 20);
        writeFileSync(join(dir, key + '.json'), JSON.stringify(sent, null, 2) + '\n');
        // Persist intent before the remote call. A lost SSH response can mean a successful detached launch.
        const reservation = { version, cells, files: goals.flatMap(g => g.files), host, at: now.toISOString(), key, reason };
        batchKey = key;
        appendReservation(reservation);
        const launch = conductor.ports.launch(host, key, sent, pin.env ?? { [conductor.policy.placement.account.env]: pin.account! });
        if (launch.notStarted) appendReservation({ ...reservation, released: true });
        return { host: launch.ok ? host : null, detail: launch.ok ? key : `${key} · ${launch.notStarted ? 'released' : 'reserved'} · ${launch.detail}` };
      },
      exhaust: () => {
        if (exhaustionSent) return;
        exhaustionSent = conductor.ports.mail(exhaustionKey, 'DSP', policy.exhaustion_to,
          `공급 고갈 · ${version} 큐 ${queue} · 공급 가능한 P0/P1 칸이 없습니다. BRD 공급 회의를 소집합니다.`);
      },
    });
    const row = { at: now.toISOString(), event: result.status === 'fired' ? 'supply.fire' : 'supply.watermark', version, batchKey, ...result };
    appendLedger(row);
    writeFileSync(latest + '.tmp', JSON.stringify({ ...row, ...(row.status === 'exhausted' ? { exhaustionKey, exhaustionSent } : {}) }) + '\n');
    renameSync(latest + '.tmp', latest);
    return formatSupplyWatermark(row);
  }, 'supply-watermark', true);
}
