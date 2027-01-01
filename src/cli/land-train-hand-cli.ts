// LAND-HAND-SYSTEM-COMPARE doors (src/land-graph/train/hand-compare.ts):
//   eln land train hand-verdict <pr> --head <40hex> --verdict green|red --source <text>   one row ⊕ the system's cheap-check for that head
//     (no RED · a GREEN only inside land-train.yaml#hand_compare_sample_pct by PR number)
//     --evidence <result file>: a GREEN is then the system's ticket for this head (src/land-graph/train/hand-green.ts); a RED of the PR's own tests or
//     types takes this head off the line and starts its repair, also when the light check was green (HAND-RED-GETS-ITS-REPAIR)
//   eln land train compare [--json]                                                         same-head pairs · agreement · disagreements
// The hand line calls hand-verdict in the background right before it lands (green) and when its check ends RED (red). The command
// never waits on the train: a desk or git failure becomes `registered: false` with the reason, and the exit code stays 0.
import type { Command } from 'commander';

const HEAD = /^[0-9a-f]{40}$/;

/** The light check lets through what the check before landing finds: 1 January, 9 pull requests were red there and nobody was told. A held one stays with its holder. */
export async function repairOfRed(paths: import('../land-graph/train/live.js').LivePaths, pr: number, head: string, evidence: string): Promise<string> {
  const { readFileSync, appendFileSync } = await import('node:fs');
  const { readHandRed } = await import('../land-graph/train/hand-green.js'), red = readHandRed(readFileSync(evidence, 'utf8'), pr, head);
  if (typeof red === 'string') return `none: ${red}`;
  const { holdVerdict, holdsUnreadable, readHolds } = await import('../land-graph/land-graph.js'), holds = readHolds(paths.stateRoot);
  if (holdsUnreadable(holds)) return 'none: the holds cannot be read';
  if (holdVerdict(holds[String(pr)]).block) return 'none: it is held';
  const { fileQueueStore, landTrainQueuePath } = await import('../land-graph/train/queue.js'), { regateRepairs } = await import('../land-graph/train/regate-repair.js');
  const file = landTrainQueuePath(paths.stateRoot), note = (e: Record<string, unknown>) => { appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`); };
  return regateRepairs(paths.stateRoot, file, fileQueueStore(file), note, Date.now).tell({ pr, head, ...red }) ? 'asked for' : 'none: asked for before, or the line is busy';
}

export function registerLandTrainHandCommands(train: Command): void {
  train.command('hand-verdict').argument('<pr>')
    .requiredOption('--head <sha>', 'the 40-hex head the hand line judged')
    .requiredOption('--verdict <v>', 'green (about to land) | red (its check failed)')
    .option('--source <text>', 'which hand line', process.env.ELANOUS_TRACK ?? 'hand')
    .option('--evidence <file>', 'the result file of the check program: with it a GREEN is the system\'s ticket for this head, and it lands without a second check; a RED of its own tests or types starts its repair')
    .option('--json')
    .description('record the hand line\'s verdict for PR@head and ask the system\'s cheap-check for the same head (never waits · never lands)')
    .action(async (pr: string, o: { head: string; verdict: string; source: string; evidence?: string; json?: boolean }) => {
      const n = Number(pr);
      if (!Number.isInteger(n) || n <= 0 || !HEAD.test(o.head) || (o.verdict !== 'green' && o.verdict !== 'red')) {
        console.error('land train hand-verdict: need <pr> · --head <40 hex> · --verdict green|red'); process.exitCode = 2; return;
      }
      const { livePaths, trainPolicyReader } = await import('../land-graph/train/live.js');
      const { appendRow, liveMain, registerHandVerdict } = await import('../land-graph/train/hand-compare.js');
      const paths = livePaths();
      // An unreadable policy compares nothing, and so does a RED: the lane the sample protects stays untouched.
      let samplePct = 0;
      if (o.verdict === 'green') try { samplePct = trainPolicyReader(paths.stateRoot)().handCompareSamplePct ?? 0; } catch { /* nothing */ }
      let ticket: { ticket: true } | { noTicket: string } | undefined;
      if (o.evidence && o.verdict === 'green') {
        const { saveHandGreen } = await import('../land-graph/train/hand-green.js');
        let why: string | undefined; try { why = saveHandGreen(paths.stateRoot, { pr: n, head: o.head, source: o.source, evidence: o.evidence }); } catch (e) { why = `not kept: ${String(e).slice(0, 160)}`; }
        if (!why) {
          // Kept is not yet a ticket: a review that is still open, a file a person lands or an older result is said here, and asked again when it boards.
          const { liveHandGreens } = await import('../land-graph/train/live.js'), hand = liveHandGreens(paths), c = hand.compared();
          why = c.stopped ? `stopped: the desk measured ${c.wrong.length} of ${c.measured} of these GREENs RED (${c.wrong.join(' ')})` : hand.get(n, o.head) ? undefined : 'kept, no ticket now: its age, review, files, or a newer main or desk result';
        }
        ticket = why ? { noTicket: why } : { ticket: true };
      }
      let repair: string | undefined;
      if (o.evidence && o.verdict === 'red') try { repair = await repairOfRed(paths, n, o.head, o.evidence); } catch (e) { repair = `none: ${String(e).slice(0, 160)}`; }
      const row = registerHandVerdict({ pr: n, head: o.head, verdict: o.verdict, source: o.source, main: liveMain(paths.repo), now: new Date(), samplePct }, () => {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const live = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
        const desk = require('../kit/gate-desk/index.js') as typeof import('../kit/gate-desk/index.js');
        return { store: live.liveDeskStore(paths.stateRoot), kinds: live.loadJobKinds(), submit: desk.submit };
      });
      if (o.evidence && row.job) { const { noteHandCompare } = await import('../land-graph/train/hand-green.js'); try { noteHandCompare(paths.stateRoot, n, o.head, row.job); } catch (e) { console.error(`land train hand-verdict: ${String(e)}`); } }
      Object.assign(row, ticket, repair && { repair });
      try { appendRow(paths.ledgerFile, row); } catch (e) { console.error(`land train hand-verdict: ledger row not written: ${String(e)}`); }
      console.log(o.json ? JSON.stringify(row)
        : `#${n}@${o.head.slice(0, 12)} hand ${row.verdict} · ${row.registered ? `system check ${row.job}` : `not compared: ${row.why}`}${ticket ? ` · ${'ticket' in ticket ? 'a ticket for the system' : `no ticket: ${ticket.noTicket}`}` : ''}${repair ? ` · repair ${repair}` : ''}`);
    });
  train.command('ticket-cause').argument('<pr>').requiredOption('--why <text>', 'why the hand line\'s GREEN was wrong').requiredOption('--fix <sha>', 'the 40-hex commit on main that repairs it')
    .description('the tickets stopped because the desk found this GREEN RED: write its cause and its fix down · when every wrong one has both, the tickets go on')
    .action(async (pr: string, o: { why: string; fix: string }) => {
      const { livePaths, handGreenGit } = await import('../land-graph/train/live.js'), { noteTicketCause } = await import('../land-graph/train/hand-green.js'), paths = livePaths();
      const no = noteTicketCause(paths, handGreenGit(paths.repo), { pr: Number(pr), why: o.why, fix: o.fix });
      if (no) { console.error(`land train ticket-cause: ${no}`); process.exitCode = 1; } else console.log(`#${pr}: cause and fix written down`);
    });
  train.command('compare').option('--json').option('--hours <n>', 'ledger window', '24')
    .description('pair the hand line\'s verdicts with the system\'s on the same head (agreement · system-green-hand-red · hand-green-system-red)')
    .action(async (o: { json?: boolean; hours: string }) => {
      try {
        const { livePaths, liveHandGreens } = await import('../land-graph/train/live.js');
        const { compareHandSystem, formatCompare, wholeDeskVerdict } = await import('../land-graph/train/hand-compare.js');
        const { readLedgerTail } = await import('./land-train-cli.js');
        const { liveDeskStore } = await import('../kit/gate-desk/live.js');
        const paths = livePaths();
        const since = new Date(Date.now() - Math.max(1, Number(o.hours) || 24) * 3_600_000).toISOString();
        const rows = readLedgerTail(paths.ledgerFile, 64 * 1024 * 1024).split('\n').flatMap(line => { // not-policy: read size
          try { const r = JSON.parse(line) as Record<string, unknown>; return typeof r.at === 'string' && r.at >= since ? [r] : []; } catch { return []; }
        });
        const store = liveDeskStore(paths.stateRoot);
        const report = compareHandSystem(rows, (pr, head, main) => wholeDeskVerdict(store, pr, head, main));
        const t = liveHandGreens(paths).compared();
        console.log(o.json ? JSON.stringify({ ...report, tickets: t }) : `${formatCompare(report)}\nhand GREENs used as tickets, newest measured again: ${t.measured} · wrong ${t.wrong.length}${t.wrong.length ? ` (${t.wrong.join(' ')})` : ''} · conflicts with main ${t.conflicts} · unmeasured ${t.unmeasured} · ${t.stopped ? 'STOPPED' : 'on'}`);
      } catch (e) { console.error(`land train compare: ${String(e)}`); process.exitCode = 1; }
    });
  train.command('shadow').option('--count <n>', 'bounded batch size', '20').option('--hours <n>', 'lookback window in hours', '6').option('--json')
    .description('re-measure recent hand verdicts (newest first, GREEN and RED) on their hand main through cheap-check (never lands)')
    .action(async (o: { count: string; hours: string; json?: boolean }) => {
      const count = Number(o.count);
      const hours = Number(o.hours);
      if (!Number.isInteger(count) || count <= 0 || !Number.isFinite(hours) || hours <= 0) {
        console.error('land train shadow: need positive integer --count <n> and positive --hours <n>'); process.exitCode = 2; return;
      }
      try {
        const { livePaths } = await import('../land-graph/train/live.js');
        const { appendRow, shadowRemeasure } = await import('../land-graph/train/hand-compare.js');
        const { readLedgerTail } = await import('./land-train-cli.js');
        const paths = livePaths();
        const now = new Date();
        const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
        const rows = readLedgerTail(paths.ledgerFile, 64 * 1024 * 1024).split('\n').flatMap(line => { // not-policy: read size
          try { const r = JSON.parse(line) as Record<string, unknown>; return typeof r.at === 'string' && r.at >= since ? [r] : []; } catch { return []; }
        });
        const report = shadowRemeasure(rows, { count, hours, now }, () => {
          /* eslint-disable @typescript-eslint/no-require-imports */
          const live = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
          const desk = require('../kit/gate-desk/index.js') as typeof import('../kit/gate-desk/index.js');
          return { store: live.liveDeskStore(paths.stateRoot), kinds: live.loadJobKinds(), submit: desk.submit };
        });
        for (const row of report.rows) {
          try { appendRow(paths.ledgerFile, row); } catch (e) { console.error(`land train shadow: ledger row not written: ${String(e)}`); }
        }
        console.log(o.json ? JSON.stringify(report)
          : `shadow re-measure: submitted ${report.submitted}/${report.picked} (green ${report.green} · red ${report.red}) · skipped (no-main ${report.skippedNoMain} · measured ${report.skippedAlreadyMeasured} · active ${report.skippedActive})`);
      } catch (e) { console.error(`land train shadow: ${String(e)}`); process.exitCode = 1; }
    });
}
