import { Command, CommanderError } from 'commander';
import { formatCliUserError, isCliUserError } from './cli/cli-user-error.js';
import { registerPrLandOptions } from './cli/pr-land-options.js';
import type { LightCliRoute } from './cli/light-entry-route.js';

/** Dispatch a small operational command without loading the full command registry. */
export async function runLightCli(route: LightCliRoute): Promise<void> {
  // Root instance flags stay on the full entry for the four hot commands.
  // Other light routes can still accept them; invoke the same shared bootstrap
  // helpers as src/index.ts, and only load those helpers when a flag is present.
  const args = process.argv.slice(2);
  // The legacy entry resolves the config root for operational commands and
  // warns when the removed ELANOUS_CONFIG_DIR env var disagrees with it.
  // Preserve that observable warning on hot routes without loading the
  // resolver for the common case where the ignored env var is absent.
  if (['msg', 'pty', 'logs', 'tasks', 'tasks-read', 'tasks-advance', 'work'].includes(route) && process.env.ELANOUS_CONFIG_DIR !== undefined) {
    const { getElanousConfigDir } = await import('./elanous-config-dir.js');
    getElanousConfigDir();
  }
  const hasRootInstanceFlag = args.some(arg => ['--test', '--config-dir', '--test-state-dir', '--state-dir']
    .some(flag => arg === flag || arg.startsWith(`${flag}=`)));
  if (hasRootInstanceFlag) {
    const [{ applyTestStateDirFlagFromArgv }, { applyTestFlagFromArgv }, { applyConfigDirFlagFromArgv }] = await Promise.all([
      import('./cli/test-state-dir-flag.js'),
      import('./cli/test-flag.js'),
      import('./cli/config-dir-flag.js'),
    ]);
    applyTestStateDirFlagFromArgv();
    applyTestFlagFromArgv();
    applyConfigDirFlagFromArgv();
  }

  const program = new Command().name('elanous').enablePositionalOptions();
  // The legacy msg command maps parser failures to rc 2; use an override only
  // there so the other roots retain their native Commander exit behavior.
  if (route === 'msg') program.exitOverride();
  switch (route) {
    case 'msg': {
      if (args[1] === 'list') {
        const { registerMsgListCommand } = await import('./cli/msg-list-cli.js');
        registerMsgListCommand(program.command('msg').description('Durable seat-addressed messages'));
      } else {
        const { registerMsgCommands } = await import('./cli/msg-cli.js');
        registerMsgCommands(program);
      }
      break;
    }
    case 'decisions': {
      const { registerDecisionsListCommand } = await import('./cli/decisions-list-cli.js');
      registerDecisionsListCommand(program);
      break;
    }
    case 'release-landed': {
      const { registerReleaseChecklistLandedCommand } = await import('./cli/release-checklist-landed-cli.js');
      registerReleaseChecklistLandedCommand(program);
      break;
    }
    case 'release-set': {
      const { registerReleaseChecklistSetCommand } = await import('./cli/release-checklist-set-cli.js');
      registerReleaseChecklistSetCommand(program);
      break;
    }
    case 'release': {
      const { registerReleaseChecklistReadCommands } = await import('./cli/release-checklist-read-cli.js');
      registerReleaseChecklistReadCommands(program);
      break;
    }
    case 'tasks': {
      const { registerTasksCommands } = await import('./cli/tasks-cli.js');
      registerTasksCommands(program);
      break;
    }
    case 'tasks-read': {
      const { registerTaskReadCommands } = await import('./cli/tasks-read-cli.js');
      registerTaskReadCommands(program);
      break;
    }
    case 'tasks-advance': {
      const { registerTasksAdvanceCommand } = await import('./cli/tasks-advance-cli.js');
      registerTasksAdvanceCommand(program);
      break;
    }
    case 'pty': {
      const { registerPtyTakeoverCommands } = await import('./cli/pty-takeover-cli.js');
      registerPtyTakeoverCommands(program);
      break;
    }
    case 'side': {
      const { registerElsCommands } = await import('./cli/els-cli.js');
      registerElsCommands(program);
      break;
    }
    case 'pr-land': {
      const pr = program.command('pr').description('PR landing commands');
      const land = pr.command('land');
      registerPrLandOptions(land);
      land.action(async () => {
        const { registerPrCommands } = await import('./cli/pr-cli.js');
        const fullProgram = new Command().name('elanous').enablePositionalOptions();
        registerPrCommands(fullProgram);
        const prLandUserArgs = process.argv.slice(2);
        await fullProgram.parseAsync(prLandUserArgs, { from: 'user' });
      });
      break;
    }
    case 'logs': {
      const { registerLogsCommands } = await import('./cli/logs-cli.js');
      registerLogsCommands(program);
      break;
    }
    case 'config': {
      const { getUserConfig } = await import('./user-config.js');
      const { redactSecrets, redactSecretText } = await import('./debug/log.js');
      const { resolveCurrentInstance } = await import('./instance/current.js');
      const redactDisplay = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(redactDisplay);
        if (value !== null && typeof value === 'object') {
          return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [
            redactSecretText(key), redactDisplay(child),
          ]));
        }
        return typeof value === 'string' ? redactSecretText(value) : value;
      };
      const config = program.command('config').description('Inspect and edit ~/.config/elanous/config.json');
      config.command('get [path]')
        .description('Print all config or one dotted path, e.g. llm.provider (secrets redacted by default)')
        .option('--reveal', 'Print unredacted output and record the reveal')
        .action(async (path: string | undefined) => {
          if (resolveCurrentInstance().kind === 'test' && String(resolveCurrentInstance().layer) === 'tree-derived') {
            console.error('⚠️ test 우주의 config를 읽습니다 — 운영 값은 --config-dir ~/.elanous');
          }
          const config = getUserConfig() as unknown as Record<string, unknown>;
          const lookup = (root: unknown): unknown => {
            let value = root;
            for (const part of path?.split('.').filter(Boolean) ?? []) {
              if (value === null || typeof value !== 'object') return undefined;
              value = (value as Record<string, unknown>)[part];
            }
            return value;
          };
          const selected = path ? (lookup(config) ?? lookup(config.raw)) : config;
          if (selected === undefined) {
            const { error } = await import('./ui.js');
            error(`config path not found: ${path}`);
            process.exitCode = 1;
            return;
          }
          const displayKey = path?.split('.').filter(Boolean).at(-1);
          const display = displayKey
            ? redactDisplay(redactSecrets({ [displayKey]: selected })[displayKey])
            : redactDisplay(redactSecrets(selected));
          console.log(typeof display === 'string' ? display : JSON.stringify(display, null, 2));
        });
      break;
    }
    case 'work': {
      const { registerWorkCommands } = await import('./cli/work-cli.js');
      registerWorkCommands(program);
      break;
    }
    case 'loop-dump': {
      const loop = program.command('loop').description('Loop agents — dump · probe (light lane)');
      const [{ registerDumpCommand }, { registerProbeCommand }] = await Promise.all([import('./loop-agent/v3/loop-dump-cli.js'), import('./loop-agent/v3/coord-probe-cli.js')]);
      registerDumpCommand(loop); registerProbeCommand(loop);
      break;
    }
    case 'loop-agent': {
      // CLI-SPAWN-LIGHT — `loop agent …` / `loop body …`: the same registrar src/loops/loop-cli.ts mounts on the full tree.
      const loop = program.command('loop').description('Inspect and control graph-backed loop agents (light lane: agent · body)');
      const { registerAgentCommands } = await import('./loop-agent/cli.js');
      registerAgentCommands(loop);
      break;
    }
    case 'hq-fence': {
      const hq = program.command('hq').description('본부 임대 — 하트비트·중재·단일 작성자 래퍼');
      const { registerHqFenceCommand } = await import('./hq/hq-fence-cli.js');
      registerHqFenceCommand(hq);
      break;
    }
    case 'fed': {
      const fed = program.command('fed').description('Federation state ledger (fed-state) — state answers without mail');
      const { registerFedLedgerCommands } = await import('./fed-state/fed-ledger-commands.js');
      registerFedLedgerCommands(fed);
      break;
    }
    case 'usage': {
      const [{ registerUsageCommand }, { registerUsageDailyCommand }] = await Promise.all([import('./cli/usage-cli.js'), import('./cli/usage-daily-cli.js')]);
      registerUsageCommand(program);
      registerUsageDailyCommand(program);
      break;
    }
    case 'gateway': {
      const { registerGitGhCommands } = await import('./cli/git-gh-cli.js');
      registerGitGhCommands(program);
      break;
    }
    case 'q': {
      const { registerQCommands } = await import('./cli/q-cli.js');
      registerQCommands(program);
      break;
    }
  }

  try {
    await program.parseAsync(['node', 'elanous', ...process.argv.slice(2)]);
  } catch (error) {
    if (error instanceof CommanderError) {
      process.exitCode = ['commander.helpDisplayed', 'commander.version'].includes(error.code) ? 0 : route === 'msg' ? 2 : error.exitCode;
      return;
    }
    console.error(error instanceof Error && isCliUserError(error) ? formatCliUserError(error) : error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
