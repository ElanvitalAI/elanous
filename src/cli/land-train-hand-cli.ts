// LAND-HAND-SYSTEM-COMPARE doors (src/land-graph/train/hand-compare.ts):
//   eln land train hand-verdict <pr> --head <40hex> --verdict green|red --source <text>   one row ⊕ the system's cheap-check for that head
//     (every RED · a GREEN only inside land-train.yaml#hand_compare_sample_pct by PR number)
//   eln land train compare [--json]                                                         same-head pairs · agreement · disagreements
// The hand line calls hand-verdict in the background right before it lands (green) and when its check ends RED (red). The command
// never waits on the train: a desk or git failure becomes `registered: false` with the reason, and the exit code stays 0.
import type { Command } from 'commander';

const HEAD = /^[0-9a-f]{40}$/;

export function registerLandTrainHandCommands(train: Command): void {
  train.command('hand-verdict').argument('<pr>')
    .requiredOption('--head <sha>', 'the 40-hex head the hand line judged')
    .requiredOption('--verdict <v>', 'green (about to land) | red (its check failed)')
    .option('--source <text>', 'which hand line', process.env.ELANOUS_TRACK ?? 'hand')
    .option('--json')
    .description('record the hand line\'s verdict for PR@head and ask the system\'s cheap-check for the same head (never waits · never lands)')
    .action(async (pr: string, o: { head: string; verdict: string; source: string; json?: boolean }) => {
      const n = Number(pr);
      if (!Number.isInteger(n) || n <= 0 || !HEAD.test(o.head) || (o.verdict !== 'green' && o.verdict !== 'red')) {
        console.error('land train hand-verdict: need <pr> · --head <40 hex> · --verdict green|red'); process.exitCode = 2; return;
      }
      const { livePaths, trainPolicyReader } = await import('../land-graph/train/live.js');
      const { appendRow, liveMain, registerHandVerdict } = await import('../land-graph/train/hand-compare.js');
      const paths = livePaths();
      // An unreadable policy compares only the hand REDs (0 % of the GREENs): the lane the sample protects stays untouched.
      let samplePct = 0;
      try { samplePct = trainPolicyReader(paths.stateRoot)().handCompareSamplePct ?? 0; } catch { /* only REDs */ }
      const row = registerHandVerdict({ pr: n, head: o.head, verdict: o.verdict, source: o.source, main: liveMain(paths.repo), now: new Date(), samplePct }, () => {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const live = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
        const desk = require('../kit/gate-desk/index.js') as typeof import('../kit/gate-desk/index.js');
        return { store: live.liveDeskStore(paths.stateRoot), kinds: live.loadJobKinds(), submit: desk.submit };
      });
      try { appendRow(paths.ledgerFile, row); } catch (e) { console.error(`land train hand-verdict: ledger row not written: ${String(e)}`); }
      console.log(o.json ? JSON.stringify(row)
        : `#${n}@${o.head.slice(0, 12)} hand ${row.verdict} · ${row.registered ? `system check ${row.job}` : `not compared: ${row.why}`}`);
    });
  train.command('compare').option('--json').option('--hours <n>', 'ledger window', '24')
    .description('pair the hand line\'s verdicts with the system\'s on the same head (agreement · system-green-hand-red · hand-green-system-red)')
    .action(async (o: { json?: boolean; hours: string }) => {
      try {
        const { livePaths } = await import('../land-graph/train/live.js');
        const { compareHandSystem, formatCompare } = await import('../land-graph/train/hand-compare.js');
        const { readLedgerTail } = await import('./land-train-cli.js');
        const { liveDeskStore } = await import('../kit/gate-desk/live.js');
        const { headCompareVerdict } = await import('../kit/gate-desk/cheap-check.js');
        const paths = livePaths();
        const since = new Date(Date.now() - Math.max(1, Number(o.hours) || 24) * 3_600_000).toISOString();
        const rows = readLedgerTail(paths.ledgerFile, 64 * 1024 * 1024).split('\n').flatMap(line => { // not-policy: read size
          try { const r = JSON.parse(line) as Record<string, unknown>; return typeof r.at === 'string' && r.at >= since ? [r] : []; } catch { return []; }
        });
        const store = liveDeskStore(paths.stateRoot);
        const report = compareHandSystem(rows, (pr, head, main) => headCompareVerdict(store, pr, head, main));
        console.log(o.json ? JSON.stringify(report) : formatCompare(report));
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
