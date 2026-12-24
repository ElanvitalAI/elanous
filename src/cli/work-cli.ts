import type { HqDeps } from '../hq/hq.js';
import type { Command } from 'commander';
import type { ElsRequest } from '../els/protocol.js';

/** CLI-WORKER-SOCKET-COMMANDS — `work workers <pane> --send|--steer|--answer` → the els `cli-worker` request, or the refusal line. */
export function cliWorkerSocketRequest(pane: string | undefined, o: { send?: string; steer?: string; answer?: string }): Extract<ElsRequest, { op: 'cli-worker' }> | string {
  const given = (['send', 'steer', 'answer'] as const).filter(key => o[key] !== undefined);
  if (given.length !== 1) return 'give exactly one of --send <text> · --steer <text> · --answer allow|deny';
  if (!pane) return 'a CLI worker pane is required (the pane `els new` with cli answered)';
  const action = given[0]!;
  if (action === 'answer') {
    if (o.answer !== 'allow' && o.answer !== 'deny') return '--answer takes allow or deny';
    return { op: 'cli-worker', action, pane, allow: o.answer === 'allow' };
  }
  const text = o[action] ?? '';
  if (!text.trim()) return `--${action} needs text`;
  return { op: 'cli-worker', action, pane, text };
}

/**
 * CLI-LAZY-IMPORT — the `eln work …` command group on its own registrar.
 * The light entry (src/light-cli.ts) registers only this group for `work`, so a hand's
 * `work next` · `work who` · `work hq-tool` never loads src/index.ts and its full registry.
 * Every action loads its implementation with a dynamic import at run time — keep it that way:
 * a static import here is paid by every `eln work …` call (guard: src/cli/cli-lazy-import.test.ts).
 */
export function registerWorkCommands(program: Command, hqDeps?: HqDeps): void {
  const workCmd = program.command('work').description('PULL work: claim your next READY cell');
  // CELL-DOOR-PROOF-SCAFFOLD — `eln work cell new|check|proof-gaps` (graphs/policies/cell-door.yaml · the PR carries its proof scenes).
  (require('../kit/cell-door/index.js') as typeof import('../kit/cell-door/index.js')).registerCellCommands(workCmd);
  workCmd.command('next').description('Claim the next READY cell from the federation hand pool: P0/priority cells in any space → your space board → other spaces (borrow · pool.lend) · WIP 1 counts active cells only — cells waiting on a verdict/receipt/HOLD do not block (exit 4 = continue your active cell) · exit 3 = 일감 0')
    .option('--scope <space>', 'coordinator scope (default: your seat\'s coordinator)')
    .option('--seat <seat>', 'calling seat (default: ELANOUS_TRACK, then this directory\'s seat)')
    .option('--version <v>', 'checklist version (default: every active board — the working board first, then the scheduled boards in release order)')
    .option('--json', 'JSON result')
    .action(async (opts: { scope?: string; seat?: string; version?: string; json?: boolean }) => {
      process.exitCode = await (await import('../steward/space/work-next-cli.js')).runWorkNextCli(opts);
    });
  workCmd.command('hand-model').description('Read the model recorded by the calling session').action(async () => {
    const model = (await import('../kit/work-pull/hand-model.js')).localHandModel();
    if (model) console.log(model);
  });
  workCmd.command('claim <cell>').description('Claim ONE named cell — a request at DSP\'s assign door (the same rules as `work next`: WIP 1 first · ready · single writer · area) · never a different cell · an umbrella/decision cell is refused (not work) · exit 0 claimed · 4 continue your own cell · 3 not claimable (why) · 2/5 refused')
    .option('--seat <seat>', 'calling seat (default: ELANOUS_TRACK, then this directory\'s seat)')
    .option('--version <v>', 'checklist version (default: the first walked board that carries the cell)')
    .option('--scope <space>', 'coordinator scope (default: your seat\'s coordinator)')
    .option('--json', 'JSON result')
    .action(async (cell: string, opts: { seat?: string; version?: string; scope?: string; json?: boolean }) => {
      process.exitCode = await (await import('../kit/stage-ledger/work-claim-cli.js')).runWorkClaimCli(cell, opts);
    });
  workCmd.command('hq-tool <runtime>').description('(internal) REMOTE-HAND-HQ-STATE: run one ledger tool here for a remote hand reached through its wrapper — one JSON answer line')
    .requiredOption('--args-b64 <b64>', 'tool arguments: base64 of a JSON object')
    .option('--surface <surface>', 'the calling surface (tui · skill · chat · dashboard · mcp)', 'tui')
    .option('--request-id <id>', 'a write\'s request id: the same id again returns the first answer (no second write)')
    .action(async (runtime: string, opts: { argsB64: string; surface?: string; requestId?: string }) => {
      const { runHqToolDoor } = await import('../kit/remote-hand/hq-tool-door.js');
      const { formatHqDoorAnswer } = await import('../kit/remote-hand/hq-ledger.js');
      const { answer, exit } = await runHqToolDoor(runtime, { argsB64: opts.argsB64, ...(opts.surface ? { surface: opts.surface } : {}), ...(opts.requestId ? { requestId: opts.requestId } : {}) });
      const { writeStdoutJson } = await import('./stdout-json.js');
      await writeStdoutJson(formatHqDoorAnswer(answer));
      process.exitCode = exit;
    });
  workCmd.command('priority [entries...]').description('Show or set federation.priorityOrder — the OP pulse ranking of pool P0 work (cell ids or id/title substrings, e.g. demo main-red land)')
    .option('--clear', 'Back to the default (P0 by version then age)')
    .option('--by <seat>', 'who set it (default: ELANOUS_TRACK or OP)')
    .option('--json', 'JSON output')
    .action(async (entries: string[], opts: { clear?: boolean; by?: string; json?: boolean }) => {
      process.exitCode = (await import('../steward/space/work-next-cli.js')).runWorkPriorityCli(entries ?? [], opts);
    });
  workCmd.command('roster [ids...]').description('Show or set OP\'s roster rank for a version (cell ids in rank order) — `work next` claims roster cells in this order, then by priority · reserve («[예비 …]») only when no roster cell is claimable')
    .option('--version <v>', 'checklist version (default: current dev)')
    .option('--by <seat>', 'who set it (default: ELANOUS_TRACK or OP)')
    .option('--json', 'JSON output')
    .option('--hq-override', 'Override the HQ lease check and log the override')
    .action(async (ids: string[], opts: { version?: string; by?: string; json?: boolean; hqOverride?: boolean }) => {
      process.exitCode = (await import('../kit/work-pull/roster-cli.js')).runWorkRosterCli(ids ?? [], opts, hqDeps);
    });
  workCmd.command('block <cell>').description('My cell waits on another seat (approval · HOLD · decision): park it on my coordinator\'s board as blocked-on:<seat> (lease released · one exception mail to that seat\'s coordinator) — then run `eln work next`. The cell comes back to me first when that seat answers.')
    .requiredOption('--on <seat>', 'the seat the cell waits on (e.g. RES)')
    .requiredOption('--reason <text>', 'one line: what it waits for')
    .option('--kind <kind>', 'what it waits for: question (default) · approval · decision · receipt · hold — a return (wip-return · not-mine · assign-check) is refused: use `eln work release <cell>`')
    .option('--about <topic>', 'what the wait is about (mail steward table): assign · receipt · writer · launch-path · runner · board · money · security · irreversible · scope · other — runner (the existing runner\'s state · coordinates · raw output · receipt) and board (which board / owner is canonical) are answered at once from the ledgers whatever the awaited seat; money/security/irreversible/scope go to the awaited seat as a decision; the rest are answered by the table when it can')
    .option('--ref <ref>', 'what the wait is about, structured (repeatable): pr:<n> · run:<id> · cell:<id> — the runner lookup reads it', (v: string, acc: string[] = []) => [...acc, v])
    .option('--seat <seat>', 'calling seat (default: ELANOUS_TRACK, then this directory\'s seat)')
    .option('--version <v>', 'checklist version (default: the first active board that carries the cell)')
    .option('--json', 'JSON result')
    .action(async (cell: string, opts: { on?: string; reason?: string; kind?: string; about?: string; ref?: string[]; seat?: string; version?: string; json?: boolean }) => {
      process.exitCode = await (await import('../steward/space/work-next-cli.js')).runWorkBlockCli(cell, opts);
    });
  // QA-WRITER-STATE-DOOR (BLOCK-ANSWER-RUNNER-STATUS · 11-30 qa-retro) — «who writes this cell now · HEAD · raw output · may I take over».
  workCmd.command('pregate-done').description('(called by the pregate tool when it ends) HAND-DONE-AUTO-REPORT: mail the calling hand its result in one line (wakes it) · PASS also writes the hand/done fact (DSP) and pr:<N> evidence on its cell · exit 0 (2 = missing arguments)')
    .requiredOption('--pr <n>', 'PR number').requiredOption('--head <sha>', 'gate head SHA').requiredOption('--host <host>', 'gate host').requiredOption('--status <status>', 'gate status')
    .option('--receipt <path>', 'kept receipt lane').option('--fail <text>', 'failed step').option('--seat <seat>', 'caller seat (default ELANOUS_TRACK · ELANOUS_ACTOR · cwd seat)').option('--json', 'JSON line')
    .action(async (opts: { pr?: string; head?: string; host?: string; status?: string; receipt?: string; fail?: string; seat?: string; json?: boolean }) => {
      process.exitCode = await (await import('../kit/work-pull/pregate-report-live.js')).runPregateDoneCli(opts);
    });
  // HAND-PREGATE-RECEIPT-HQ-SYNC (0.4.11 P0) — a PASS lane kept on a hand host reaches HQ's PREGATE-GREEN (verified bytes).
  workCmd.command('pregate-receipt').description('(called by the pregate tool after it keeps a lane · forwarded to HQ for a remote hand) HAND-PREGATE-RECEIPT-HQ-SYNC: verify a PASS receipt ⊕ SUMMARY (sha256 · head · pr · host) and write it into HQ\'s PREGATE-GREEN lane · --collect = HQ pulls undelivered lanes from the world\'s worker hosts and prints the «손 PASS HQ 도착률» KPI · exit 0 delivered/already · 3 refused · 2 arguments')
    .option('--pr <n>', 'PR number').option('--head <sha>', 'full gate head SHA').option('--host <host>', 'gate host (lane suffix)')
    .option('--receipt-b64 <gz64>', 'gzip+base64 of receipt.json (bytes unchanged)').option('--summary-b64 <gz64>', 'gzip+base64 of SUMMARY.json')
    .option('--collect', 'HQ: pull PASS lanes the worker hosts kept but HQ lacks')
    .option('--from-host <host>', 'collect from this host (repeatable · default: world ledger worker hosts)', (v: string, acc: string[] = []) => [...acc, v])
    .option('--since-min <m>', 'collect window in minutes (default 180)')
    .option('--from-dir <dir>', 'collect from a PREGATE-GREEN dir on this disk (a mounted host root · repeatable · instead of ssh hosts)', (v: string, acc: string[] = []) => [...acc, v])
    .option('--not-delivered', 'record receipt-not-delivered (the pusher gave up)').option('--reason <text>', 'why it was not delivered')
    .option('--json', 'JSON line')
    .action(async (opts: import('../kit/work-pull/pregate-receipt-deliver-live.js').PregateReceiptCliOpts) => {
      process.exitCode = await (await import('../kit/work-pull/pregate-receipt-deliver-live.js')).runPregateReceiptCli(opts);
    });
  workCmd.command('who <cell>').description('Who runs this cell now: the writer and its lease age · open PRs · landed PRs · PREGATE-GREEN receipts (head · host · path) · runs (--ref run:<id>) → live / stale / none and the successor rule — the same lookup the run doctor answers `--about runner` blocks with')
    .option('--version <v>', 'checklist version (default: current working board)')
    .option('--ref <ref>', 'also read pr:<n> · run:<id> (repeatable)', (v: string, acc: string[] = []) => [...acc, v])
    .option('--seat <seat>', 'asking seat (its own writer claim is not «another runner»)')
    .option('--ready', 'for a launcher script: exit 6 while the cell waits for an earlier cell (predecessors · FLEET-GOAL-PREREQ-GATE)')
    .option('--json', 'JSON output')
    .action(async (cell: string, opts: { version?: string; ref?: string[]; seat?: string; ready?: boolean; json?: boolean }) => {
      const { liveWorkWho } = await import('../kit/mail-route/block-answer-live.js');
      const { liveWorkingVersion } = await import('../release-loop/working-version.js');
      // WORK-NEXT-ALL-ACTIVE-VERSIONS ① — no --version: the board the cell is on (working board first).
      const version = opts.version ?? (await import('../kit/work-pull/board-walk-live.js')).liveCellBoard(cell, { working: liveWorkingVersion().version }).version;
      const r = liveWorkWho(cell, { version, ...(opts.seat ?? process.env.ELANOUS_TRACK ? { by: opts.seat ?? process.env.ELANOUS_TRACK } : {}), ...(opts.ref?.length ? { refs: opts.ref } : {}) });
      const waitsFor = (await import('../kit/fleet-conductor/goal-prereq-live.js')).liveCellWaits(cell, version);
      if (opts.json) console.log(JSON.stringify({ cell, version, state: r.state, waitsFor, evidence: r.ev, lines: r.lines }));
      else for (const l of [...r.lines, ...(waitsFor.length ? [`waits for ${waitsFor.join(', ')} — do not launch it yet`] : [])]) console.log(l);
      process.exitCode = r.state === 'unknown' ? 5 : opts.ready && waitsFor.length ? 6 : 0;
    });
  workCmd.command('select <cell>').description('Select TA vs Hand tab (`kind: auto`) for a cell via graphs/policies/worker-selector.yaml and optionally record the outcome + reason in cell evidence')
    .option('--version <v>', 'checklist version (default: current working board)')
    .option('--kind <kind>', 'requested worker kind (default: auto)', 'auto')
    .option('--record', 'append/update the selection result and reason line in the cell evidence')
    .option('--by <seat>', 'attribution for --record (default: ELANOUS_TRACK or work-select)')
    .option('--json', 'JSON output')
    .action(async (cell: string, opts: { version?: string; kind?: string; record?: boolean; by?: string; json?: boolean }) => {
      process.exitCode = await (await import('../worker/selector-cli.js')).runWorkSelectCli(cell, opts);
    });
  // BROWSER-WORKER-ASIDE-EGO — `work browser run|providers|friction`: the Elanous browser worker door.
  (require('./browser-worker-cli.js') as typeof import('./browser-worker-cli.js')).registerBrowserWorkerCommands(workCmd);
  // WORKER-UNIFY-V2 census — every worker (local/VM hand tabs · ACP brains · harness children · Elans · missions · Pod · TA) as one
  // row, one idle count, one KPI line: the same join every supervisor reads (src/worker/census.ts).
  workCmd.command('workers [pane]').description('Every worker as one row — hand tabs (local and VM, ACP brains included) ⊕ the worker registry (harness children · Elans · missions · Pod · TA): one KPI line (idle · working · stalled · unobserved · per brain) and the idle order a cell goes to · <pane> with --send / --steer / --answer drives a CLI worker opened with `els new` cli through the els socket')
    .option('--json', 'JSON output')
    .option('--send <text>', 'CLI worker <pane>: start a turn with this text')
    .option('--steer <text>', 'CLI worker <pane>: redirect the running turn with this text')
    .option('--answer <allow|deny>', 'CLI worker <pane>: answer its open approval')
    .action(async (pane: string | undefined, opts: { json?: boolean; send?: string; steer?: string; answer?: string }) => {
      if (pane !== undefined || opts.send !== undefined || opts.steer !== undefined || opts.answer !== undefined) {
        const request = cliWorkerSocketRequest(pane, opts);
        if (typeof request === 'string') { console.error(`work workers: ${request}`); process.exitCode = 2; return; }
        const [{ requestEls }, { elsSocketPath }] = await Promise.all([import('../els/client.js'), import('../els/protocol.js')]);
        const answer = await requestEls(elsSocketPath(), request);
        (answer.exitCode === 0 ? console.log : console.error)(answer.message);
        process.exitCode = answer.exitCode;
        return;
      }
      const { liveWorkerCensus, formatKpiLine } = await import('../worker/census.js');
      const c = await liveWorkerCensus();
      if (opts.json) { const { panes: _panes, ...rest } = c; console.log(JSON.stringify(rest)); return; }
      console.log(formatKpiLine(c.kpi));
      if (c.sourceErrors.length > 0) console.log(`⚠ source read failed — counts below may be fewer facts, not the real total: ${c.sourceErrors.join(' · ')}`);
      for (const p of c.profiles) {
        if (p.state === 'done' || p.state === 'failed') continue;
        // brain per worker: the model id ⊕ «(desired)» when the pane reported none and the seat-model directive named it
        const brain = p.brain ? `${p.brain.family}/${p.brain.billing} ${p.brain.model}${p.brainFrom === 'directive' ? ' (desired)' : ''}` : '-';
        console.log(`${p.id.padEnd(28)} ${p.body.padEnd(13)} ${p.state.padEnd(14)} ${brain.padEnd(52)} ${(p.host ?? 'local').padEnd(8)} ${p.cell ?? ''}`);
      }
      for (const u of c.unobserved) console.log(`${u.seat.padEnd(28)} hand          unobserved     -                          ${u.host}`);
      if (c.assignable.length) console.log(`assign order: ${c.assignable.map((p) => p.id).join(' → ')}`);
    });
  // WORKER-UNIFY-ONE-DOOR — «who is doing what»: the one assignment ledger (nexus cell-writer lease rows · worker ⊕ brain ⊕ host ⊕
  // door), and the door's stale-lease release (holder gone / idle past worker-fleet.yaml assign.stale_lease.holder_idle_min).
  workCmd.command('leases').description('Who is doing what — every live lease of the one assignment door (worker · brain · host · door · cell) · --release-stale closes leases whose holder is gone or idle (the same rule the door applies before it offers cells)')
    .option('--release-stale', 'close stale leases using the worker census or local fleet-batch holder liveness')
    .option('--json', 'JSON output')
    .action(async (opts: { releaseStale?: boolean; json?: boolean }) => {
      const { assignmentsNow, liveAssignParts, localFleetBatchLiveness, releaseStale, staleLeases } = await import('../worker/assign.js');
      const parts = liveAssignParts();
      if (!parts.policy) { console.error('eln work leases: graphs/policies/worker-fleet.yaml assign/profile block unreadable'); process.exitCode = 1; return; }
      const now = Date.now();
      const { liveWorkerCensus } = await import('../worker/census.js');
      const census = await liveWorkerCensus({ now });
      const stale = opts.releaseStale ? releaseStale(parts.store, census, now, parts.policy) : staleLeases(parts.store.read(), census, now, parts.policy, localFleetBatchLiveness());
      const live = assignmentsNow(parts.store.read(), now, parts.silenceMin);
      if (opts.json) { console.log(JSON.stringify({ live, stale, released: !!opts.releaseStale, sourceErrors: census.sourceErrors })); return; }
      console.log(`leases ${live.length} · door-written ${live.filter((l) => l.assignment).length} · stale ${stale.length}${opts.releaseStale ? ' (released)' : ''}`);
      for (const l of live) {
        const a = l.assignment;
        console.log(`${l.cell.padEnd(36)} ${l.version.padEnd(8)} ${(a?.worker ?? l.seat).padEnd(24)} ${(a?.brain ?? '-').padEnd(28)} ${(a?.host ?? '-').padEnd(10)} ${a?.door ?? 'pre-door'}`);
      }
      for (const s of stale) console.log(`stale ${s.lease.cell} (${s.lease.version}) · ${s.lease.seat} · ${s.why}`);
    });
  // BLOCK-AUTO-ANSWER ③ — the awaited seat answers its open blocks in a batch (the mail steward's table by pattern) or one by one.
  workCmd.command('answer [cells...]').description('Answer the open `work block` rows waiting on me: no args = list them by pattern (A WIP · B receipt · C writer · D launch path · E runner status · F canonical board · the rest = real decisions) · --pattern <A–F> --all = answer every block of that pattern by the mail steward table · <cell…> --text "<answer>" = my own answer (a ledger row bound to the block — it survives later cell changes)')
    .option('--to-me', 'blocks waiting on my seat (the default)')
    .option('--pattern <p>', 'A · B · C · D · E · F (the steward table pattern)')
    .option('--all', 'with --pattern: answer every matching block')
    .option('--text <answer>', 'with <cell…>: the answer text sent to the hand')
    .option('--release', 'with <cell…> --text: the cell goes to the pool (default: back to the hand first)')
    .option('--seat <seat>', 'answering seat (default: ELANOUS_TRACK, then this directory\'s seat)')
    .option('--json', 'JSON output')
    .action(async (cells: string[], opts: { toMe?: boolean; pattern?: string; all?: boolean; text?: string; release?: boolean; seat?: string; json?: boolean }) => {
      process.exitCode = await (await import('../kit/mail-route/block-answer-cli.js')).runWorkAnswerCli(cells ?? [], opts);
    });
  // HAND-RELEASE-SANITIZE — a shared hand returns its cell and itself to the pool (kit/hand-release · graphs/policies/hand-release.yaml).
  workCmd.command('release <cell>').description('Shared hand return ritual: claim → coordinator · unpushed work archived · worktrees removed · their processes stopped (exact PID) · cell mail forwarded · session reset requested')
    .option('--seat <seat>', 'the hand (default: ELANOUS_TRACK or the seat folder)')
    .option('--version <v>', 'checklist version (default: the board the cell is on — working board first, then the scheduled boards)')
    .option('--json', 'JSON report')
    .action(async (cell: string, opts: { seat?: string; version?: string; json?: boolean }) => {
      process.exitCode = await (await import('../kit/hand-release/live.js')).runWorkReleaseCli(cell, opts);
    });
  // DEV-REVIEW-COMMON — the review units the TA journey and the hand path share (graphs/review/*.yaml · src/kit/dev-review).
  const workReviewCmd = workCmd.command('review').description('Shared dev review (graphs/review): cell-review⊕pre-impl on a cell · post-impl on a PR\'s first pregate · same judge line as the judge butler');
  workReviewCmd.command('test-break').description('Review trusted PR tests against changed-line mutations in disposable copies (not an OS sandbox)')
    .option('--cwd <path>', 'repository root (default: current directory)')
    .requiredOption('--changed <file:line>', 'changed source line (repeatable)', (v: string, a: string[]) => [...a, v], [] as string[])
    .requiredOption('--test-file <file>', 'in-tree Bun test file (repeatable)', (v: string, a: string[]) => [...a, v], [] as string[])
    .action(async (opts: { cwd?: string; changed: string[]; testFile: string[] }) => {
      process.exitCode = (await import('../kit/quality/test-break-cli.js')).runTestBreakCli({ cwd: opts.cwd, changed: opts.changed, test: opts.testFile });
    });
  workReviewCmd.command('cell <cell>').description('cell-review@1 (doneCriterion: empty → write · weak → strengthen append-only · judge split) then pre-impl@1 (edges → FU cells now) — `work next` runs this detached on every claim')
    .option('--version <v>', 'checklist version (default: current dev)')
    .option('--dry-run', 'judge and record only — write nothing to the board')
    .option('--force', 'review again even when this criterion text was reviewed')
    .option('--json', 'JSON result')
    .action(async (cell: string, opts: { version?: string; dryRun?: boolean; force?: boolean; json?: boolean }) => {
      process.exitCode = await (await import('../kit/dev-review/live.js')).runCellReviewCli(cell, opts);
    });
  workReviewCmd.command('post <pr>').description('post-impl@1 on one PR: the judge\'s sign decision on its own facts before the judge (predicted refusal → one cell line · unmet edges → FU cells)')
    .option('--version <v>', 'checklist version (default: current dev)')
    .option('--dry-run', 'judge and record only — write nothing to the board')
    .option('--json', 'JSON result')
    .action(async (pr: string, opts: { version?: string; dryRun?: boolean; json?: boolean }) => {
      process.exitCode = (await (await import('../kit/dev-review/live.js')).runPostImplCli(Number(pr), opts)).code;
    });
  workReviewCmd.command('scan').description('first-pregate scan (graphs/triggers/dev-review-post-impl.yaml): post-impl@1 for each PR whose first receipt landed after the watermark')
    .option('--version <v>', 'checklist version (default: current dev)')
    .option('--dry-run', 'judge and record only — write nothing to the board')
    .option('--json', 'JSON result')
    .action(async (opts: { version?: string; dryRun?: boolean; json?: boolean }) => {
      process.exitCode = await (await import('../kit/dev-review/live.js')).runPostImplScan(opts);
    });
}
