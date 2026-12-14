import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { lintPack } from '../../../kit/resource-facts/llm-accounts.js';
import type { LlmAccountDecision } from '../../../kit/resource-facts/llm-decide.js';
import type { LlmStateEvent } from '../../../resource-ledger/llm-policy-events.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'LLM-STATE-FROM-HQ';
const repo = resolve(import.meta.dir, '../../../..');

export function probeLlmStateFromHq(root: string) {
  const account = 'openai-codex:default'; // Contract fixture.
  const packText = llmAccountsViewYaml();
  const loaded = lintPack(parse(packText));
  const phase = loaded.pack?.phases.find(row => row.name !== 'normal')?.name;
  if (!phase) throw new Error(`Expected a guardian phase: ${loaded.errors.join(', ')}`);
  const at = new Date().toISOString();
  const state: LlmStateEvent = {
    event: 'llm-state', by: 'GUARDIAN', revision: null, at, phase, phaseSince: at,
    levels: { [account]: { level: 'L3', since: at } },
  };
  const home = join(root, 'home');
  const ledger = join(root, 'local-ledger.jsonl');
  const fake = join(root, 'fake-eln');
  const pack = join(root, 'accounts.yaml');
  const runner = join(root, 'explain.ts');
  mkdirSync(home, { recursive: true });
  writeFileSync(pack, packText);
  writeFileSync(runner, `
import { Command } from ${JSON.stringify(join(repo, 'node_modules/commander/esm.mjs'))};
import { registerPolicyCommands } from ${JSON.stringify(join(repo, 'src/kit/resource-facts/policy-cli.ts'))};
const cli = new Command();
registerPolicyCommands(cli);
await cli.parseAsync(process.argv);
`);
  writeFileSync(fake, `#!/bin/sh
[ "$ELANOUS_HQ_FORWARDED" = 1 ] || exit 20
case "$1 $2 $3" in
  'work hq-tool account-pace') [ "$HQ_MODE" != offline ] || exit 255
    printf '%s\\n' 'ELN-HQ-ANSWER {"ok":true,"result":{}}' ;;
  'work hq-tool llm-state')
    case "$HQ_MODE" in
      offline) exit 255 ;;
      malformed) printf '%s\\n' 'ELN-HQ-ANSWER {"ok":true,"result":{"levels":null}}' ;;
      *) printf 'ELN-HQ-ANSWER %s\\n' "$HQ_STATE" ;;
    esac ;;
  *) exit 19 ;;
esac
`, { mode: 0o755 });
  function explain(mode: 'local' | 'online' | 'offline' | 'malformed'): LlmAccountDecision {
    const result = spawnSync(process.execPath, [runner, 'policy', 'explain', 'llm-accounts', '--json'], {
      cwd: repo, encoding: 'utf8',
      env: {
        NODE_ENV: 'test', HOME: home, PATH: process.env.PATH, RESOURCE_FACTS_LEDGER: ledger, LLM_ACCOUNT_POLICY_PACK: pack,
        ...(mode === 'local' ? {} : { ELANOUS_HQ_ELN: fake, HQ_MODE: mode, HQ_STATE: JSON.stringify({ ok: true, result: state }) }),
      },
    });
    if (result.status !== 0) throw new Error(`policy explain (${mode}): ${result.stderr || result.error}`);
    return JSON.parse(result.stdout);
  }
  const summarize = (decision: LlmAccountDecision) => {
    const row = decision.accounts.find(a => a.id === account);
    return { stateAt: decision.stateAt, phase: decision.phase.value, level: row?.level, subscriptionRoutable: row?.subscriptionRoutable };
  };
  const remote = summarize(explain('online'));
  const remoteWroteLedger = existsSync(ledger);
  writeFileSync(ledger, JSON.stringify(state) + '\n');
  const hq = summarize(explain('local'));
  return { at, phase, remote, remoteWroteLedger, hq, failure: () => [summarize(explain('offline')), summarize(explain('malformed'))] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Remote policy explain uses the HQ guardian state',
  async run({ universeRoot, recorder }) {
    const { at, phase, remote, remoteWroteLedger, hq, failure } = probeLlmStateFromHq(universeRoot);
    const failures = failure();
    const pass = remote.stateAt === at && remote.phase === phase && remote.level === 'L3' &&
      remote.subscriptionRoutable === false && JSON.stringify(remote) === JSON.stringify(hq) && !remoteWroteLedger &&
      failures.every(row => row.stateAt === null && row.level === 'L0' && row.phase === 'normal' && row.subscriptionRoutable);
    recorder.event('done-when', { cell: CELL, pass, remote, hq, failures });
    return pass ? { ok: true } : { ok: false, diff: 'Remote policy must match HQ and ignore the local guardian state during an outage.' };
  },
}];
