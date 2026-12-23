// GOAL-CODEX-RUN-LEAVES-BEFORE-CREDITS-PROOF — a codex job that already runs leaves its account at the account's line. Real runner, real child processes; only the codex
// CLI is a stand-in that writes the same session rows (`token_count.rate_limits`) as the real one.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { createMissionOutStore, createProcessAgentRunner } from '../../../agent-mission/mission-out.js';
import { readMissionWorkerEvents } from '../../../agent-mission/mission-worker-events.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import type { SimWorldScenario } from '../types.js';

const POLICY = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER'] as const;

/** One host with these logins. `use` = what each account's session says after each step of the job. */
export async function codexJob(root: string, use: Record<string, number[]>, account = Object.keys(use)[0]!, pinnedHome = false) {
  mkdirSync(root, { recursive: true });
  const saved = Object.fromEntries(POLICY.map(k => [k, process.env[k]]));
  try {
    writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
    Object.assign(process.env, { LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'none.yaml'), RESOURCE_FACTS_LEDGER: join(root, 'facts.jsonl') });
    resetLlmAccountPackCache(); resetLlmDecisionCache();
    const cwd = join(root, 'work'); mkdirSync(cwd);
    for (const [name, percents] of Object.entries(use)) {
      mkdirSync(join(root, name, 'sessions', '2026'), { recursive: true });
      writeFileSync(join(root, name, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
      writeFileSync(join(root, name, 'steps'), percents.join('\n') + '\n');
    }
    writeFileSync(join(root, 'codex'), `#!/bin/sh
[ "$1" = exec ] || exit 0
A=$(basename "$CODEX_HOME"); cat > "${root}/$A/prompt"; echo "$A" >> "${root}/ran"
F="$CODEX_HOME/sessions/2026/rollout-session-$A.jsonl"
echo "{\\"type\\":\\"thread.started\\",\\"thread_id\\":\\"session-$A\\"}"
echo '{"type":"turn_context","payload":{"model":"sim-model"}}' >> "$F"
while read -r P; do
  echo "$A $P" >> "${cwd}/log"
  echo "{\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"token_count\\",\\"rate_limits\\":{\\"primary\\":{\\"used_percent\\":$P,\\"window_minutes\\":10080},\\"secondary\\":null}}}" >> "$F"
  echo '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"step"}}'
  sleep 0.4
done < "$CODEX_HOME/steps"
echo '{"type":"turn.completed"}'
`, { mode: 0o700 });
    const store = createMissionOutStore(root);
    const out = join(root, 'out.md');
    const record = store.create({ agent: 'codex', account, model: 'sim-model', prompt: 'THE TASK', cwd, outputPath: out, targetOutputPath: out });
    const ports: LiveCodexHomePorts = {
      accounts: () => Object.keys(use).map(a => ({ account: a, homes: [join(root, a)], credits: a === 'default' })),
      pace: () => ({}), hasLogin: () => true, home: () => root, owner: () => true, fleet: () => false,
    };
    const env = { HOME: root, PATH: `${root}:${process.env.PATH}`, ...(pinnedHome ? { CODEX_HOME: join(root, account) } : {}) };
    const result = await createProcessAgentRunner(root, undefined, env, ports)(record, 'THE TASK', undefined);
    const read = (f: string) => { try { return readFileSync(join(root, f), 'utf8').trim(); } catch { return ''; } };
    return { result, ran: read('ran').split('\n'), log: read('work/log').split('\n'), prompt: (a: string) => read(`${a}/prompt`),
      left: readMissionWorkerEvents(root, record.missionId).map(r => r.event).filter(e => e.kind === 'tool' && e.name === 'account.left'), record: store.read(record.missionId) };
  } finally {
    for (const k of POLICY) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    resetLlmAccountPackCache(); resetLlmDecisionCache();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CODEX-RUN-LEAVES-BEFORE-CREDITS-PROOF',
  title: 'A running codex job stops at its account\'s line and goes on elsewhere, never on paid credits',
  async run({ universeRoot, recorder }) {
    const moved = await codexJob(join(universeRoot, 'moved'), { team: [90, 96, 97], third: [70] });
    const alone = await codexJob(join(universeRoot, 'alone'), { team: [96, 97], default: [1] });
    const seen = { moved: [moved.ran, moved.log, moved.result.code], alone: [alone.ran, alone.result.code, alone.result.stderr?.includes('no other account took it')] };
    recorder.event('codex.line', seen);
    const want = { moved: [['team', 'third'], ['team 90', 'team 96', 'third 70'], 0], alone: [['team'], 1, true] };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'The job stayed on its account past the line', diff: JSON.stringify({ seen, want }) };
  },
}];
