import { readFile } from 'node:fs/promises';
import { liveStateRoot } from '../../loop-agent/live.js';
import { getSecretAsync, selectBackendFromConfig } from '../../nexus/config/secrets/index.js';
import { skillTools } from './declarations.js';
import { skillToolRunner, toolFailure } from './runner.js';

export async function skillToolCli(json: boolean | undefined, run?: { id: string; input: string; folder?: string }): Promise<number> {
  try {
    let backendReady = false;
    const catalog = skillTools(liveStateRoot());
    const runner = skillToolRunner(catalog, {
      async secret(name) {
        if (!backendReady) {
          selectBackendFromConfig();
          backendReady = true;
        }
        return getSecretAsync(name);
      },
    });
    if (!run) {
      const rows = await runner.probe();
      if (json) console.log(JSON.stringify(rows));
      else for (const row of rows) console.log(`${row.tool}\t${row.host}\t${row.why ?? 'ready'}`);
      return 0;
    }
    let input: unknown;
    try {
      const text = run.input.trimStart().startsWith('{') ? run.input : await readFile(run.input, 'utf8');
      input = JSON.parse(text);
    } catch {
      if (!('adapter' in (catalog.tools.get(run.id)?.tool ?? {}))) throw new Error('Expected a JSON object or readable JSON file');
    }
    const output = await runner.run(run.id, input, run.folder ?? process.cwd());
    if (typeof output !== 'string') {
      if (json) console.log(JSON.stringify(output));
      else if (output.ok) console.log(output.pdf);
      else console.error(output.why);
      return output.ok ? 0 : 1;
    }
    console.log(json ? JSON.stringify({ tool: run.id, output }) : output);
    return 0;
  } catch (error) {
    const why = toolFailure(error);
    if (json) console.log(JSON.stringify({ error: why }));
    else console.error(why);
    return 1;
  }
}
