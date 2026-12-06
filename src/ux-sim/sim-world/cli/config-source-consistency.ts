import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

interface TurnConfigReceipt {
  readonly provider: string;
  readonly model: string | undefined;
  readonly toolDeny: readonly string[];
}

const surfaces = ['chat', 'agent', 'ask'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLI-CHAT-AGENT-ASK-CONFIG-DRIFT',
  title: 'Chat, agent, and ask use the selected user configuration',
  async run(ctx) {
    const configRoot = join(ctx.universeRoot, 'selected-config');
    const stateRoot = join(ctx.universeRoot, 'state');
    const home = join(ctx.universeRoot, 'home');
    const homeConfigRoot = join(home, '.elanous');
    const selected = { provider: 'openrouter', model: 'selected-model', toolDeny: ['Bash'] };
    const decoy = { provider: 'auto', model: 'decoy-model', toolDeny: ['Read'] };
    function writeConfig(root: string, receipt: TurnConfigReceipt): void {
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'config.json'), JSON.stringify({
        onboarding: { completed: true },
        llm: { provider: receipt.provider, model: receipt.model },
        chat: { toolDeny: receipt.toolDeny },
      }));
    }
    writeConfig(configRoot, selected);
    writeConfig(stateRoot, decoy);
    writeConfig(homeConfigRoot, decoy);

    // A separate CLI process exercises startup flag handling and contains the agent's exit watchdog.
    const bootstrap = join(ctx.universeRoot, 'cli-probe.mjs');
    const agentCli = new URL('../../../cli/agent-cli.ts', import.meta.url).href;
    const index = new URL('../../../index.ts', import.meta.url).href;
    writeFileSync(bootstrap, `
      import { appendFileSync } from 'node:fs';
      const { setCliRunTurnForTesting } = await import(${JSON.stringify(agentCli)});
      setCliRunTurnForTesting(async ({ userConfig, sessionId }) => {
        appendFileSync(process.env.ELANOUS_CONFIG_PROBE_RECEIPT, JSON.stringify({
          provider: userConfig.llm.provider,
          model: userConfig.llm.model,
          toolDeny: userConfig.chat.toolDeny,
        }) + '\\n');
        return {
          text: 'Configuration probe complete.', provider: 'test', model: 'test',
          meta: { id: sessionId }, usedTokens: 0, droppedMessages: 0, memoryIds: [],
        };
      });
      const { program } = await import(${JSON.stringify(index)});
      await program.parseAsync(process.argv);
      process.exit(process.exitCode ?? 0);
    `);
    for (const surface of surfaces) {
      const receiptPath = join(ctx.universeRoot, `${surface}.jsonl`);
      writeFileSync(receiptPath, '');
      const result = await simCli(['--config-dir', configRoot, surface, '--json', 'Check configuration parity.'], {
        mode: 'spawn',
        entrypoint: bootstrap,
        injectTestFlag: false,
        allowPaths: [[surface]],
        stateRoot,
        env: { HOME: home, ELANOUS_CONFIG_PROBE_RECEIPT: receiptPath },
      });
      const receipts: TurnConfigReceipt[] = readFileSync(receiptPath, 'utf8').trim()
        .split('\n').filter(Boolean).map(line => JSON.parse(line));
      ctx.recorder.event('cli-config-read', { surface, exitCode: result.exitCode, receipts });
      if (result.exitCode !== 0 || JSON.stringify(receipts) !== JSON.stringify([selected])) {
        return {
          ok: false,
          reason: `${surface} did not consume the selected configuration exactly once`,
          diff: `expected ${JSON.stringify([selected])}; observed ${JSON.stringify(receipts)}, exit ${result.exitCode}\n${result.stderr}`,
        };
      }
    }
    return { ok: true };
  },
}];
