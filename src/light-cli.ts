// First, as in index.ts: cron starts elanous with PATH=/usr/bin:/bin, and every child of a scheduled run needs gh, aws, bun …
import './ensure-bin-path.js';
import { testLiveRequested } from './cli/test-live-llm.js';
import { Command, CommanderError } from 'commander';
import { formatCliUserError, isCliUserError } from './cli/cli-user-error.js';
import { registerPrLandOptions } from './cli/pr-land-options.js';
import { cliLightPolicy, type LightCliRoute } from './cli/light-cli-policy.js';

/** Dispatch a small operational command without loading the full command registry. */
export async function runLightCli(route: LightCliRoute): Promise<void> {
  const row = cliLightPolicy()?.routes.find(candidate => candidate.id === route);
  if (!row) throw new Error(`Missing light CLI route: ${route}`);
  // Root instance flags stay on the full entry for the existing hot roots.
  // Other light routes can still accept them; invoke the same shared bootstrap
  // helpers as src/index.ts, and only load those helpers when a flag is present.
  const args = process.argv.slice(2);
  // The legacy entry resolves the config root for operational commands and
  // warns when the removed ELANOUS_CONFIG_DIR env var disagrees with it.
  // Preserve that observable warning on hot routes without loading the
  // resolver for the common case where the ignored env var is absent.
  if (process.env.ELANOUS_CONFIG_DIR !== undefined && (row.isolated
    || ['msg', 'msg-list', 'msg-thread', 'pty', 'logs', 'tasks', 'tasks-read', 'tasks-advance', 'work'].includes(route))) {
    const { getElanousConfigDir } = await import('./elanous-config-dir.js');
    getElanousConfigDir();
  }
  const hasRootInstanceFlag = args.some(arg => ['--test', '--config-dir', '--test-state-dir', '--state-dir']
    .some(flag => arg === flag || arg.startsWith(`${flag}=`)));
  if (testLiveRequested() || hasRootInstanceFlag || process.env.ELANOUS_STATE_DIR || process.env.ELANOUS_TEST_FAKE_LLM === '1'
    || (route === 'loop-activity' && process.env.ELANOUS_CAPSULE_PROD_DISPATCH === '1')) {
    const { applyCliUniverseFlags } = await import('./cli/universe-flags.js');
    applyCliUniverseFlags();
  }

  const program = new Command().name('elanous').enablePositionalOptions();
  // The legacy msg command maps parser failures to rc 2; use an override only
  // there so the other roots retain their native Commander exit behavior.
  if (route === 'msg-list' || route === 'msg') program.exitOverride();
  let setParseError = '';
  if (route === 'release-set') {
    program.exitOverride();
    program.configureOutput({ writeErr: (message) => { setParseError += message; } });
  }
  if (row.module && row.register) {
    const registrar = await import(new URL(`../${row.module}`, import.meta.url).href);
    const parent = row.mount && row.mount !== 'root' ? program.command(row.mount) : program;
    if (row.description) parent.description(row.description);
    registrar[row.register](parent);
    if (route === 'self-utterance') {
      parent.hook('preAction', async () => {
        const { establishExecutionOrigin } = await import('./agent/identity-env.js');
        establishExecutionOrigin();
        try {
          const { selfCliSinkSurface } = await import('./self-implement/self-cli-sink-surface.js');
          const surface = selfCliSinkSurface('utterance');
          if (surface) await (await import('./domains/standalone-log-sink.js')).registerStandaloneLogSink(surface);
        } catch { /* Keep the same fail-open observation contract as index. */ }
      });
    }
  } else switch (route) {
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
    case 'loop-dump': {
      const loop = program.command('loop').description('Loop agents — dump · probe (light lane)');
      const [{ registerDumpCommand }, { registerProbeCommand }] = await Promise.all([import('./loop-agent/v3/loop-dump-cli.js'), import('./loop-agent/v3/coord-probe-cli.js')]);
      registerDumpCommand(loop); registerProbeCommand(loop);
      break;
    }
    case 'usage': {
      const [{ registerUsageCommand }, { registerUsageDailyCommand }] = await Promise.all([import('./cli/usage-cli.js'), import('./cli/usage-daily-cli.js')]);
      registerUsageCommand(program);
      registerUsageDailyCommand(program);
      break;
    }
  }

  try {
    await program.parseAsync(['node', 'elanous', ...process.argv.slice(2)]);
  } catch (error) {
    if (error instanceof CommanderError) {
      if (route === 'release-set' && error.code === 'commander.unknownOption') {
        // Commander checks unknown options before running the action.
        const { runCli } = await import('./index.js');
        await runCli();
        return;
      }
      if (setParseError) process.stderr.write(setParseError);
      process.exitCode = ['commander.helpDisplayed', 'commander.version'].includes(error.code) ? 0 : (route === 'msg' || route === 'msg-list') ? 2 : error.exitCode;
      return;
    }
    console.error(error instanceof Error && isCliUserError(error) ? formatCliUserError(error) : error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
