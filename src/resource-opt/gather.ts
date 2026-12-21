// RESOURCE-OPT-HOURLY (L1) — the runtime reads behind the matching table. Every source is fail-soft: a source that
// cannot be read is named in `unmeasured` (shown in the prompt), never an empty list that looks like «no work».
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildMatchingTable, type CellIn, type JudgeIn, type MatchingTable, type PaneIn, type PrIn } from './matching-table.js';
import { loadSeatAssignPolicy } from '../seat/seat-assign-policy.js';
import { resourceOptDir } from './assignment-gate.js';

function run(command: string, args: readonly string[], timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, [...args], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, ...(env ? { env } : {}) }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

const short = (error: unknown): string => String((error as Error)?.message ?? error).split('\n')[0]!.slice(0, 60);

/** Read every source and build the table. Returns null when the listing names another HQ coordinator than `seat`. */
export async function gatherMatchingTable(opts: { seat: string; hqRoot?: string; now?: () => number; refused?: ReadonlyArray<{ cell: string; seat?: string }> }): Promise<MatchingTable | null> {
  const hqRoot = opts.hqRoot ?? join(homedir(), 'elanous-hq');
  const now = (opts.now ?? Date.now)();
  const unmeasured: string[] = [];
  const { resolveCurrentVersion } = await import('../ops-dashboard/current-version.js');
  // WORK-NEXT-AFTER-CUT — pair hands with the working board (after the current board's cut: the next scheduled one).
  const { workingBoardVersion } = await import('../release-loop/working-version.js');
  const version = workingBoardVersion(resolveCurrentVersion({ hqRoot }).version);

  let panes: PaneIn[] = [];
  let hqSeat = opts.seat;
  try {
    const { elanousInvocation } = await import('../instance/spawn-elanous.js');
    const args = ['side', 'ls', '--json'];
    const inv = elanousInvocation(args);
    const hit = await (await import('../kit/hq-query-gate/client.js')).hubRead(args, inv.env);
    if (hit?.status) throw new Error(hit.stderr);
    const listed = JSON.parse(hit?.stdout ?? await run(inv.command, inv.args, 30_000, inv.env)) as { hqCoordinatorSeat?: unknown; panes?: Array<{ seat?: unknown; status?: unknown }> };
    if (typeof listed.hqCoordinatorSeat === 'string' && listed.hqCoordinatorSeat.trim()) hqSeat = listed.hqCoordinatorSeat.trim().toUpperCase();
    panes = (listed.panes ?? []).flatMap((pane) => {
      const status = pane.status && typeof pane.status === 'object' ? pane.status as { state?: unknown; since?: unknown } : null;
      if (!status || typeof status.state !== 'string') return [];
      return [{ ...(typeof pane.seat === 'string' ? { seat: pane.seat } : {}), state: status.state, ...(typeof status.since === 'number' ? { since: status.since } : {}) }];
    });
  } catch (error) { unmeasured.push(`seats(${short(error)})`); }
  if (hqSeat !== opts.seat.toUpperCase()) return null;

  let cells: CellIn[] = [];
  let items: import('../release-loop/checklist.js').ChecklistItem[] = [];
  try {
    const { listChecklist } = await import('../release-loop/checklist.js');
    const { releaseLedgerRoot } = await import('../instance/resolve.js');
    items = listChecklist(version, releaseLedgerRoot()).items;
    cells = items.map((item) => ({ id: item.id, title: item.title, status: item.status, updatedAt: item.updatedAt,
      ...(item.owner ? { owner: item.owner } : {}), ...(item.priority ? { priority: item.priority } : {}),
      ...(item.evidence ? { evidence: item.evidence } : {}), ...(item.reserve === true ? { reserve: true as const } : {}), ...(item.updatedBy ? { updatedBy: item.updatedBy } : {}),
      ...(item.writer ? { writer: { seat: item.writer.seat, at: item.writer.at } } : {}),
      ...(item.predecessors?.length ? { predecessors: item.predecessors } : {}) }));
  } catch (error) { unmeasured.push(`checklist(${short(error)})`); }

  let prs: PrIn[] = [];
  try {
    const raw = JSON.parse(await run('gh', ['pr', 'list', '--state', 'open', '--limit', '300', '--json', 'number,headRefName,headRefOid,isDraft,title'], 30_000)) as
      Array<{ number: number; headRefName: string; headRefOid: string; isDraft: boolean; title: string }>;
    prs = raw.map((pr) => ({ number: pr.number, branch: pr.headRefName, headSha: pr.headRefOid, isDraft: pr.isDraft, title: pr.title }));
  } catch (error) { unmeasured.push(`prs(${short(error)})`); }

  let greenLanes: string[] = [];
  let judgeQueue: JudgeIn[] = [];
  try {
    const { PREGATE_GREEN_DIR, readGreenTriageSources, triageGreen } = await import('../release-loop/green-triage.js');
    greenLanes = existsSync(PREGATE_GREEN_DIR) ? readdirSync(PREGATE_GREEN_DIR) : [];
    const triage = triageGreen(version, items, readGreenTriageSources({ greenLanes: () => greenLanes }));
    const updated = new Map(items.map((item) => [item.id, Date.parse(item.updatedAt)] as const));
    judgeQueue = triage.rows.judge.map((row) => ({ id: row.id, owner: row.owner, sinceMs: updated.get(row.id) ?? now, ...(row.mergedPrs[0] ? { pr: row.mergedPrs[0] } : {}) }));
  } catch (error) { unmeasured.push(`judge-queue(${short(error)})`); }

  // STEWARD-RX-CURRENT-PLAN — maker ≠ judge by role: org-map role (eln org) ⊕ federation ladder parent.
  let isJudge: ((seat: string) => boolean) | undefined;
  try {
    const [{ isJudgeRole }, { loadOrgMap }, { loadFederationLadder }] = await Promise.all([
      import('../seat/hand-pool.js'), import('../org/org-map.js'), import('../msg/hand-raise-ladder.js')]);
    const org = loadOrgMap().org;
    let ladder: { parentOf(seat: string): string } | null = null;
    try { ladder = loadFederationLadder(); } catch { ladder = null; }
    isJudge = (seat) => isJudgeRole(seat, { roleOf: (s) => org.seats[s.toUpperCase()]?.role, ...(ladder ? { parentOf: (s: string) => ladder!.parentOf(s) } : {}) });
  } catch (error) { unmeasured.push(`org-roles(${short(error)})`); }

  // WORK-PULL-REACHES-ROSTER — the shared pull policy ⊕ OP's roster rank (unreadable policy → the pre-policy table, named).
  let pull: { policy: import('../kit/work-pull/index.js').PullPolicy; rosterRank?: ReadonlyMap<string, number> } | undefined;
  try {
    const pp = await import('../kit/work-pull/index.js');
    const { effectiveInstanceRoot } = await import('../instance/resolve.js');
    const live = pp.livePullPolicy();
    if (live.error) unmeasured.push(`pull-policy(${live.error.slice(0, 60)})`);
    else { const rank = pp.rosterRank(pp.readRoster(effectiveInstanceRoot()), version); pull = { policy: live.policy, ...(rank ? { rosterRank: rank } : {}) }; }
  } catch (error) { unmeasured.push(`pull-policy(${short(error)})`); }
  // SEAT-AREA-GUARD — seat roles ⊕ areas (graphs/policies/seat-roles.yaml) over the full checklist rows (body · done-when).
  // STEWARD-MATCHING-POOL-AND-PREDECESSOR-GUARD — the same live policy also gates ownership: a pool:false seat keeps its
  // own cells off the table (the coordinator lends via pool.lend when it chooses).
  let seatFit: ((seat: string, cellId: string) => { ok: boolean; area?: boolean }) | undefined;
  let isPoolSeat: ((seat: string) => boolean) | undefined;
  try {
    const sa = await import('../kit/seat-area/index.js');
    const live = sa.liveSeatRoles();
    if (live.error) unmeasured.push(`seat-roles(${live.error.slice(0, 60)})`);
    else isPoolSeat = (seat) => sa.isPoolSeat(seat, live.policy);
    const byId = new Map(items.map((item) => [item.id, item] as const));
    seatFit = (seat, cellId) => { const item = byId.get(cellId); return item ? sa.seatTakesCell(seat, item, live.policy) : { ok: true }; };
  } catch (error) { unmeasured.push(`seat-roles(${short(error)})`); }
  let writerWindowMs: number | undefined;
  try { writerWindowMs = loadSeatAssignPolicy().wip1.activeWindowMs; }
  catch (error) { unmeasured.push(`seat-assign-policy(${short(error)})`); }
  // SEAT-POOL-IDLE-IGNORES-WIP — seats holding an active work lease are never idle candidates or assign targets.
  let wipLeaseSeats: ReadonlySet<string> | undefined;
  try {
    const leaseMod = await import('../nexus/cell-writer-lease.js');
    const { effectiveInstanceRoot } = await import('../instance/resolve.js');
    wipLeaseSeats = leaseMod.activeWipSeats(leaseMod.fileLeaseStore(leaseMod.cellWriterLeasePath(effectiveInstanceRoot())).read(), now, leaseMod.writerLeaseSilenceMin());
  } catch (error) { unmeasured.push(`wip-leases(${short(error)})`); }
  return buildMatchingTable({ now, version, hqSeat, ...(writerWindowMs !== undefined ? { writerWindowMs } : {}), ...(wipLeaseSeats ? { wipLeaseSeats } : {}), ...(isJudge ? { isJudge } : {}), panes, cells, prs, greenLanes, judgeQueue, unmeasured, ...(opts.refused?.length ? { refused: opts.refused } : {}), ...(pull ? { pull } : {}), ...(seatFit ? { seatFit } : {}), ...(isPoolSeat ? { isPoolSeat } : {}) });
}

/** PREGATE-RESUBMIT-ORPHAN-HEAD — the steward's pregate rows alone (no els listing · checklist · org roles), live IO: every open
 *  PR (all pages, oldest first) ⊕ HQ PREGATE-GREEN lanes ⊕ the org map's seats → the gate desk · desk failure → the msg ledger.
 *  The pregate-receipt-collect tick runs it (`eln resource steward-pregate`). Wiring only — the rules are in steward-pregate-sweep. */
export async function runLivePregateSweep(reserveAt?: Date): Promise<import('./steward-pregate-sweep.js').PregateSweepIoResult> {
  const [sweep, live, { debug }, { openMsgStore }, { defaultMsgStorePath }] = await Promise.all([
    import('./steward-pregate-sweep.js'), import('./steward-live.js'), import('../debug/log.js'), import('../msg/msg-store.js'), import('../msg/msg-path.js')]);
  const withLedger = <T>(fn: (store: ReturnType<typeof openMsgStore>) => T): T => {
    const store = openMsgStore(defaultMsgStorePath());
    try { return fn(store); } finally { store.close(); }
  };
  const { publishPregates } = await import('./pregate-reservations.js');
  const { seatStateRoot } = await import('../seat/seat-identity.js');
  const { resRoot } = await import('../res-graphs/burst.js');
  return sweep.runPregateSweepIo({
    reserve: heads => publishPregates(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()), heads,
      reserveAt ?? new Date(), reserveAt ? 'scheduled' : 'deferred'),
    listPrs: async () => sweep.parseOpenPrPages(await run('gh', [...sweep.OPEN_PR_PAGES_ARGS], 60_000)),
    readGreenLanes: async () => {
      const { PREGATE_GREEN_DIR } = await import('../release-loop/green-triage.js');
      return sweep.readGreenLaneDir(PREGATE_GREEN_DIR);
    },
    knownSeats: async () => { const { loadOrgMap } = await import('../org/org-map.js'); return new Set(Object.keys(loadOrgMap().org.seats).map((s) => s.toUpperCase())); },
    maxNew: () => reserveAt ? 0 : live.readStewardRequestPolicy().pregateSweepMaxPerTick ?? 1,
    desk: live.liveStewardDeskSubmit(),
    post: (mail) => withLedger((store) => store.append(mail)),
    sent: live.msgStoreSentLookup((sql, args) => withLedger((store) => store.db.query(sql).all(...(args as (string | number)[])) as unknown[])),
    log: (event, data) => { try { debug.log('resource', event, data); } catch { /* fail-open */ } },
  });
}

export const RESOURCE_OPT_TRIGGER = 'trigger';

export const RESOURCE_OPT_PENDING = 'pending.json';

/**
 * On demand: the CLI writes the trigger; a running OP TUI picks it up and opens the assignment turn. With `table`
 * (LOOP-TRAFFIC R1's exception rows) that table is the turn's input instead of a fresh full gather.
 */
export function writeResourceOptTrigger(dir: string = resourceOptDir(), by = 'cli', table?: MatchingTable): string {
  mkdirSync(dir, { recursive: true });
  if (table) {
    const tmp = join(dir, `${RESOURCE_OPT_PENDING}.${process.pid}.tmp`);
    writeFileSync(tmp, `${JSON.stringify(table)}\n`);
    renameSync(tmp, join(dir, RESOURCE_OPT_PENDING));
  }
  const path = join(dir, RESOURCE_OPT_TRIGGER);
  writeFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), by })}\n`);
  return path;
}

/** Watch the trigger file (fs events, no polling). Returns a stop function; a directory that cannot be watched → no-op. */
export function watchResourceOptTrigger(onTrigger: () => void, dir: string = resourceOptDir()): () => void {
  try {
    mkdirSync(dir, { recursive: true });
    const watcher = watch(dir, (_event, name) => { if (String(name ?? '') === RESOURCE_OPT_TRIGGER) onTrigger(); });
    (watcher as { unref?: () => void }).unref?.();
    return () => { try { watcher.close(); } catch { /* already closed */ } };
  } catch { return () => {}; }
}

/** A pending exception table handed over by the traffic graph (consumed once), or null. */
export function takePendingTable(dir: string = resourceOptDir()): MatchingTable | null {
  const path = join(dir, RESOURCE_OPT_PENDING);
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { return null; }
  try { unlinkSync(path); } catch { /* another reader took it */ }
  try {
    const table = JSON.parse(text) as MatchingTable;
    return table && Array.isArray(table.rows) && typeof table.version === 'string' && table.summary ? table : null;
  } catch { return null; }
}
