// `eln hand workspace ensure|status|path|gc` — the one door to hand folders (kit hand-workspace · 대표 12-02).
// ensure : make <root>/<SEAT>/{work,tmp,logs,worktrees} on THIS host (remote doors run it over ssh in one line).
// status : this host's hand root · `--all-hosts` probes every registered host over ssh and records each seat folder in the
//          world ledger at HQ (kind hand-workspace · marker = registered · no marker = unregistered anomaly).
// path   : the worktree folder for a cell / PR by the naming rule (<id>-<yyyymmdd>).
// gc     : stale tmp entries of a seat through the macrophage hygiene pass (same policy · same window · never a second cleaner).
import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import {
  ensureHandWorkspace, handWorkspaceStatus, handWorktreePath, HAND_KINDS, LAYOUT_KEYS, HandWorkspaceError, shortHost,
  type HandKind, type HandWorkspaceStatus,
} from './index.js';

const out = (json: boolean | undefined, value: unknown, text: () => string) => { process.stdout.write(`${json ? JSON.stringify(value) : text()}\n`); };

function tmpStaleHours(): number {
  const { loadMacrophageHygienePolicy } = require('../reap/hygiene.js') as typeof import('../reap/hygiene.js');
  return loadMacrophageHygienePolicy().tmpGc.staleAgeHours;
}

function statusLines(s: HandWorkspaceStatus | { host: string; error: string }): string[] {
  if ('error' in s) return [`${s.host}: unreachable — ${s.error}`];
  return [
    `${s.host}: root ${s.root}${s.rootExists ? '' : ' (not made yet)'} · free ${s.freeMb ?? '?'}MB · seats ${s.seats.length} · unregistered ${s.unregistered.length}`
      + ` · outside root ${s.outsideRoot.map((o) => `${o.root}/ ${o.entries}`).join(' · ') || '0'}`,
    ...(s.rootChoice?.dataDisk === 'not-writable' ? [`  ⚠ data disk ${s.rootChoice.mount} is not writable — hand root fell back to ${s.root}`] : []),
    ...s.seats.map((x) => `  ${x.seat}: worktrees ${x.worktrees.length}${x.overWorktreeLimit ? ' (over limit)' : ''} · stale tmp ${x.staleTmp.length}`
      + ` · dirs ${Object.entries(x.dirs).filter(([, v]) => v).map(([k]) => k).join(',') || '-'}${x.cleanupProposals.length ? ` · propose cleanup ${x.cleanupProposals.length}` : ''}`),
    ...s.unregistered.map((u) => `  ⚠ unregistered ${u}`),
  ];
}

/** Probe one remote host's status over ssh (its installed eln). */
export function probeRemoteStatus(host: string, timeoutMs = 20_000): HandWorkspaceStatus | { host: string; error: string } {
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, '~/.local/share/elanous/bin/eln hand workspace status --json'],
    { encoding: 'utf8', timeout: timeoutMs });
  if (r.status !== 0) return { host, error: (r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n').pop()?.slice(0, 160) ?? 'ssh failed' };
  try { return JSON.parse(r.stdout.trim().split('\n').pop() ?? '') as HandWorkspaceStatus; } catch { return { host, error: 'status answer unreadable (older install?)' }; }
}

/** World-ledger rows for one host's status: a root row ⊕ one row per seat folder (registered) ⊕ one per unregistered folder. */
export function worldRowsFor(s: HandWorkspaceStatus, hostKey: string, at: string): import('../../resource-ledger/world-ledger-events.js').WorldActorEvent[] {
  const by = 'kit:hand-workspace';
  return [
    { event: 'world-actor', at, by, actor: { id: `hand-workspace:root@${hostKey}`, kind: 'hand-workspace', mode: 'owner', registered: true, host: hostKey,
      owner: 'RES', purpose: 'the one hand root of this host', meta: { root: s.root, freeMb: s.freeMb, seats: s.seats.length, unregistered: s.unregistered.length,
        outsideRoot: s.outsideRoot,
        rootSource: s.rootChoice?.source ?? null, dataDisk: s.rootChoice?.dataDisk ?? null, dataMount: s.rootChoice?.mount ?? null } } },
    ...s.seats.map((x) => ({ event: 'world-actor' as const, at, by, actor: { id: `hand-workspace:${x.seat}@${hostKey}`, kind: 'hand-workspace' as const, mode: 'owner' as const,
      registered: true, host: hostKey, owner: x.seat, purpose: `hand folder of ${x.seat}`,
      meta: { worktrees: x.worktrees.length, overLimit: x.overWorktreeLimit, staleTmp: x.staleTmp.length, cleanupProposals: x.cleanupProposals.length } } })),
    ...s.unregistered.map((u) => ({ event: 'world-actor' as const, at, by, actor: { id: `hand-workspace:${u.split('/').pop()}@${hostKey}`, kind: 'hand-workspace' as const,
      mode: 'discover' as const, host: hostKey, purpose: 'folder under the hand root not made by the kit', meta: { path: u } } })),
  ];
}

const CLEAN_SWITCH_YES = /^host-room\.yaml#(?:clean=1|clean_host=[a-z0-9._-]+)$/i;

/** `gc --worktrees` (HAND-WORKTREE-AGE-HYGIENE · kit reap/hand-wt-age): the host pass · `--last [--detach]` = the guardian's
 *  harvest (last receipt ⊕ free now) and the next pass started detached. One pass at a time (lock beside the receipt). */
export async function handWorktreeAgeGc(o: { fleetBelowGb?: string; last?: boolean; detach?: boolean; hqRoot?: string; hqHost?: string; apply?: boolean; json?: boolean; allowedBy?: string },
  /** another home folder, clock, processes and open PRs: a scene runs the whole command on its own folders */
  at: { home?: string; root?: string; host?: string; deps?: import('../reap/hand-wt-age.js').HandWtAgeDeps; source?: Parameters<typeof import('../reap/hygiene.js').runSourceWorktreePass>[1]; removedCwd?: Parameters<typeof import('../reap/hygiene.js').removedCwdProcesses>[1] } = {}): Promise<void> {
  const allowedBy = o.allowedBy?.trim() ?? '';
  if ((o.apply || o.detach) && !CLEAN_SWITCH_YES.test(allowedBy)) {
    process.stderr.write(allowedBy
      ? `hand workspace gc: removal refused — --allowed-by ${allowedBy} (requires host-room.yaml#clean=1 or host-room.yaml#clean_host=<host>)\n`
      : 'hand workspace gc: removal refused — --allowed-by is missing (host-room.yaml#clean=unknown)\n');
    o = { ...o, apply: false, detach: false, last: false };
  } else if (allowedBy) {
    o = { ...o, allowedBy };
  }
  const k = await import('../reap/hand-wt-age.js');
  const { effectiveInstanceRoot, isOperatingHouse, prodInstanceRoot } = await import('../../instance/resolve.js');
  const { handRoot } = await import('./index.js');
  const policy = k.loadHandWtAgePolicy();
  const below = o.fleetBelowGb === undefined ? undefined : Number(o.fleetBelowGb);
  if (below !== undefined && !(below > 0 && Number.isFinite(below))) { process.stderr.write('hand workspace gc: --fleet-below-gb needs a positive number\n'); process.exitCode = 1; return; }
  const root = at.root ?? handRoot(o.hqRoot ? { hqRoot: o.hqRoot } : {});
  const stateRoot = at.home ? prodInstanceRoot(at.home) : effectiveInstanceRoot(), deps = at.deps ?? k.liveHandWtAgeDeps;
  const receiptFile = k.handWtAgeReceiptPath(stateRoot);
  if (o.last) {
    const argv = [process.execPath, process.argv[1]!, 'hand', 'workspace', 'gc', '--worktrees', '--apply', '--json', ...(o.allowedBy ? ['--allowed-by', o.allowedBy] : []), ...(o.hqRoot ? ['--hq-root', o.hqRoot] : []), ...(o.hqHost ? ['--hq-host', o.hqHost] : []), ...(below ? ['--fleet-below-gb', String(below)] : [])];
    const a = o.detach ? k.answerAndStart({ root, receiptFile, argv, policy })
      : { schema: 'hand-wt-age-answer/1' as const, root, freeMbNow: k.liveHandWtAgeDeps.freeMb(root), last: k.readHandWtAgeReceipt(receiptFile), running: k.handWtAgeRunning(receiptFile, policy), started: false };
    out(o.json, a, () => `${a.root}: free ${a.freeMbNow ?? '?'}MB · last pass ${a.last ? `${a.last.at} ${a.last.mode} removed ${a.last.removed.length} salvaged ${a.last.salvaged.length} freed ${Math.round(a.last.freedBytes / 2 ** 20)}MB` : 'none'}`
      + `${a.running ? ' · a pass is running' : ''}${a.started ? ' · next pass started' : ''}`);
    return;
  }
  if (o.apply && !k.takeHandWtAgeLock(receiptFile, policy)) {
    out(o.json, { outcome: 'running', receiptFile }, () => 'another hand worktree pass is running on this host');
    return;
  }
  try {
    const { deletionListPath, openDeletionList } = await import('../reap/listed-first.js');
    const list = openDeletionList(deletionListPath(stateRoot), deps.now(), policy.listedForMin);
    const wholeHost = !!at.home || isOperatingHouse(stateRoot);
    const rawRecordsAtHq = process.env.ELANOUS_RECORDS_AT_HQ;
    const recordsAtHq = rawRecordsAtHq !== undefined
      ? new Set(rawRecordsAtHq.split(',').map(s => s.trim()).filter(s => /^fc-[a-zA-Z0-9_-]+$/.test(s)))
      : undefined;
    // HQ-HOLDS-IT-BEFORE-A-FOLDER-GOES: GitHub's copy can be deleted, HQ's cannot. No answer from HQ keeps the folder and names its commit.
    const heldAtHq = (commit: string): boolean => deps.heldAtHq?.(stateRoot, commit) ?? false, lacks = new Set<string>();
    const r = k.runHandWtAge({ root, apply: !!o.apply, policy, list, heldAtHq, ...(recordsAtHq ? { recordsAtHq } : {}), ...(below ? { fleetBelowMb: below * 1024 } : {}), ...(wholeHost ? { stateRoot } : {}), ...(at.home ? { homeDir: at.home } : {}) }, o.hqHost ? { ...deps, hqHost: () => o.hqHost! } : deps);
    const { declaredHqHost } = await import('../../hq/declaration.js');
    const { hqLocalHostName } = await import('../../hq/hq.js');
    const { homedir } = await import('node:os');
    const { loadSourceWorktreePolicy, runSourceWorktreePass, removedCwdProcesses } = await import('../reap/hygiene.js');
    const sourceWorktrees = wholeHost ? runSourceWorktreePass({
      home: at.home ?? homedir(), stateRoot, host: at.host ?? hqLocalHostName(), hqHost: o.hqHost ?? declaredHqHost(),
      apply: !!o.apply, nowMs: deps.now().getTime(), policy: loadSourceWorktreePolicy(), list, heldAtHq, onLacks: commit => lacks.add(commit),
    }, at.source) : [];
    if (o.apply) list.save(); // PREVIEW-WRITES-NOTHING: a preview starts no folder's hour
    for (const commit of r.hqLacks ?? []) lacks.add(commit);
    const seen = o.apply ? { ...r, waiting: [...list.waiting] } : r;
    const removedCwd = wholeHost ? removedCwdProcesses(at.host ?? hqLocalHostName(), at.removedCwd) : undefined;
    // HELD-SERVER-EMPTIES-ITS-BIN: a server closed for its disk gets no check, and only a check used to clear what checks threw away.
    const checkBin = o.apply && wholeHost ? (await import('../reap/check-bin.js')).emptyCheckBin(at.home ?? homedir()) : undefined;
    const receipt = { ...seen, ...(lacks.size ? { hqLacks: [...lacks] } : {}), ...(sourceWorktrees.length ? { sourceWorktrees } : {}), ...(removedCwd ? { removedCwd } : {}), ...(checkBin ? { checkBin } : {}) };
    if (o.apply) k.writeHandWtAgeReceipt(receiptFile, receipt);
    out(o.json, receipt, () => `${o.apply ? 'removed' : 'would remove'} ${r.removed.length} hand trees (salvaged ${r.salvaged.length}) of ${r.trees} · ${r.mode} mode (cutoff ${r.cutoff})`
      + ` · kept ${Object.entries(r.kept).map(([w, n]) => `${w} ${n}`).join(' · ') || '0'}${r.caches.length ? ` · caches ${r.caches.length}` : ''}${o.apply && list.waiting.length ? ` · listed now, deleted later ${list.waiting.length}` : ''}`
      + `${removedCwd ? removedCwd.processes.map(p => ` · removed cwd: ${p.host} pid ${p.pid} owner ${p.owner} age ${p.ageSeconds}s`).join('') + (removedCwd.errors.length ? ` · cwd inspection errors ${removedCwd.errors.length}` : '') : ''}`
      + `${checkBin?.started ? ` · thrown away by checks ${checkBin.folders} (deleted behind this pass)` : checkBin?.error ? ` · check bin stays: ${checkBin.error}` : ''}`
      + ` · free ${r.freeMbBefore ?? '?'} → ${r.freeMbAfter ?? '?'}MB${r.refused ? ` · REFUSED ${r.refused}` : ''}`);
    if (r.refused) process.exitCode = 1;
  } finally { if (o.apply) k.dropHandWtAgeLock(receiptFile); }
}

export function registerHandCommands(program: Command): void {
  const hand = program.command('hand').description('Hand folders (kit hand-workspace · graphs/policies/hand-workspace.yaml): one root per host, <root>/<SEAT>/{work,tmp,logs,worktrees}');
  // HAND-SPAWN-CLI: `eln hand spawn | stop` (kit hand-spawn · graphs/policies/hand-spawn.yaml).
  (require('../hand-spawn/cli.js') as typeof import('../hand-spawn/cli.js')).registerHandSpawnCommands(hand);
  hand.command('wrapper-refresh').description('Update remote hand wrappers on this host')
    .option('--seats-root <dir>').option('--json')
    .action(async (o: { seatsRoot?: string; json?: boolean }) => {
      const { dirname, join } = await import('node:path');
      const root = o.seatsRoot ?? join(dirname((await import('../../loops/msg-wake.js')).resolveSeatStateRoot()), 'seats');
      const rows = (await import('../remote-hand/wrapper-refresh.js')).refreshHandWrappers(root);
      out(o.json, rows, () => rows.map(r => [r.seat, r.changed ? 'changed' : 'skip', r.reason].join(' ')).join('\n'));
    });
  const ws = hand.command('workspace').description('ensure · status · path · gc — the only maker of hand folders');
  ws.command('take <ref>').description('Make one recorded job worktree for a branch or commit')
    .option('--seat <seat>', 'who is doing the work (default: OS user)').option('--purpose <text>', 'what the work is for (default: the ref)')
    .option('--hq-root <dir>').action(async (ref: string, o: { seat?: string; purpose?: string; hqRoot?: string }) => {
      const { takeJob } = await import('./job-worktree.js');
      let seat = o.seat;
      if (seat === undefined) { try { seat = (await import('node:os')).userInfo().username; } catch { seat = ''; } }
      const r = takeJob(ref, seat, o.purpose ?? `work on ${ref}`, process.cwd(), o.hqRoot ? { hqRoot: o.hqRoot } : {});
      if (!r.ok) { console.error(`refused: ${r.why}`); process.exitCode = 1; return; }
      if (r.line) console.log(r.line);
      console.log(r.path);
    });
  ws.command('done <path>').description('Finish a clean, idle job worktree only after its HEAD is on GitHub')
    .action(async (path: string) => {
      const { doneJob } = await import('./job-worktree.js');
      const r = doneJob(path, process.cwd());
      if (!r.ok) { console.error(`kept: ${r.why}`); process.exitCode = 1; return; }
      console.log(`removed ${r.path}`);
    });
  ws.command('ensure').description('Make (idempotent) this host\'s hand folders for a seat and print them')
    .requiredOption('--seat <seat>').option('--kind <kind>', `hand kind (${HAND_KINDS.join(' · ')})`, 'job').option('--hq-root <dir>', 'HQ folder (default ~/elanous-hq)').option('--json')
    .action((o: { seat: string; kind: string; hqRoot?: string; json?: boolean }) => {
      try {
        const r = ensureHandWorkspace({ seat: o.seat, kind: o.kind as HandKind, ...(o.hqRoot ? { hqRoot: o.hqRoot } : {}) });
        if (r.rootChoice.dataDisk === 'not-writable') process.stderr.write(`hand workspace: data disk ${r.rootChoice.mount} is not writable — hand root fell back to ${r.root}\n`);
        if (r.registeredNow) {
          try {
            const { registerWorldActorQuietly, localWorldHost } = require('../../resource-ledger/world-register.js') as typeof import('../../resource-ledger/world-register.js');
            const hostKey = localWorldHost();
            registerWorldActorQuietly({ id: `hand-workspace:${r.seat}@${hostKey}`, kind: 'hand-workspace', host: hostKey, owner: r.seat, purpose: `hand folder of ${r.seat}`, meta: { root: r.root, rootSource: r.rootChoice.source, dataDisk: r.rootChoice.dataDisk } }, 'kit:hand-workspace');
          } catch { /* registration is a record, never a stop */ }
        }
        out(o.json, r, () => [`${r.seat}@${r.host} ${r.created.length ? `made ${r.created.length}` : 'ready'} · free ${r.freeMb ?? '?'}MB`,
          `work ${r.workDir}`, `tmp ${r.tmpDir}`, `logs ${r.logsDir}`, `worktrees ${r.worktreesDir}`].join('\n'));
      } catch (e) {
        const code = e instanceof HandWorkspaceError ? e.code : 'error';
        out(o.json, { outcome: 'refused', code, message: e instanceof Error ? e.message : String(e) }, () => `refused (${code}): ${e instanceof Error ? e.message : String(e)}`);
        process.exitCode = code === 'disk-low' ? 75 : 1;
      }
    });
  ws.command('status').description('This host\'s hand root (seats · worktrees vs limit · stale tmp · unregistered · folders outside the root) · --all-hosts = every host, recorded in the world ledger')
    .option('--seat <seat>').option('--all-hosts', 'probe every registered host over ssh and record rows in the world ledger').option('--json')
    .action(async (o: { seat?: string; allHosts?: boolean; json?: boolean }) => {
      const stale = tmpStaleHours();
      const local = handWorkspaceStatus({ tmpStaleHours: stale, ...(o.seat ? { seat: o.seat } : {}) });
      if (!o.allHosts) { out(o.json, local, () => statusLines(local).join('\n')); return; }
      const { resourceFacts } = await import('../resource-facts/index.js');
      const { localWorldHost } = await import('../../resource-ledger/world-register.js');
      const { recordWorldEvents } = await import('../../resource-ledger/resource-ledger.js');
      const me = localWorldHost();
      const hosts = [...new Set(resourceFacts().hosts.map((h) => h.host))].filter((h) => h !== me && h !== shortHost());
      const rows: Array<HandWorkspaceStatus | { host: string; error: string }> = [{ ...local, host: me }, ...hosts.map((h) => {
        const r = probeRemoteStatus(h); return 'error' in r ? r : { ...r, host: h };
      })];
      const at = new Date().toISOString();
      const events = rows.flatMap((r) => ('error' in r ? [] : worldRowsFor(r, r.host, at)));
      try { if (events.length) recordWorldEvents(events); } catch (e) { process.stderr.write(`hand workspace: world ledger not written: ${e instanceof Error ? e.message : String(e)}\n`); }
      out(o.json, { hosts: rows, recorded: events.length }, () => [...rows.flatMap(statusLines), `recorded ${events.length} world rows`].join('\n'));
    });
  ws.command('migrate').description('Plan or move one legacy entry on this host after its seat has drained')
    .requiredOption('--entry <file>', 'JSON file containing source (absolute path), seat, and destination (work, tmp, logs, or worktrees)')
    .option('--hq-root <dir>').option('--apply-drained', 'Apply after finishing the seat’s work and pausing new launches').option('--json')
    .action(async (o: { entry: string; hqRoot?: string; applyDrained?: boolean; json?: boolean }) => {
      try {
        const { readFileSync } = await import('node:fs');
        const { migrateHandWorkspace } = await import('./migrate.js');
        const { source, seat, destination } = JSON.parse(readFileSync(o.entry, 'utf8'));
        if (typeof source !== 'string' || typeof seat !== 'string' || !LAYOUT_KEYS.includes(destination)) {
          throw new Error('Entry must supply source, seat, and a valid destination');
        }
        const result = migrateHandWorkspace({ source, seat, destination, hqRoot: o.hqRoot, drained: o.applyDrained });
        out(o.json, result, () => `${result.outcome}: ${result.source} → ${result.target}${result.reason ? ` · ${result.reason}` : ''}`);
        if (result.outcome === 'deferred') process.exitCode = 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        out(o.json, { outcome: 'refused', reason }, () => `Migration refused: ${reason}`);
        process.exitCode = 1;
      }
    });
  ws.command('path').description('The worktree folder for a cell / PR by the naming rule: <root>/<SEAT>/worktrees/<id>-<yyyymmdd>')
    .requiredOption('--seat <seat>').requiredOption('--id <id>', 'cell id or pr-<n>').option('--hq-root <dir>')
    .action((o: { seat: string; id: string; hqRoot?: string }) => {
      try { process.stdout.write(`${handWorktreePath(o.seat, o.id, o.hqRoot ? { hqRoot: o.hqRoot } : {})}\n`); }
      catch (e) { process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; }
    });
  ws.command('disk').description('What fills this server\'s disk, by kind. Reading only. A folder that could not be read is named, never counted as 0')
    .option('--kind <kind...>', 'read only these kinds (macrophage-hygiene.yaml disk_kinds)').option('--json')
    .option('--short-servers', 'ask every server under its disk line (host-room.yaml) and name the kind that grew since the reading before; the guardian starts this at each review')
    .action(async (o: { kind?: string[]; json?: boolean; shortServers?: boolean }) => {
      const { diskLines, loadDiskKindsPolicy, measureDiskKinds } = await import('./disk.js');
      try {
        if (o.shortServers) {
          // The fleet reading takes precedence over the local --kind filter.
          const { lookAtDisks, shortOfDisk } = await import('../../guardian/disk-look.js'), { loadRoomPolicy } = await import('../../guardian/host-room-table.js');
          const { liveSsh } = await import('../host-readiness/live.js'), { resourceFacts } = await import('../resource-facts/facts.js');
          const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
          const root = effectiveInstanceRoot(), now = new Date(), room = loadRoomPolicy(root), short = shortOfDisk(root, now, resourceFacts().hosts, room);
          const looks = await lookAtDisks(root, now, short, liveSsh, loadDiskKindsPolicy().overallSeconds * 1000 + room.probe_ms);
          out(o.json, looks, () => short.length ? short.map(host => `${host}: ${looks.hosts[host]!.said}`).join('\n') : 'No server is under its disk line.');
          return;
        }
        const measured = measureDiskKinds(loadDiskKindsPolicy(), o.kind ? { only: o.kind } : {});
        out(o.json, measured, () => diskLines(measured));
      } catch (e) { process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; }
    });
  ws.command('gc').description('Stale tmp entries of a seat through the macrophage hygiene pass (window ⊕ emergency disk rule) · --worktrees = every hand tree '
    + 'of this host past its age (macrophage-hygiene.yaml hand_wt_age · dirty → patch under _salvage first · pressure mode prunes build caches) · dry run unless --apply')
    .option('--seat <seat>', 'the seat whose stale tmp entries go (tmp pass)')
    .option('--worktrees', 'the host pass over every hand tree under this host\'s hand root (HAND-WORKTREE-AGE-HYGIENE)')
    .option('--test-folders', 'the host pass over folders finished tests left in /tmp and /var/tmp (macrophage-hygiene.yaml test_folders)')
    .option('--rented', 'with --test-folders, on a rented Linux server: more names and finished web builds too (macrophage-hygiene.yaml rented_name_prefixes, page_builds)')
    .option('--page-builds', 'old web builds of the work copies on a machine of our own: the list. With --apply they go only where host-room.yaml old_screens_host names it (--allowed-by)')
    .option('--last', 'with --worktrees: print the last pass receipt and free space now (the guardian\'s harvest)')
    .option('--detach', 'with --worktrees --last: also start the next pass (--apply) detached when none runs')
    .option('--allowed-by <text>', 'the host-room policy value authorizing worktree removal')
    .option('--hq-host <host>', 'HQ identity carried by the guardian host sweep')
    .option('--fleet-below-gb <n>', 'with --worktrees: finished fleet folders go too while less than this is free (HEAL gives the host\'s own line)')
    .option('--hq-root <dir>', 'HQ folder (default ~/elanous-hq)')
    .option('--apply').option('--json')
    .action(async (o: { fleetBelowGb?: string; seat?: string; worktrees?: boolean; testFolders?: boolean; pageBuilds?: boolean; rented?: boolean; last?: boolean; detach?: boolean; hqRoot?: string; hqHost?: string; apply?: boolean; json?: boolean; allowedBy?: string }) => {
      if (o.testFolders) { await (await import('../reap/test-folders.js')).testFoldersCommand(o); return; }
      if (o.pageBuilds) { await (await import('../reap/page-builds-door.js')).pageBuildsCommand(o); return; }
      if (o.worktrees) { await handWorktreeAgeGc(o); return; }
      if (!o.seat) { process.stderr.write('hand workspace gc: --seat <seat> (tmp pass) or --worktrees (hand tree age pass)\n'); process.exitCode = 1; return; }
      const seatName = o.seat;
      const { join } = await import('node:path');
      const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
      const h = await import('../reap/hygiene.js');
      const policy = h.loadMacrophageHygienePolicy();
      const s = handWorkspaceStatus({ tmpStaleHours: policy.tmpGc.staleAgeHours, seat: seatName });
      const seat = s.seats[0];
      const tmpEntries = (seat?.staleTmp ?? []).map((e) => ({ path: e.path, ageHours: e.ageHours, bytes: 0 }));
      const usedPct = s.freeMb === null ? 0 : (() => { try { const st = require('node:fs').statfsSync(s.root); return 100 - (Number(st.bavail) / Number(st.blocks)) * 100; } catch { return 0; } })();
      const removed: string[] = [];
      const receipt = h.runMacrophageHygienePass(
        {
          now: new Date(),
          diskUsedPct: usedPct,
          tmpEntries,
          worktrees: [],
          worktreeCursorFile: join(effectiveInstanceRoot(), 'loops', 'wt-hygiene-cursor.json'),
          ptyCandidates: [],
          hostGcEntries: [],
        },
        policy,
        o.apply ? h.createFilesystemHygieneActuators(() => false) : { removePath: (p) => { removed.push(p); return true; }, pruneWorktree: () => false, reapExactPid: () => false });
      out(o.json, { apply: !!o.apply, receipt, proposals: seat?.cleanupProposals ?? [] }, () =>
        `${o.apply ? 'removed' : 'would remove'} ${receipt.tmpGcRemoved.length} stale tmp${receipt.deferredTracks.includes('tmp-gc') ? ' (outside the maintenance window — deferred)' : ''}`
        + `${seat?.cleanupProposals.length ? ` · worktree cleanup proposals ${seat.cleanupProposals.length} (macrophage wt-hygiene removes clean stale ones)` : ''}`);
    });
  ws.command('wt-hygiene').description('Paginated shared-repo worktree hygiene (bounded scan per tick + skip expired scratchpads) · dry run unless --apply')
    .option('--repo <dir>', 'git repository path (defaults to local HQ bare repo)')
    .option('--cursor-file <path>', 'rotating scan cursor JSON file')
    .option('--scan-cap <n>', 'override wt_hygiene.max_scan_per_tick for this pass (positive integer)')
    .option('--heads-file <path>', 'newline-delimited open PR branch names or head SHAs')
    .option('--busy-file <path>', 'newline-delimited active process cwds or args')
    .option('--prune-missing', 'with --apply, also run git worktree prune for missing worktree directories')
    .option('--apply', 'remove eligible clean stale non-scratchpad worktrees')
    .option('--json', 'emit JSON report')
    .action(async (o: { repo?: string; cursorFile?: string; scanCap?: string; headsFile?: string; busyFile?: string; pruneMissing?: boolean; apply?: boolean; json?: boolean }) => {
      const { readFileSync } = await import('node:fs');
      const { homedir } = await import('node:os');
      const { join } = await import('node:path');
      const { DEFAULT_SEAT_STATE_SEGMENTS } = await import('../resource-facts/defaults.js');
      const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
      const { loadMacrophageHygienePolicy, scanAndCleanGitWorktreesPaged } = await import('../reap/hygiene.js');

      let parsedCap: number | undefined;
      if (o.scanCap !== undefined) {
        const trimmed = o.scanCap.trim();
        const num = Number(trimmed);
        if (!/^[1-9]\d*$/.test(trimmed) || !Number.isSafeInteger(num) || num <= 0) {
          process.stderr.write(`wt-hygiene: --scan-cap must be a positive integer (got ${JSON.stringify(o.scanCap)})\n`);
          process.exitCode = 1;
          return;
        }
        parsedCap = num;
      }

      if (o.apply && (o.headsFile !== undefined || o.busyFile !== undefined)) {
        process.stderr.write('wt-hygiene: --apply requires live open-PR and active-cwd verification; --heads-file and --busy-file are dry-run only\n');
        process.exitCode = 1;
        return;
      }

      try {
        const readLines = (p: string): string[] => readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const policy = loadMacrophageHygienePolicy();
        const repoPath = o.repo?.trim() || join(homedir(), DEFAULT_SEAT_STATE_SEGMENTS[0]!, 'repo.git');
        const cursorFile = o.cursorFile?.trim() || join(effectiveInstanceRoot(), 'loops', 'wt-hygiene-cursor.json');
        const receipt = scanAndCleanGitWorktreesPaged({
          repoPath,
          stateRoot: effectiveInstanceRoot(),
          policy,
          cursorFile,
          ...(parsedCap !== undefined ? { scanCap: parsedCap } : {}),
          ...(o.headsFile !== undefined ? { openHeads: new Set(readLines(o.headsFile)) } : {}),
          ...(o.busyFile !== undefined ? { busyPaths: readLines(o.busyFile) } : {}),
          pruneMissing: Boolean(o.pruneMissing),
          apply: Boolean(o.apply),
        });
        out(o.json, receipt, () =>
          `wt-hygiene: total=${receipt.totalRegistered} skippedScratchpads=${receipt.skippedExpiredScratchpads} eligible=${receipt.candidateCount} scanned=${receipt.scannedCount} cursor=${receipt.cursorStart}->${receipt.cursorNext}${receipt.pageCapped ? ' (paged)' : ''} ${o.apply ? 'removed' : 'wouldRemove'}=${receipt.removed.length}`);
      } catch (e) {
        process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
        process.exitCode = 1;
      }
    });
}
