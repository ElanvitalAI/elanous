// The mission worker owns the lifetime; the fleet checkout/workdir contract owns
// isolation. Keep the tool catalog pinned to that checkout, never the parent cwd.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGlobalSubagentCallable, type CreateSubagentCallableOpts } from '../agent/subagent-callable.js';
import { debug, redactSecretText } from '../debug/log.js';
import type { MissionAgentResult, MissionOutRecord } from './mission-out.js';

export async function runSubagentMission(root: string, record: MissionOutRecord, prompt: string,
  deps: CreateSubagentCallableOpts = {}): Promise<MissionAgentResult> {
  const { buildCliAgentTools } = await import('../cli/agent-cli.js');
  const { reloadUserConfig } = await import('../user-config.js');
  const { getProvider } = await import('../llm.js');
  const catalog = buildCliAgentTools(reloadUserConfig(), undefined, record.cwd);
  const provider = deps.provider ?? getProvider(); // configured brain policy, no model/account literals
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  let tools = 0;
  const dispatch = deps.dispatchTool ?? ((name, args, signal) => catalog.dispatch(name, args, { signal }));
  const home = join(root, 'agent-missions');
  mkdirSync(home, { recursive: true });
  const receipt = (state: string, detail?: string) => {
    const row = { missionId: record.missionId, body: 'subagent', state, cwd: record.cwd, brain: provider.name, tools, detail };
    appendFileSync(join(home, `${record.missionId}.subagent.jsonl`), JSON.stringify(row) + '\n', { mode: 0o600 });
    debug.log('agent-mission', 'subagent', row);
  };
  try {
    const call = createGlobalSubagentCallable({ ...deps, provider, cwd: record.cwd,
      hostTools: deps.hostTools ?? catalog.specs,
      dispatchTool: async (name, args, signal) => { tools++; return dispatch(name, args, signal); },
    });
    receipt('started');
    const run = await call({ definitionName: 'general-purpose', prompt, signal: controller.signal });
    const result = await run.done;
    if (result.status !== 'completed' || !result.output.trim()) {
      receipt('refused', result.status);
      return { code: 1, stderr: result.output || `Subagent ${result.status} without an answer`, items: tools };
    }
    // Use the runner's final answer; an intermediate output file is not completion.
    writeFileSync(record.outputPath, result.output, { mode: 0o600 });
    receipt('completed');
    return { code: 0, items: tools };
  } catch (error) {
    receipt('failed', redactSecretText(String(error)));
    throw error;
  } finally {
    process.removeListener('SIGTERM', abort);
    process.removeListener('SIGINT', abort);
  }
}
