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
    // A person at a command line sees that it works: one line at the start and one at each step, on stderr (stdout keeps the answer).
    const said = json ? undefined : (line: string) => { console.error(line); };
    if ('adapter' in (catalog.tools.get(run.id)?.tool ?? {})) said?.(Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('ko') ? '책을 만드는 중…' : 'Making the book…');
    const output = await runner.run(run.id, input, run.folder ?? process.cwd(), said);
    if (typeof output !== 'string') return bookAnswer(output, json, line => { console.log(line); }, line => { console.error(line); });
    console.log(json ? JSON.stringify({ tool: run.id, output }) : output);
    return 0;
  } catch (error) {
    const why = toolFailure(error);
    if (json) console.log(JSON.stringify({ error: why }));
    else console.error(why);
    return 1;
  }
}

/** What a book run prints and ends with. A book that is made ends with 0, also «made, not checked» (its sentence goes to stderr):
 *  until 12-30 that state ended with 1, as if no book had come. Only a book that was not made ends with 1. */
export function bookAnswer(output: { ok: boolean; pdf: string | null; why?: string; unchecked?: true; note?: string }, json: boolean | undefined,
  out: (line: string) => void, err: (line: string) => void): number {
  const made = output.ok || (output.unchecked === true && !!output.pdf);
  if (json) out(JSON.stringify(output));
  else if (made) { out(output.pdf!); if (!output.ok && output.why) err(output.why); if (output.note) err(output.note); }
  else err(output.why ?? 'The book was not made.');
  return made ? 0 : 1;
}
