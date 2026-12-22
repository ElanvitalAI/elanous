// Reproduce the release failure through the actual task CLI with a fake launcher and isolated ledgers.
import { Command } from 'commander';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { TaskCard } from '../../../task-agent/task-hand.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testId = 'src/cli/tasks-cli.test.ts > TA-LAND-COUNT-FROM-LEDGER fails closed when the just-launched parent ledger is not ready';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-838446A1920AE3991411',
  title: 'Recovery ledger readiness and pinned failure identity',
  async run(ctx) {
    const root = ctx.universeRoot;
    setElanousConfigDir(root);
    const { registerTasksCommands } = await import('../../../cli/tasks-cli.js');
    const { writeTaskCards } = await import('../../../task-agent/task-hand.js');
    const { runLedgerPath } = await import('../../../self-implement/run-ledger.js');
    const { failures, recordFailure } = await import('../../../kit/failure-inbox/index.js');
    const { inbox, reportMission } = await import('../../../land-graph/train/known-tests.js');
    const statePath = join(root, 'task-agent-actions.json');
    writeTaskCards(statePath, []);
    let launches = 0;
    async function hand(text: string, json = false) {
      const lines: string[] = [];
      const program = new Command().name('elanous').exitOverride();
      registerTasksCommands(program, {
        taskStatePath: statePath, registerSink: async () => true,
        taskLaunchRequestDoor: {
          requestId: () => 'sim-request',
          consume: requestId => ({ status: 'consumed', requestId, receiptId: 'sim-receipt', receiptAt: '2026-12-22T00:00:00.000Z' }),
          fail: () => {}, rows: () => [],
        },
        handOpenPrRun: () => ({ status: 0, stdout: '[]' }),
        handOriginRepo: () => 'https://github.com/joosung80/elanous-agent',
        taskLauncher: (_args, _cwd, context) => { launches++; return { runId: context?.runId }; },
        output: line => lines.push(line),
      });
      const previous = process.exitCode;
      process.exitCode = undefined;
      try {
        await program.parseAsync(['node', 'elanous', 'tasks', 'hand', text, '--ta-land', '--ta-land-max', '2', '--live', ...(json ? ['--json'] : [])]);
        return { code: process.exitCode ?? 0, lines };
      } finally { process.exitCode = previous ?? 0; }
    }
    const first = await hand('launch before parent ledger appears', true);
    if (first.code !== 0 || launches !== 1) return simWorldFailure(`first launch failed: ${JSON.stringify(first)} launches=${launches}`, 'first launch failed');
    const card = (JSON.parse(first.lines[0]!) as { card: TaskCard }).card;
    if (!card.runId) return simWorldFailure('missing run id', 'first launch must bind a run');
    // In the simulated parent universe, seed the hand-side contract if the host test guard refused it.
    const ledgerDir = join(root, 'run-ledger');
    mkdirSync(ledgerDir, { recursive: true });
    const ledgerPath = runLedgerPath(card.runId, ledgerDir);
    if (!existsSync(ledgerPath)) appendFileSync(ledgerPath, JSON.stringify({ runId: card.runId, event: 'task-hand-launch-contract', data: {} }) + '\n');
    const second = await hand('refuse until parent ledger exists');
    ctx.recorder.event('ledger-not-ready', { code: second.code, launches, lines: second.lines });
    if (second.code !== 1 || launches !== 1 || !second.lines.join('\n').includes('count-unavailable'))
      return simWorldFailure('unready parent admitted', JSON.stringify(second));
    // The fake parent starts and writes a real ledger row.
    appendFileSync(ledgerPath, JSON.stringify({ runId: card.runId, event: 'node-enter', data: { node: 'implementation' } }) + '\n');
    const third = await hand('admit after parent starts');
    if (third.code !== 0 || Number(launches) !== 2) return simWorldFailure(`ready parent refused: ${JSON.stringify(third)} launches=${launches}`, 'ready parent refused');

    const at = new Date('2026-12-22T00:00:00.000Z');
    const id = recordFailure(testId, { kind: 'test', ref: testId, by: 'RECOVERY' }, root, +at);
    const again = recordFailure(testId, { kind: 'test', ref: testId, by: 'RECOVERY' }, root, +at + 1);
    const rows = failures(root);
    if (id !== '4E5DCB3B202AA998B4E6-0' || again !== id || rows.length !== 1 || rows[0]?.count !== 2)
      return simWorldFailure('failure identity not pinned', JSON.stringify({ id, again, rows }));
    reportMission(root, 'FU-MAIN-838446A1920AE3991411', at, `MAIN_FAIL: ${testId}\nCHILD_RESULT FU-MAIN-838446A1920AE3991411 pr=none`);
    const dir = inbox(root);
    const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')) : [];
    const report = files.length === 1 ? JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')) : null;
    ctx.recorder.event('recovery-receipt', { id, again, report });
    if (report?.reporter !== 'mission:FU-MAIN-838446A1920AE3991411' || JSON.stringify(report.tests) !== JSON.stringify([testId]))
      return simWorldFailure('main failure report missing', JSON.stringify(report));
    return { ok: true };
  },
}];
